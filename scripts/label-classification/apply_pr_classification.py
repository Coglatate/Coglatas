#!/usr/bin/env python3
"""Guard one additive PR classification behind a trusted event worker.

This module authenticates neither webhooks nor callers. The worker must verify
the original event, enforce replay protection, serialize PR writes, provide a
durable write-ahead record and pin reviewed default-branch code and policy.
There is deliberately no command-line entry point or production workflow.
"""
import hashlib
import json
import re
import subprocess
from copy import deepcopy
from datetime import datetime
from urllib.parse import quote

from classify import classify, valid_path

REPO = 'Coglatate/Coglatas'
REPO_ID = 1261244608
DEPENDABOT_ID = 49699333
MAX_FILE_PAGES = 30  # GitHub's endpoint returns at most 3,000 files.
MAX_LABEL_PAGES = 5
MIN_REMAINING = 80
ALLOWED_NAMESPACES = frozenset({'type', 'area', 'layer', 'component', 'tech', 'ci', 'test', 'automation'})


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                     ensure_ascii=False, allow_nan=False).encode('utf-8')).hexdigest()


class GitHub:
    def request(self, args, payload=None):
        try:
            result = subprocess.run(['gh', 'api', *args], input=payload, text=True, encoding='utf-8',
                                    capture_output=True, timeout=30, check=False)
            if result.returncode:
                raise RuntimeError('GitHub request failed; write outcome may be unknown')
            return json.loads(result.stdout)
        except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
            raise RuntimeError('GitHub request failed; write outcome may be unknown') from error

    def read(self, endpoint):
        return self.request([endpoint])

    def add(self, number, name):
        return self.add_many(number, [name])

    def add_many(self, number, names):
        # Do not retry a POST: a timeout can occur after the write committed.
        return self.request(['--method', 'POST', f'repos/{REPO}/issues/{number}/labels', '--input', '-'],
                            json.dumps({'labels': names}))


def _rate_and_repository(api):
    repo, rate = api.read(f'repos/{REPO}'), api.read('rate_limit')
    try:
        remaining = rate['resources']['core']['remaining']
        if (not isinstance(repo, dict) or repo.get('id') != REPO_ID or repo.get('full_name') != REPO
                or type(remaining) is not int or remaining < MIN_REMAINING):
            raise ValueError('repository identity or API rate budget unavailable')
    except (KeyError, TypeError) as error:
        raise ValueError('repository identity or API rate evidence incomplete') from error


def _pr(api, number, state='open', required_base_ref=None):
    pr = api.read(f'repos/{REPO}/pulls/{number}')
    try:
        user, head, base = pr['user'], pr['head'], pr['base']
        values = {'number': pr['number'], 'id': pr['node_id'], 'state': pr['state'],
                  'draft': pr['draft'], 'updatedAt': pr['updated_at'], 'head': head['sha'],
                  'base': base['sha'], 'authorId': user['id'], 'authorLogin': user['login'],
                  'authorType': user['type'], 'fileCount': pr['changed_files']}
        if (type(values['number']) is not int or values['number'] != number
                or not isinstance(values['id'], str) or not values['id']
                or values['state'] != state or type(values['draft']) is not bool
                or not isinstance(values['updatedAt'], str) or not values['updatedAt']
                or any(not isinstance(values[key], str) or not re.fullmatch(r'[0-9a-f]{40}', values[key])
                       for key in ('head', 'base'))
                or base['repo']['id'] != REPO_ID or type(values['authorId']) is not int or values['authorId'] <= 0
                or (required_base_ref is not None and base.get('ref') != required_base_ref)
                or not isinstance(values['authorLogin'], str) or not values['authorLogin']
                or values['authorType'] not in ('User', 'Bot') or type(values['fileCount']) is not int
                or not 0 <= values['fileCount'] < MAX_FILE_PAGES * 100):
            raise ValueError('PR identity, lifecycle, author, or file count unavailable')
        datetime.strptime(values['updatedAt'], '%Y-%m-%dT%H:%M:%SZ')
        return values
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError('incomplete PR evidence') from error


def _pages(api, endpoint, max_pages):
    output = []
    for page in range(1, max_pages + 1):
        batch = api.read(f'{endpoint}?per_page=100&page={page}')
        if not isinstance(batch, list) or len(batch) > 100:
            raise ValueError('invalid paginated response')
        output.extend(batch)
        if len(batch) < 100:
            return output
    raise ValueError('pagination limit reached before completion')


def snapshot(api, number, *, state='open', required_base_ref=None):
    if state not in ('open', 'closed'):
        raise ValueError('invalid requested PR state')
    if type(number) is not int or not 1 <= number <= 999999999:
        raise ValueError('invalid PR number')
    _rate_and_repository(api)
    before = _pr(api, number, state, required_base_ref)
    files = _pages(api, f'repos/{REPO}/pulls/{number}/files', MAX_FILE_PAGES)
    labels = _pages(api, f'repos/{REPO}/issues/{number}/labels', MAX_LABEL_PAGES)
    after = _pr(api, number, state, required_base_ref)
    if before != after or len(files) != before['fileCount']:
        raise ValueError('PR changed or file pagination is incomplete')
    try:
        current_paths = [file['filename'] for file in files]
        paths = list(current_paths)
        for file in files:
            if file['status'] not in ('added', 'modified', 'removed', 'renamed'):
                raise ValueError('unsupported changed-file status')
            if file['status'] == 'renamed':
                paths.append(file['previous_filename'])
        names = [label['name'] for label in labels]
    except (KeyError, TypeError) as error:
        raise ValueError('file or label evidence is incomplete') from error
    if (any(not valid_path(path) for path in paths) or len(set(current_paths)) != len(current_paths)
            or any(not isinstance(name, str) or not name for name in names)
            or len({name.casefold() for name in names}) != len(names)):
        raise ValueError('invalid or duplicate file or label evidence')
    return {**before, 'paths': sorted(set(paths)), 'labels': sorted(names)}


def definition_allowed(api, registry, name, *, batch=False):
    entries = [entry for entry in registry['labels'] if entry.get('name') == name]
    if registry.get('status') != 'active' or len(entries) != 1:
        raise ValueError('canonical classification is not active')
    entry = entries[0]
    namespace = entry['namespace']
    policy = registry['namespacePolicies'][namespace]
    if (namespace not in ALLOWED_NAMESPACES or not name.startswith(namespace + ': ')
            or (namespace == 'automation' and name != 'automation: dependabot')):
        raise ValueError('classification is outside the safe namespaces')
    owner = 'verified-dependency-automation' if name == 'automation: dependabot' else 'pr-path-classifier'
    if batch and namespace in ('tech', 'layer', 'test', 'ci') and entry.get('automationOwner') == 'pr-technical-classifier':
        owner = 'pr-technical-classifier'
    if (entry.get('lifecycle') != 'active' or entry.get('automationOwner') != owner
            or policy.get('protected') is not False or policy.get('autoAssignable') is not True
            or 'pull-request' not in policy.get('appliesTo', [])):
        raise ValueError('classification ownership or scope is not approved')
    live = api.read(f'repos/{REPO}/labels/{quote(name, safe="")}')
    if (not isinstance(live, dict) or live.get('name') != name or not isinstance(live.get('color'), str)
            or live['color'].upper() != policy['color'].upper() or live.get('description') != entry['description']):
        raise ValueError('live label definition does not match registry')
    return namespace


def path_multi_allowed(registry, namespace, batch):
    supported = ('component', 'tech', 'layer', 'test', 'ci') if batch else ('component', 'tech')
    return namespace in supported and registry['namespacePolicies'][namespace].get('cardinality') == 'multiple'


def classification_conflicts(registry, namespace, label, existing, path_candidates, *, batch=False):
    peers = {name for name in existing
             if re.match(r'^' + re.escape(namespace) + r'\s*:', name.strip(), re.IGNORECASE)
             and name.casefold() != label.casefold()}
    if not peers:
        return False
    if not path_multi_allowed(registry, namespace, batch):
        return True
    canonical = {entry['name'] for entry in registry['labels']
                 if entry.get('namespace') == namespace and entry.get('lifecycle') == 'active'
                 and entry['name'].startswith(namespace + ': ')}
    return not peers.issubset(canonical & path_candidates)


def reconcile(api, registry, rules, subject, label, *, expected_main, expected_registry, expected_rules,
              revision_is_current, paused, record_intent=None, apply=False, expected_draft=None):
    """Reconcile one label using the existing authenticated worker contract."""
    return _reconcile(api, registry, rules, subject, [label], expected_main=expected_main,
                      expected_registry=expected_registry, expected_rules=expected_rules,
                      revision_is_current=revision_is_current, paused=paused,
                      record_intent=record_intent, apply=apply, expected_draft=expected_draft)


def reconcile_batch(api, registry, rules, subject, additions, *, permitted_labels, max_labels,
                    admit_operation=None, apply=False, **controls):
    """Verify and apply an exact additive set with one quota-consuming admission.

    The caller must bind the allowlist and limit to approved policy and supply
    durable admission that enforces aggregate quotas, writer exclusion and
    quarantine. A successful admission is charged even if the outcome is unclear.
    """
    if (not isinstance(permitted_labels, frozenset) or type(max_labels) is not int
            or not isinstance(additions, tuple) or not 1 <= len(additions) <= max_labels <= 8
            or any(not isinstance(name, str) or name not in permitted_labels for name in additions)
            or tuple(sorted(set(additions))) != additions or (apply and not callable(admit_operation))):
        raise ValueError('invalid or unauthorized classification batch')
    return _reconcile(api, registry, rules, subject, list(additions), apply=apply,
                      record_intent=admit_operation, batch=True, **controls)


def _reconcile(api, registry, rules, subject, additions, *, expected_main, expected_registry, expected_rules,
               revision_is_current, paused, record_intent=None, apply=False, expected_draft=None, batch=False):
    if (not isinstance(subject, dict) or set(subject) != {'number', 'id', 'head'}
            or type(subject.get('number')) is not int or not isinstance(subject.get('id'), str)
            or not subject['id'] or not isinstance(subject.get('head'), str)
            or not re.fullmatch(r'[0-9a-f]{40}', subject['head']) or any(not isinstance(name, str) for name in additions)
            or not isinstance(expected_main, str) or not re.fullmatch(r'[0-9a-f]{40}', expected_main)
            or not isinstance(expected_registry, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_registry)
            or not isinstance(expected_rules, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_rules)
            or type(apply) is not bool
            or (expected_draft is not None and type(expected_draft) is not bool)
            or not callable(revision_is_current) or not callable(paused)
            or (apply and not callable(record_intent))):
        raise ValueError('worker identity, trusted revision, or controls are incomplete')

    def guard():
        if (paused() is not False or revision_is_current(expected_main) is not True
                or digest(registry) != expected_registry or digest(rules) != expected_rules):
            raise ValueError('worker paused or trusted policy revision changed')

    def verify():
        guard()
        current = snapshot(api, subject['number'])
        if (current['id'] != subject['id'] or current['head'] != subject['head']
                or (expected_draft is not None and current['draft'] != expected_draft)):
            raise ValueError('PR identity, head or draft differs from authenticated event')
        bot_verified = (current['authorId'] == DEPENDABOT_ID and current['authorType'] == 'Bot'
                        and current['authorLogin'] == 'dependabot[bot]')
        author = {'metadata_verified': bot_verified, 'type': current['authorType'], 'login': current['authorLogin']}
        proposal = classify(current['paths'], True, author, rules)
        path_candidates = {item['name'] for item in proposal['candidates']}
        provenance_candidates = set(proposal['provenanceCandidates'])
        namespaces = {}
        for label in additions:
            # An edited path rule must never impersonate verified bot provenance.
            supported = (label in provenance_candidates and bot_verified if label == 'automation: dependabot'
                         else label in path_candidates and not label.startswith('automation:'))
            if not supported:
                raise ValueError('classification is not supported by complete current evidence')
            namespace = definition_allowed(api, registry, label, batch=batch)
            namespaces.setdefault(namespace, []).append(label)
        for namespace, labels in namespaces.items():
            if len(labels) > 1 and not path_multi_allowed(registry, namespace, batch):
                raise ValueError('classification batch conflicts within namespace')
            if any(classification_conflicts(registry, namespace, label, current['labels'], path_candidates, batch=batch)
                   for label in labels):
                return current, proposal, 'skipped-existing-classification'
        for label in additions:
            if any(name.casefold() == label.casefold() and name != label for name in current['labels']):
                raise ValueError('case-variant label conflict')
        present = set(additions).intersection(current['labels'])
        if present and len(present) != len(additions):
            return current, proposal, 'skipped-partially-present-batch'
        return current, proposal, 'unchanged' if present else 'planned'

    before, proposal, status = verify()
    result = {'number': subject['number'], 'nodeId': before['id'], 'head': before['head'],
              'beforeLabels': before['labels'], 'evidenceSha256': digest(before),
              'needsInvestigation': proposal['needsInvestigation'], 'status': status}
    def reason(label):
        if label == 'automation: dependabot':
            return 'verified-native-dependabot-author'
        return 'complete-native-changed-paths-match-reviewed-rule'

    if batch:
        result.update(additions=additions.copy(), reasons={label: reason(label) for label in additions})
    else:
        result.update(label=additions[0], reason=reason(additions[0]))
    if not apply or status != 'planned':
        return result
    admission = record_intent(deepcopy({'event': 'write-started', 'mainSha': expected_main, 'registrySha256': expected_registry,
                               'rulesSha256': expected_rules, **result}))
    if batch and admission is not True:
        raise ValueError('durable batch admission denied')
    fresh, _, fresh_status = verify()  # Persistence can take time; reread after the durable intent.
    if fresh != before or fresh_status != 'planned':
        raise ValueError('PR evidence changed while intent was persisted')
    # Reserve enough API budget to observe the postcondition after the POST.
    _rate_and_repository(api)
    guard()
    try:
        if batch:
            api.add_many(subject['number'], additions)
        else:
            api.add(subject['number'], additions[0])
        after = snapshot(api, subject['number'])
    except (ValueError, RuntimeError, OSError, KeyError):
        return {**result, 'status': 'write-outcome-uncertain'}
    if (any(after[key] != before[key] for key in ('id', 'state', 'draft', 'head', 'base', 'authorId',
                                                   'authorLogin', 'authorType', 'fileCount', 'paths'))
            or set(after['labels']) != set(before['labels']) | set(additions)):
        return {**result, 'afterLabels': after['labels'], 'status': 'postcondition-drift'}
    return {**result, 'afterLabels': after['labels'], 'status': 'applied-and-verified'}
