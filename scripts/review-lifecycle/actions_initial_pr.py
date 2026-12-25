"""Bounded initial PR triage from current GitHub evidence."""
import re
import argparse
import json

import apply_initial_pr as initial
import native_review_decision as native
from apply_initial_issue import REGISTRY, gh
from lifecycle_additive_ledger import digest
from preflight_item import prestate


def candidates(api, limit=10):
    if type(limit) is not int or not 1 <= limit <= 10:
        raise ValueError('candidate limit must be between 1 and 10')
    initial.repository(api)
    rows = api([f'repos/{initial.REPOSITORY}/pulls?state=open&sort=created&direction=desc&per_page={limit}&page=1'])
    if not isinstance(rows, list) or len(rows) > limit:
        raise ValueError('invalid PR candidate page')
    seen, selected = set(), []
    for row in rows:
        number = row.get('number') if isinstance(row, dict) else None
        if type(number) is not int or number <= 0 or number in seen or row.get('state') != 'open' or type(row.get('draft')) is not bool:
            raise ValueError('invalid PR candidate identity')
        seen.add(number)
        if not row['draft']:
            selected.append(number)
    return selected


def observe_candidates(api, registry, main_sha, read_native=native.read_snapshot):
    numbers = candidates(api)
    quota = api(['rate_limit'])
    resources = quota.get('resources', {}) if isinstance(quota, dict) else {}
    for name, minimum in (('core', 150), ('graphql', 30)):
        resource = resources.get(name) if isinstance(resources, dict) else None
        remaining = resource.get('remaining') if isinstance(resource, dict) else None
        if type(remaining) is not int or remaining < minimum:
            return {'status': 'deferred-api-budget', 'numbers': numbers}
    observations = []
    for number in numbers[:3]:
        try:
            result = plan(api, registry, number, main_sha, read_native)
        except (ValueError, RuntimeError, KeyError, OSError):
            result = {'status': 'eligibility-unverified'}
        observations.append({'number': number, 'result': result})
    return {'status': 'observed', 'numbers': numbers, 'observations': observations}


def plan(api, registry, number, main_sha, read_native=native.read_snapshot):
    if type(number) is not int or number <= 0 or not re.fullmatch('[0-9a-f]{40}', main_sha):
        raise ValueError('invalid PR number or trusted main SHA')
    initial.repository(api)
    initial.registered_label(api, registry)
    source = api([f'repos/{initial.REPOSITORY}/pulls/{number}'])
    decision = read_native(number)
    if (not isinstance(source, dict) or source.get('number') != number
            or not isinstance(source.get('node_id'), str) or not source['node_id']
            or not isinstance(source.get('head'), dict)
            or source.get('state') != 'open' or source.get('draft') is not False
            or decision['number'] != number or decision['state'] != 'OPEN' or decision['isDraft'] is not False
            or decision['headRefOid'] != source['head'].get('sha')
            or decision['updatedAt'] != source.get('updated_at')):
        return {'status': 'skipped-ineligible'}
    if decision['reviewDecision'] not in (None, 'REVIEW_REQUIRED'):
        return {'status': 'skipped-existing-native-review'}
    labels = prestate(initial.snapshot(api, source))['labels']
    if any(re.match(r'^review\s*:', name.strip(), re.IGNORECASE) for name in labels):
        return {'status': 'skipped-existing-review'}
    history = initial.comment_only_review_history(api, number)
    if history is None:
        return {'status': 'skipped-existing-native-review'}
    current = prestate(initial.snapshot(api, source))['labels']
    if current != labels or read_native(number) != decision:
        return {'status': 'skipped-drift'}
    intent = {'status': 'planned', 'repositoryId': initial.REPOSITORY_ID,
              'mainSha': main_sha, 'registrySha256': digest(registry), 'number': number,
              'nodeId': source['node_id'], 'headSha': decision['headRefOid'],
              'updatedAt': decision['updatedAt'], 'reviewDecision': decision['reviewDecision'],
              'commentHistorySha256': digest(history), 'before': labels, 'add': [initial.LABEL]}
    return {**intent, 'planSha256': digest(intent)}


def apply_one(api, registry, retained, main_sha, *, revision_guard, read_native=native.read_snapshot):
    """Apply once against an already retained, caller-verified write intent."""
    revision_guard()
    if retained.get('status') != 'planned':
        raise ValueError('a retained planned intent is required')
    number = retained['number']
    if plan(api, registry, number, main_sha, read_native) != retained:
        return {'status': 'skipped-drift', 'number': number}
    revision_guard()
    try:
        api(['--method', 'POST', f'repos/{initial.REPOSITORY}/issues/{number}/labels',
             '-f', f'labels[]={initial.LABEL}'])
        after = prestate(initial.read_labels_bounded(api, number))
        decision = read_native(number)
        history = initial.comment_only_review_history(api, number)
    except (ValueError, OSError, RuntimeError, KeyError):
        return {'status': 'write-or-verification-unknown', 'number': number}
    if (not after['evidenceComplete'] or after['nodeId'] != retained['nodeId']
            or after['state'] != 'open' or after['kind'] != 'pull-request'
            or set(after['labels']) != set(retained['before']) | {initial.LABEL}
            or decision['number'] != number or decision['state'] != 'OPEN' or decision['isDraft'] is not False
            or decision['headRefOid'] != retained['headSha']
            or decision['reviewDecision'] != retained['reviewDecision']
            or history is None or digest(history) != retained['commentHistorySha256']):
        return {'status': 'postcondition-drift', 'number': number}
    return {'status': 'applied-and-verified', 'number': number, 'planSha256': retained['planSha256']}


def main():
    from review_webhook_worker import verify_revision

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--number', type=int)
    parser.add_argument('--expected-main', required=True)
    args = parser.parse_args()
    if args.expected_main != verify_revision():
        parser.error('trusted main does not match the workflow revision')
    registry = json.loads(REGISTRY.read_text(encoding='utf-8'))
    if args.number is None:
        result = observe_candidates(gh, registry, args.expected_main)
    else:
        result = plan(gh, registry, args.number, args.expected_main)
    if args.expected_main != verify_revision():
        parser.error('trusted main changed during observation')
    print(json.dumps({'mainSha': args.expected_main, 'result': result}, sort_keys=True))


if __name__ == '__main__':
    main()
