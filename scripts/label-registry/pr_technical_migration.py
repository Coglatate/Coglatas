"""Explicitly approved additive technical migration for active or historical PRs."""
import re

from pr_component_migration import (
    HELD, NATIVE_FIELDS, ComponentPullRequestGitHub, as_pr, full_sha, matches, post_matches,
)
from apply_pr_classification import GitHub as ClassificationGitHub, snapshot, valid_path
from classify import classify
from plan_sync import plan_sync
from preflight_item import prestate
from provision_minimum import REPOSITORY, REPOSITORY_ID, fingerprint

MODE = 'human-selected-pr-technical-additions'
NAMESPACES = frozenset({'area', 'architecture', 'ci', 'component', 'layer', 'tech', 'test'})
EXCLUDED = HELD | {245, 3690}
MAX_LABELS = 8
MAX_TARGETS = 150


class TechnicalGitHub(ComponentPullRequestGitHub):
    def __init__(self, state, *, writer_gate=None):
        super().__init__(writer_gate=writer_gate)
        if state not in ('open', 'closed'):
            raise ValueError('invalid technical PR migration state')
        self.state = state

    def issue(self, number):
        check_number(number)
        return as_pr(snapshot(ClassificationGitHub(), number, state=self.state))


def check_number(number):
    if type(number) is not int or not 1 <= number <= 999999999 or number in EXCLUDED:
        raise ValueError('invalid or held PR number')


def _validate_native(native, number, state):
    if (state not in ('open', 'closed') or not isinstance(native, dict) or set(native) != NATIVE_FIELDS
            or type(native['number']) is not int or native['number'] != number or native['state'] != state
            or type(native['draft']) is not bool or not all(full_sha(native[key]) for key in ('head', 'base'))
            or type(native['fileCount']) is not int or not 1 <= native['fileCount'] < 3000
            or not isinstance(native['paths'], list) or not native['fileCount'] <= len(native['paths']) <= 2 * native['fileCount']
            or any(not valid_path(path) for path in native['paths']) or sorted(set(native['paths'])) != native['paths']
            or not isinstance(native['labels'], list)
            or any(not isinstance(label, str) or not label for label in native['labels'])
            or len({label.casefold() for label in native['labels']}) != len(native['labels'])
            or type(native['authorId']) is not int or native['authorId'] < 1
            or not isinstance(native['authorLogin'], str) or not native['authorLogin']
            or native['authorType'] not in ('User', 'Bot')):
        raise ValueError('invalid or incomplete native PR evidence')
    before = prestate(as_pr(native))
    if not before['evidenceComplete']:
        raise ValueError('incomplete native PR pre-state')
    return before


def eligible(native, number, state, registry, dispositions, rules):
    check_number(number)
    _validate_native(native, number, state)
    if registry.get('status') != 'active':
        raise ValueError('canonical registry is not active')
    proposal = classify(native['paths'], True, {'metadata_verified': False}, rules)
    evidence = {row['name']: row['evidencePaths'] for row in proposal['candidates']}
    existing = set(native['labels'])
    legacy = {row['name']: row['suggestedTargets'] for row in dispositions['entries']}
    compatible = {target for name in existing for target in legacy.get(name, [])}
    active = {row['name'] for row in registry['labels'] if row['lifecycle'] == 'active'}
    candidates = {}
    for label in registry['labels']:
        name, namespace = label['name'], label['namespace']
        scope = registry['namespacePolicies'][namespace]
        if (name not in active or namespace not in NAMESPACES or name not in evidence
                or scope.get('protected') is not False or scope.get('derived') is not False
                or scope.get('manualAssignable') is not True or scope.get('cardinality') != 'multiple'
                or 'pull-request' not in scope.get('appliesTo', [])
                or any(peer.casefold() == name.casefold() for peer in existing)
                or (state == 'closed' and name not in compatible)):
            continue
        peers = {peer for peer in existing if re.match(
            r'^' + re.escape(namespace) + r'\s*:', peer.strip(), re.IGNORECASE)}
        legacy_peers = {target for target in compatible if target.startswith(namespace + ': ')}
        if (peers | legacy_peers) <= (active & evidence.keys()):
            candidates[name] = evidence[name]
    return candidates


def plan_item(number, additions, native, state, registry, dispositions, rules):
    if (not isinstance(additions, list) or not 1 <= len(additions) <= MAX_LABELS
            or any(not isinstance(name, str) for name in additions)
            or additions != sorted(set(additions))):
        raise ValueError('invalid exact PR additions')
    candidates = eligible(native, number, state, registry, dispositions, rules)
    if not set(additions) <= candidates.keys():
        raise ValueError('classification lacks applicable evidence or conflicts with current labels')
    return {'number': number, 'preState': prestate(as_pr(native)), 'native': native,
            'add': additions, 'evidencePaths': {label: candidates[label] for label in additions}}


def registry_scope_digest(registry, names):
    """Pin manual assignment controls and exact metadata for selected definitions."""
    definitions = [row for row in registry['labels'] if row['name'] in names]
    namespaces = {row['namespace'] for row in definitions}
    governed = ('appliesTo', 'cardinality', 'color', 'derived', 'manualAssignable', 'protected')
    return fingerprint({
        'status': registry['status'],
        'definitions': [{key: row[key] for key in ('name', 'namespace', 'description', 'lifecycle')}
                        for row in definitions],
        'namespaces': {namespace: {key: registry['namespacePolicies'][namespace][key] for key in governed}
                       for namespace in namespaces},
    })


def build_plan(rows, state, revision, registry, dispositions, rules, observed_labels):
    if not full_sha(revision) or not isinstance(rows, list) or not 1 <= len(rows) <= MAX_TARGETS:
        raise ValueError('untrusted source revision or selection size')
    items = []
    for row in rows:
        item = plan_item(row['number'], row['add'], row['native'], state, registry, dispositions, rules)
        items.append(item)
    items.sort(key=lambda item: item['number'])
    names = {name for item in items for name in item['add']}
    selected = {**registry, 'labels': [entry for entry in registry['labels'] if entry['name'] in names]}
    live = plan_sync(selected, dispositions, observed_labels)
    if live['create'] or live['update'] or live['conflicts']:
        raise ValueError('live definitions are absent or differ from registry')
    body = {'mode': MODE, 'repository': REPOSITORY, 'repositoryId': REPOSITORY_ID, 'state': state,
            'sourceMainSha': revision, 'registrySha256': registry_scope_digest(registry, names),
            'dispositionsSha256': fingerprint(dispositions), 'rulesSha256': fingerprint(rules), 'items': items}
    plan = {**body, 'planSha256': fingerprint(body)}
    verify_plan(plan, registry, dispositions, plan['planSha256'], rules=rules)
    return plan


def verify_plan(plan, registry, dispositions, approved_hash, *, rules):
    keys = {'mode', 'repository', 'repositoryId', 'state', 'sourceMainSha', 'registrySha256',
            'dispositionsSha256', 'rulesSha256', 'items', 'planSha256'}
    if (not isinstance(plan, dict) or set(plan) != keys or plan['mode'] != MODE
            or plan['repository'] != REPOSITORY or plan['repositoryId'] != REPOSITORY_ID
            or plan['state'] not in ('open', 'closed') or not full_sha(plan['sourceMainSha'])
            or plan['dispositionsSha256'] != fingerprint(dispositions)
            or plan['rulesSha256'] != fingerprint(rules) or plan['planSha256'] != approved_hash
            or fingerprint({key: value for key, value in plan.items() if key != 'planSha256'}) != approved_hash
            or not isinstance(plan['items'], list) or not 1 <= len(plan['items']) <= MAX_TARGETS):
        raise ValueError('invalid technical PR migration plan or exact approval')
    last = 0
    for item in plan['items']:
        expected = plan_item(item['number'], item['add'], item['native'], plan['state'], registry, dispositions, rules)
        if item != expected or item['number'] <= last:
            raise ValueError('technical migration evidence or item ordering differs')
        last = item['number']
    names = {name for item in plan['items'] for name in item['add']}
    if registry_scope_digest(registry, names) != plan['registrySha256']:
        raise ValueError('approved technical label registry scope drifted')
