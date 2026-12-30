"""Bounded initial PR triage from current GitHub evidence."""
import re
import argparse
import subprocess
import json
import time
from datetime import datetime, timezone
from types import SimpleNamespace

import apply_initial_pr as initial
import native_review_decision as native
import select_review_batch
from apply_initial_issue import REGISTRY, gh
from lifecycle_additive_ledger import digest
from preflight_item import prestate
from thread_attention_canary import LabelPostFailure

WINDOW_SECONDS = 900
ROTATION_BANDS = 256
BAND_WIDTH = 32
INVENTORY_ROTATION_INTERVAL = 3
OBSERVATION_LIMIT = 3
HISTORICAL_LIMIT = 1
RECENT_LIMIT = 7
RECENT_PAGE_SIZE = 100
LOOKBACK_WINDOWS = 5
MAX_CORE_CALLS_PER_PLAN = 3 + 2 * (1 + 5 + 1) + 2 * 5
SCHEDULED_CORE_BUDGET = 3 + select_review_batch.MAX_PAGES + 1 + (
    RECENT_LIMIT + HISTORICAL_LIMIT
) * MAX_CORE_CALLS_PER_PLAN
SCHEDULED_GRAPHQL_BUDGET = 100 + 2 + 2 * (RECENT_LIMIT + HISTORICAL_LIMIT)
SCHEDULED_SECONDS = 150


class ObservationDeadline(RuntimeError):
    pass


def recent_candidates(api, inventory, window):
    lower = max(0, window - LOOKBACK_WINDOWS + 1) * WINDOW_SECONDS
    upper = (window + 1) * WINDOW_SECONDS
    rows = api([f'repos/{initial.REPOSITORY}/pulls?state=open&sort=created&direction=desc'
                f'&per_page={RECENT_PAGE_SIZE}&page=1'])
    if not isinstance(rows, list) or len(rows) > RECENT_PAGE_SIZE:
        raise ValueError('invalid recent PR page')
    known = set(inventory)
    seen, candidates_in_window = set(), []
    previous = float('inf')
    for row in rows:
        number = row.get('number') if isinstance(row, dict) else None
        if (type(number) is not int or number <= 0 or number in seen or row.get('state') != 'open'
                or type(row.get('draft')) is not bool or not isinstance(row.get('created_at'), str)):
            raise ValueError('invalid recent PR identity')
        created = datetime.strptime(row['created_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp()
        if created > previous or number not in known or created >= upper:
            raise ValueError('recent PR page disagrees with scheduled inventory or window')
        seen.add(number)
        previous = created
        if created >= lower and not row['draft']:
            candidates_in_window.append((created, number))
    current = window * WINDOW_SECONDS
    candidates_in_window.sort(key=lambda item: (item[0] < current, -item[0], item[1]))
    numbers = [number for _, number in candidates_in_window]
    return numbers, {'lookbackAfterInclusive': lower, 'lookbackBeforeExclusive': upper,
                     'recentPageTruncated': len(rows) == RECENT_PAGE_SIZE and previous >= lower,
                     'recentSlotsOverflow': max(0, len(numbers) - RECENT_LIMIT)}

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


def sufficient_budget(api, core, graphql):
    quota = api(['rate_limit'])
    resources = quota.get('resources', {}) if isinstance(quota, dict) else {}
    for name, minimum in (('core', core), ('graphql', graphql)):
        resource = resources.get(name) if isinstance(resources, dict) else None
        remaining = resource.get('remaining') if isinstance(resource, dict) else None
        if type(remaining) is not int or remaining < minimum:
            return False
    return True


def observe(api, registry, main_sha, numbers, read_native):
    observations = []
    for number in numbers:
        try:
            result = plan(api, registry, number, main_sha, read_native)
        except ObservationDeadline:
            result = {'status': 'not-observed-deadline'}
        except (ValueError, RuntimeError, KeyError, OSError):
            result = {'status': 'eligibility-unverified'}
        observations.append({'number': number, 'result': result})
    return observations


def observe_candidates(api, registry, main_sha, read_native=native.read_snapshot):
    numbers = candidates(api)
    if not sufficient_budget(api, 150, 30):
        return {'status': 'deferred-api-budget', 'numbers': numbers}
    return {'status': 'observed', 'numbers': numbers,
            'observations': observe(api, registry, main_sha, numbers[:OBSERVATION_LIMIT], read_native)}


def observe_window(api, registry, main_sha, window, read_native=native.read_snapshot, clock=time.monotonic):
    """Use fixed issue-number bounds unaffected by additions or removals in earlier bands."""
    if type(window) is not int or window < 0:
        raise ValueError('invalid scheduled observation window')
    lower = (window % ROTATION_BANDS) * BAND_WIDTH
    upper = lower + BAND_WIDTH
    evidence = {'window': window, 'afterExclusive': lower, 'throughInclusive': upper}
    deadline = clock() + SCHEDULED_SECONDS

    def within_budget(function):
        def checked(value):
            if clock() >= deadline:
                raise ObservationDeadline('scheduled observation deadline reached')
            return function(value)
        return checked

    bounded_api = within_budget(api)
    try:
        if not sufficient_budget(bounded_api, SCHEDULED_CORE_BUDGET, SCHEDULED_GRAPHQL_BUDGET):
            return {'status': 'deferred-api-budget', **evidence}
        inventory = select_review_batch.collect(SimpleNamespace(request=bounded_api))
        recent, lookback = recent_candidates(bounded_api, inventory, window)
    except ObservationDeadline:
        return {'status': 'deferred-observation-deadline', **evidence}
    recent = recent[:RECENT_LIMIT]
    in_band = [number for number in inventory if lower < number <= upper]
    # Step through the immutable number space, even when neighboring PRs close.
    cycle = window // ROTATION_BANDS
    after = lower + cycle * HISTORICAL_LIMIT % BAND_WIDTH
    ordered = [number for number in in_band if number > after]
    ordered.extend(number for number in in_band if number <= after)
    rotation = 'fixed-band'
    if window % INVENTORY_ROTATION_INTERVAL == INVENTORY_ROTATION_INTERVAL - 1 and inventory:
        rotation = 'inventory'
        index = (window // INVENTORY_ROTATION_INTERVAL) % len(inventory)
        ordered = inventory[index:] + inventory[:index]
    historical = [number for number in ordered if number not in recent][:HISTORICAL_LIMIT]
    selected = recent + historical
    return {**evidence, **lookback, 'status': 'observed', 'numbers': selected, 'recentNumbers': recent,
            'historicalNumbers': historical, 'historicalRotation': rotation,
            'historicalAfterExclusive': after if rotation == 'fixed-band' else None,
            'inventorySha256': digest(inventory), 'openPRsObserved': len(inventory),
            'aboveRotationLimit': sum(number > ROTATION_BANDS * BAND_WIDTH for number in inventory),
            'remainingInBand': len(set(in_band) - set(selected)),
            'observations': observe(bounded_api, registry, main_sha, selected, within_budget(read_native))}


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


def apply_one(api, registry, retained, main_sha, *, revision_guard, read_native=native.read_snapshot,
              post_label=None):
    """Apply once against an already retained, caller-verified write intent."""
    revision_guard()
    if retained.get('status') != 'planned':
        raise ValueError('a retained planned intent is required')
    number = retained['number']
    if plan(api, registry, number, main_sha, read_native) != retained:
        return {'status': 'skipped-drift', 'number': number}
    revision_guard()
    phase = 'post'
    try:
        if post_label is None:
            api(['--method', 'POST', f'repos/{initial.REPOSITORY}/issues/{number}/labels',
                 '-f', f'labels[]={initial.LABEL}'])
        else:
            post_label(number, initial.LABEL)
        phase = 'post-write-read'
        after = prestate(initial.read_labels_bounded(api, number))
        decision = read_native(number)
        history = initial.comment_only_review_history(api, number)
    except (ValueError, OSError, RuntimeError, KeyError, subprocess.SubprocessError) as error:
        result = {'status': 'write-or-verification-unknown', 'number': number, 'phase': phase}
        if phase == 'post' and isinstance(error, LabelPostFailure):
            result['postDiagnostics'] = error.diagnostics
        return result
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
    target = parser.add_mutually_exclusive_group()
    target.add_argument('--number', type=int)
    target.add_argument('--scheduled', action='store_true')
    parser.add_argument('--expected-main', required=True)
    args = parser.parse_args()
    if args.expected_main != verify_revision():
        parser.error('trusted main does not match the workflow revision')
    registry = json.loads(REGISTRY.read_text(encoding='utf-8'))
    if args.scheduled:
        result = observe_window(gh, registry, args.expected_main, int(time.time()) // WINDOW_SECONDS)
    elif args.number is None:
        result = observe_candidates(gh, registry, args.expected_main)
    else:
        result = plan(gh, registry, args.number, args.expected_main)
    if args.expected_main != verify_revision():
        parser.error('trusted main changed during observation')
    print(json.dumps({'mainSha': args.expected_main, 'result': result}, sort_keys=True))


if __name__ == '__main__':
    main()
