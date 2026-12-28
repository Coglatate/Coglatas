#!/usr/bin/env python3
"""Bounded, explicitly approved additive classification using legacy labels or native GitHub evidence."""
import argparse
import json
import os
import re
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

from issue_migration import GitHub, MAX_ITEMS, execute, resume_cursor
from preflight_item import compare, prestate
from provision_minimum import REPOSITORY, REPOSITORY_ID, fingerprint, gh
from validate import LABEL_DIR, read_json, validate

ALLOWED = frozenset({'type: enhancement', 'type: dependency'})
HISTORICAL_MODE = 'human-selected-historical-additions'
ACTIVE_ENHANCEMENT_MODE = 'human-selected-open-issue-enhancement-additions'
CLOSED_JAVASCRIPT_MODE = 'human-selected-closed-pr-javascript-additions'
JAVASCRIPT = 'tech: javascript'
CLOSED_DUPLICATE_MODE = 'human-selected-closed-issue-duplicate-additions'
DUPLICATE = 'resolution: duplicate'
DUPLICATE_REASON = 'DUPLICATE'
CLASSIFICATION_PATH = str(Path(__file__).resolve().parents[1] / 'label-classification')
if CLASSIFICATION_PATH not in sys.path:
    sys.path.insert(0, CLASSIFICATION_PATH)
from observe_issue_type import project_resolution

DUPLICATE_QUERY = '''query($number:Int!) {
  rateLimit { remaining }
  repository(owner:"Coglatate",name:"Coglatas") {
    databaseId nameWithOwner
    issue(number:$number) {
      id number state stateReason updatedAt
      labels(first:100) { totalCount nodes { name } pageInfo { hasNextPage } }
    }
  }
}'''


def native_pr_snapshot(number):
    from apply_pr_classification import GitHub as ClassificationGitHub, snapshot

    return snapshot(ClassificationGitHub(), number, state='closed')


def javascript_evidence(snapshot):
    paths = snapshot['paths']
    relevant = [path for path in paths if path.rsplit('/', 1)[-1] in ('package.json', 'package-lock.json', 'npm-shrinkwrap.json')
                or path.endswith(('.js', '.jsx', '.mjs', '.cjs'))]
    if not relevant:
        raise ValueError('no corroborating JavaScript paths')
    return {'headSha': snapshot['head'], 'baseSha': snapshot['base'], 'pathsSha256': fingerprint(paths),
            'paths': relevant}


class HistoricalJavascriptGitHub(GitHub):
    def issue(self, number):
        issue = super().issue(number)
        issue['_javascript'] = native_pr_snapshot(number)
        return issue


def javascript_matches(item, current, *, post=False):
    expected = item['preState']
    snapshot = current['_javascript']
    labels = sorted(set(expected['labels']) | (set(item['add']) if post else set()))
    return (snapshot['id'] == expected['nodeId'] and snapshot['number'] == item['number']
            and snapshot['state'] == 'closed' and snapshot['labels'] == labels
            and snapshot['updatedAt'] == current['updated_at']
            and javascript_evidence(snapshot) == item['javascriptEvidence']
            and (post or compare(expected, current)['evidenceMatches']))


def duplicate_snapshot(number, source, response):
    if not isinstance(response, dict) or response.get('errors'):
        raise ValueError('native duplicate evidence unavailable')
    try:
        data = response['data']
        repo = data['repository']
        issue = repo['issue']
        connection = issue['labels']
        nodes = connection['nodes']
        remaining = data['rateLimit']['remaining']
        if (type(repo['databaseId']) is not int or repo['databaseId'] != REPOSITORY_ID
                or repo['nameWithOwner'] != REPOSITORY or type(remaining) is not int
                or remaining < 60 or type(issue['number']) is not int or issue['number'] != number
                or not isinstance(nodes, list) or type(connection['totalCount']) is not int
                or connection['totalCount'] != len(nodes) or connection['pageInfo']['hasNextPage'] is not False
                or issue['state'] not in ('OPEN', 'CLOSED')):
            raise ValueError('incomplete or mismatched native duplicate evidence')
        native = prestate({'number': number, 'node_id': issue['id'], 'state': issue['state'].lower(),
                           'updated_at': issue['updatedAt'], 'labels': nodes})
        if not native['evidenceComplete'] or native != prestate(source):
            raise ValueError('native issue evidence differs from REST observation')
        return issue['stateReason'] == DUPLICATE_REASON and source.get('state_reason') == 'duplicate'
    except (KeyError, TypeError) as error:
        raise ValueError('malformed native duplicate evidence') from error


class HistoricalDuplicateGitHub(GitHub):
    def issue(self, number):
        issue = super().issue(number)
        response = gh(['gh', 'api', 'graphql', '-f', 'query=' + DUPLICATE_QUERY,
                       '-F', 'number=' + str(number)])
        issue['_nativeDuplicate'] = duplicate_snapshot(number, issue, response)
        return issue


def duplicate_matches(item, current, *, post=False):
    if current.get('_nativeDuplicate') is not True or current.get('state') != 'closed':
        return False
    if post:
        # The shared executor also verifies the exact after-label set and item identity.
        return current.get('number') == item['number']
    if not compare(item['preState'], current)['evidenceMatches']:
        return False
    return duplicate_candidate(item['preState']['labels'])


def duplicate_candidate(labels):
    return project_resolution('CLOSED', DUPLICATE_REASON, True, labels)['candidate'] == DUPLICATE


def active_item_matches(item, current):
    return 'type' in current and current['type'] is None and compare(item['preState'], current)['evidenceMatches']


def policy(registry, labels, kind, *, active_enhancement=False, javascript=False, duplicate=False):
    if registry.get('status') != 'active' or kind not in ('issue', 'pull-request'):
        raise ValueError('historical migration policy is unavailable')
    if not labels or not labels <= ({DUPLICATE} if duplicate else {JAVASCRIPT} if javascript else ALLOWED):
        raise ValueError('historical label selection is outside the fixed allowlist')
    entries = [entry for entry in registry['labels'] if entry['name'] in labels]
    if len(entries) != len(labels) or {entry['name'] for entry in entries} != labels:
        raise ValueError('missing or duplicate historical definitions')
    for entry in entries:
        namespace = registry['namespacePolicies'][entry['namespace']]
        expected_namespace = 'resolution' if duplicate else 'tech' if javascript else 'type'
        if (entry['namespace'] != expected_namespace or entry.get('lifecycle') != 'active'
                or namespace.get('protected') is not False or namespace.get('manualAssignable') is not True
                or ((active_enhancement or javascript or duplicate) and namespace.get('derived') is not False)
                or kind not in namespace.get('appliesTo', [])
                or (duplicate and (namespace.get('cardinality') != 'at-most-one'
                                   or namespace.get('autoAssignable') is not False
                                   or 'automationOwner' in entry or 'automationOwners' in entry))):
            raise ValueError('historical definition is not active and manually assignable')


def validate_item(item, kind, dispositions, *, active_enhancement=False, javascript=False, duplicate=False):
    state = 'open' if active_enhancement else 'closed'
    keys = {'number', 'preState', 'add', 'evidence', 'investigationReasons', 'cardinalityConflicts'}
    if javascript:
        keys.add('javascriptEvidence')
    if not isinstance(item, dict) or set(item) != keys:
        raise ValueError('invalid historical item')
    try:
        before = item['preState']
        source = {'number': before['number'], 'node_id': before['nodeId'], 'updated_at': before['updatedAt'],
                  'state': before['state'], 'labels': [{'name': label} for label in before['labels']]}
        if kind == 'pull-request':
            source['pull_request'] = {}
        if (prestate(source) != before or not before['evidenceComplete'] or before['kind'] != kind
                or before['state'] != state or before['number'] != item['number']):
            raise ValueError('legacy migration pre-state is incomplete')
    except (KeyError, TypeError) as error:
        raise ValueError('invalid historical pre-state') from error
    additions = item['add']
    if (type(item['number']) is not int or not isinstance(additions, list) or not additions
            or additions != sorted(set(additions)) or not set(additions) <= ({DUPLICATE} if duplicate else {JAVASCRIPT} if javascript else ALLOWED)
            or (not javascript and not duplicate and any(re.match(r'^type\s*:', label.strip(), re.IGNORECASE)
                                       for label in before['labels']))
            or not isinstance(item['evidence'], dict) or set(item['evidence']) != set(additions)
            or not isinstance(item['investigationReasons'], list)
            or any(not isinstance(flag, str) or not flag for flag in item['investigationReasons'])
            or not isinstance(item['cardinalityConflicts'], list) or item['cardinalityConflicts']):
        raise ValueError('invalid or conflicting historical selection')
    if duplicate:
        if (kind != 'issue' or additions != [DUPLICATE]
                or item['evidence'] != {DUPLICATE: [DUPLICATE_REASON]}
                or not duplicate_candidate(before['labels'])):
            raise ValueError('native duplicate resolution evidence is missing or conflicts')
        return
    entries = {entry['name'].casefold(): entry for entry in dispositions['entries']}
    existing = {label.casefold() for label in before['labels']}
    if javascript:
        proof = item['javascriptEvidence']
        if (kind != 'pull-request' or 'javascript' not in before['labels'] or JAVASCRIPT in existing
                or item['evidence'] != {JAVASCRIPT: ['javascript']} or not isinstance(proof, dict)
                or set(proof) != {'headSha', 'baseSha', 'pathsSha256', 'paths'}
                or any(not isinstance(proof[key], str) or not re.fullmatch(pattern, proof[key])
                       for key, pattern in (('headSha', r'[0-9a-f]{40}'), ('baseSha', r'[0-9a-f]{40}'),
                                            ('pathsSha256', r'[0-9a-f]{64}')))
                or not isinstance(proof['paths'], list) or not proof['paths']
                or any(not isinstance(path, str) or not path for path in proof['paths'])):
            raise ValueError('historical JavaScript requires exact legacy and native path evidence')
    if active_enhancement and (kind != 'issue' or additions != ['type: enhancement']
                               or item['evidence'] != {'type: enhancement': ['enhancement']}
                               or 'enhancement' not in before['labels']
                               or any(target.startswith('type: ')
                                      for label in existing - {'enhancement'}
                                      for target in entries.get(label, {}).get('suggestedTargets', []))):
        raise ValueError('open issue requires exact, unambiguous legacy enhancement evidence')
    for target, evidence in item['evidence'].items():
        if (not isinstance(evidence, list) or not evidence or any(not isinstance(x, str) or not x for x in evidence)
                or evidence != sorted(set(evidence))):
            raise ValueError('missing historical legacy evidence')
        for legacy in evidence:
            disposition = entries.get(legacy.casefold())
            if legacy.casefold() not in existing or not disposition or target not in disposition['suggestedTargets']:
                raise ValueError('historical evidence does not support selected label')


def build_plan(proposal, selections, registry, dispositions, kind, *, active_enhancement=False,
               observe_js=None, observe_duplicate=None):
    javascript = observe_js is not None
    duplicate = observe_duplicate is not None
    if not isinstance(proposal, dict) or not isinstance(selections, list) or not selections:
        raise ValueError('invalid historical proposal or selection')
    if active_enhancement and (kind != 'issue' or len(selections) > MAX_ITEMS):
        raise ValueError('active enhancement plan requires a bounded open-issue selection')
    if javascript and (kind != 'pull-request' or active_enhancement or len(selections) > 100):
        raise ValueError('historical JavaScript requires a bounded closed PR selection')
    if duplicate and (kind != 'issue' or active_enhancement or javascript or len(selections) > 100):
        raise ValueError('native duplicate migration requires a bounded closed issue selection')
    state = 'open' if active_enhancement else 'closed'
    digest = proposal.get('proposalSha256')
    if (proposal.get('mode') != 'proposal-only' or proposal.get('executable') is not False
            or not isinstance(digest, str) or fingerprint({k: v for k, v in proposal.items() if k != 'proposalSha256'}) != digest
            or proposal['capture']['repository'] != REPOSITORY or proposal['capture']['repositoryId'] != REPOSITORY_ID
            or proposal['inputDigests']['registrySha256'] != fingerprint(registry)
            or proposal['inputDigests']['dispositionsSha256'] != fingerprint(dispositions)):
        raise ValueError('proposal does not match historical repository or policy')
    rows = proposal['itemProposal']['items']
    if (not isinstance(rows, list) or len(rows) != proposal['itemProposal']['itemsProcessed']
            or len(rows) != proposal['capture']['issuesAndPullRequests']):
        raise ValueError('invalid proposal coverage')
    index = {}
    for row in rows:
        if not isinstance(row, dict) or type(row.get('number')) is not int or row['number'] in index:
            raise ValueError('invalid or duplicate proposal item')
        index[row['number']] = row
    items = []
    for choice in selections:
        if (not isinstance(choice, dict) or set(choice) != {'number', 'add'} or type(choice['number']) is not int
                or choice['number'] not in index or not isinstance(choice['add'], list) or not choice['add']
                or any(not isinstance(x, str) for x in choice['add']) or len(set(choice['add'])) != len(choice['add'])):
            raise ValueError('invalid historical selection')
        row = index[choice['number']]
        if row.get('kind') != kind or row.get('state') != state:
            raise ValueError('selection does not match the approved item kind or state')
        if duplicate:
            evidence = {DUPLICATE: [DUPLICATE_REASON]}
        else:
            candidates = row['addCandidates']
            if not isinstance(candidates, list) or any(not isinstance(c, dict) or set(c) != {'name', 'evidenceLegacyLabels'} for c in candidates):
                raise ValueError('invalid historical candidate evidence')
            mapped = {candidate['name']: candidate['evidenceLegacyLabels'] for candidate in candidates}
            if len(mapped) != len(candidates) or any(name not in mapped for name in choice['add']):
                raise ValueError('selection lacks unique candidate evidence')
            evidence = {name: mapped[name] for name in sorted(choice['add'])}
        item = {'number': choice['number'], 'preState': row['preState'], 'add': sorted(choice['add']),
                'evidence': evidence, 'investigationReasons': row['investigationReasons'],
                'cardinalityConflicts': row['cardinalityConflicts']}
        if javascript:
            observed = observe_js(choice['number'])
            item['javascriptEvidence'] = javascript_evidence(observed)
            if (observed['id'] != item['preState']['nodeId'] or observed['number'] != item['number']
                    or observed['state'] != 'closed' or observed['updatedAt'] != item['preState']['updatedAt']
                    or observed['labels'] != item['preState']['labels']):
                raise ValueError('historical JavaScript capture differs from fresh native evidence')
        validate_item(item, kind, dispositions, active_enhancement=active_enhancement, javascript=javascript, duplicate=duplicate)
        if duplicate and not duplicate_matches(item, observe_duplicate(item['number'])):
            raise ValueError('native duplicate evidence differs from captured closed issue')
        items.append(item)
    items.sort(key=lambda item: item['number'])
    if len({item['number'] for item in items}) != len(items):
        raise ValueError('duplicate historical selection')
    labels = {label for item in items for label in item['add']}
    policy(registry, labels, kind, active_enhancement=active_enhancement, javascript=javascript, duplicate=duplicate)
    first_limit = ('Each active enhancement mapping requires human review, exact-plan approval, '
                   'and fresh native Issue Type evidence with no assigned type.'
                   if active_enhancement else 'Each historical mapping requires human review and exact-plan approval.')
    mode = ACTIVE_ENHANCEMENT_MODE if active_enhancement else HISTORICAL_MODE
    if javascript:
        mode = CLOSED_JAVASCRIPT_MODE
        first_limit = 'Each JavaScript mapping requires explicit approval and matching native changed-file evidence.'
    if duplicate:
        mode = CLOSED_DUPLICATE_MODE
        first_limit = 'Closed issue duplicate resolution requires exact approval and matching native closure evidence.'
    plan = {'mode': mode,
            'repository': REPOSITORY, 'repositoryId': REPOSITORY_ID,
            'kind': kind, 'registrySha256': fingerprint(registry), 'dispositionsSha256': fingerprint(dispositions),
            'sourceProposalSha256': digest, 'items': items,
            'limitations': [first_limit,
                            'No review outcomes or pending-review states are inferred.',
                            'Legacy labels are preserved; no rollback or deletion is performed.']}
    plan['planSha256'] = fingerprint(plan)
    return plan


def verify_plan(plan, registry, dispositions, approved_hash):
    keys = {'mode', 'repository', 'repositoryId', 'kind', 'registrySha256', 'dispositionsSha256',
            'sourceProposalSha256', 'items', 'limitations', 'planSha256'}
    if (not isinstance(plan, dict) or set(plan) != keys
            or plan['mode'] not in (HISTORICAL_MODE, ACTIVE_ENHANCEMENT_MODE, CLOSED_JAVASCRIPT_MODE, CLOSED_DUPLICATE_MODE)
            or plan['repository'] != REPOSITORY or plan['repositoryId'] != REPOSITORY_ID
            or plan['registrySha256'] != fingerprint(registry) or plan['dispositionsSha256'] != fingerprint(dispositions)
            or not isinstance(plan['sourceProposalSha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', plan['sourceProposalSha256'])
            or not isinstance(plan['limitations'], list) or any(not isinstance(x, str) or not x for x in plan['limitations'])
            or not isinstance(plan['items'], list) or not 1 <= len(plan['items']) <= 5000
            or plan['planSha256'] != approved_hash or fingerprint({k: v for k, v in plan.items() if k != 'planSha256'}) != approved_hash):
        raise ValueError('historical plan or exact approval is invalid')
    active_enhancement = plan['mode'] == ACTIVE_ENHANCEMENT_MODE
    javascript = plan['mode'] == CLOSED_JAVASCRIPT_MODE
    duplicate = plan['mode'] == CLOSED_DUPLICATE_MODE
    if duplicate and (plan['kind'] != 'issue' or len(plan['items']) > 100):
        raise ValueError('native duplicate migration requires a bounded closed issue selection')
    if active_enhancement and (plan['kind'] != 'issue' or len(plan['items']) > MAX_ITEMS):
        raise ValueError('active enhancement plan requires a bounded open-issue selection')
    if javascript and (plan['kind'] != 'pull-request' or len(plan['items']) > 100):
        raise ValueError('historical JavaScript requires a bounded closed PR selection')
    last, labels = 0, set()
    for item in plan['items']:
        validate_item(item, plan['kind'], dispositions, active_enhancement=active_enhancement, javascript=javascript, duplicate=duplicate)
        if item['number'] <= last:
            raise ValueError('duplicate or unordered historical item')
        last = item['number']
        labels.update(item['add'])
    policy(registry, labels, plan['kind'], active_enhancement=active_enhancement, javascript=javascript, duplicate=duplicate)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--build-plan', action='store_true')
    mode.add_argument('--apply', action='store_true')
    for flag in ('proposal-file', 'selection-file', 'plan-file', 'receipt-file', 'resume-from', 'stop-file'):
        parser.add_argument('--' + flag, type=Path)
    parser.add_argument('--kind', choices=['issue', 'pull-request'])
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument('--active-enhancement', action='store_true',
                        help='build a plan to add type: enhancement to explicitly selected open issues')
    scope.add_argument('--historical-javascript', action='store_true',
                       help='build a plan for corroborated JavaScript labels on explicitly selected closed PRs')
    scope.add_argument('--historical-duplicate', action='store_true',
                       help='build a native duplicate resolution plan for explicitly selected closed issues')
    parser.add_argument('--approve-plan')
    parser.add_argument('--max-items', type=int, default=1)
    args = parser.parse_args()
    try:
        registry, dispositions = read_json(LABEL_DIR / 'registry.json'), read_json(LABEL_DIR / 'legacy-dispositions.json')
        if validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'), read_json(LABEL_DIR / 'legacy-dispositions.schema.json')):
            raise ValueError('registry validation failed')
        if args.build_plan and args.kind and args.proposal_file and args.selection_file and not any((args.plan_file, args.receipt_file, args.approve_plan, args.resume_from, args.stop_file)):
            result = build_plan(read_json(args.proposal_file), read_json(args.selection_file), registry,
                                dispositions, args.kind, active_enhancement=args.active_enhancement,
                                observe_js=native_pr_snapshot if args.historical_javascript else None,
                                observe_duplicate=HistoricalDuplicateGitHub().issue if args.historical_duplicate else None)
        elif (args.apply and not any((args.kind, args.active_enhancement, args.historical_javascript, args.historical_duplicate,
                                     args.proposal_file, args.selection_file))
              and args.plan_file and args.receipt_file and args.approve_plan):
            plan = read_json(args.plan_file)
            verify_plan(plan, registry, dispositions, args.approve_plan)
            after = resume_cursor([json.loads(line) for line in args.resume_from.read_text(encoding='utf-8').splitlines() if line.strip()], plan, args.approve_plan) if args.resume_from else 0
            execution_id = str(uuid.uuid4())
            descriptor = os.open(args.receipt_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
                def emit(entry):
                    stream.write(json.dumps({'recordedAtUtc': datetime.now(timezone.utc).isoformat(),
                                             'executionId': execution_id, **entry}, sort_keys=True) + '\n')
                    stream.flush()
                    os.fsync(stream.fileno())
                def stop_requested():
                    if not args.stop_file:
                        return False
                    if not args.stop_file.parent.is_dir():
                        raise OSError('stop-file directory unavailable')
                    try:
                        args.stop_file.lstat()
                        return True
                    except FileNotFoundError:
                        return False
                labels = {label for item in plan['items'] for label in item['add']}
                active_enhancement = plan['mode'] == ACTIVE_ENHANCEMENT_MODE
                javascript = plan['mode'] == CLOSED_JAVASCRIPT_MODE
                api = HistoricalJavascriptGitHub() if javascript else GitHub()
                item_matches = active_item_matches if active_enhancement else None
                post_matches = (lambda _, current: 'type' in current and current['type'] is None) if active_enhancement else None
                if javascript:
                    item_matches = javascript_matches
                    post_matches = lambda item, current: javascript_matches(item, current, post=True)
                if plan['mode'] == CLOSED_DUPLICATE_MODE:
                    api = HistoricalDuplicateGitHub()
                    item_matches = duplicate_matches
                    post_matches = lambda item, current: duplicate_matches(item, current, post=True)
                result = execute(plan, registry, dispositions, api, args.approve_plan, after, args.max_items, emit,
                                 stop_requested, verifier=verify_plan, allowed_labels=labels, kind=plan['kind'],
                                 state='open' if active_enhancement else 'closed',
                                 item_matches=item_matches, post_matches=post_matches)
        else:
            raise ValueError('specify build-plan or apply inputs')
        print(json.dumps(result, indent=2, sort_keys=True))
        return 1 if args.apply and result['status'] != 'complete' else 0
    except (OSError, ValueError, RuntimeError, KeyError, TypeError) as error:
        print(f'historical migration stopped: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
