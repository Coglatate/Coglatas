"""Plan and apply reviewed additive labels on open Coglatas PRs."""
import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone

from apply_pr_classification import (
    GitHub, REPO, REPO_ID, _pages, _rate_and_repository, definition_allowed, digest, snapshot,
)
from ordinary_canary_receipt import (
    configuration_sha, event_snapshot, is_sha, new_label_events, public_actions, public_read,
    reviewed_canary, verified_events, verify_receipt,
)
from tier1_qualification import ROOT, inputs, load, records

from technical_reconciliation import additive_candidates

sys.path.insert(0, str(ROOT / 'scripts/review-lifecycle'))
from pr_label_exclusions import TECHNICAL_LABEL_HELD as EXCLUDED

WINDOW = 8
MAX_POSTS = 2
MAX_ADDITIONS = 4
STABLE_FIELDS = ('number', 'id', 'state', 'draft', 'head', 'base', 'authorId',
                 'authorLogin', 'authorType', 'fileCount', 'paths')


def utcnow():
    return datetime.now(timezone.utc)


def emit(row):
    print(json.dumps(row, ensure_ascii=True, sort_keys=True), flush=True)


class ReadOnly:
    """Expose only the native reads used by discovery and plan verification."""

    def __init__(self, github):
        self.read = github.read


def open_window(api, run_number):
    pulls = _pages(api, f'repos/{REPO}/pulls', max_pages=8)
    numbers = [row['number'] for row in pulls]
    if (len(set(numbers)) != len(numbers) or
            any(type(number) is not int or number < 1 for number in numbers)):
        raise ValueError('open PR inventory is invalid or changed during pagination')
    candidates = sorted((row['number'] for row in pulls
                         if row['draft'] is False and row['base']['ref'] == 'main'
                         and row['number'] not in EXCLUDED), reverse=True)
    if not candidates:
        return []
    start = (run_number - 1) * WINDOW % len(candidates)
    return (candidates[start:] + candidates[:start])[:min(WINDOW, len(candidates))]


def predicted(api, allowed, number, registry, rules, dispositions):
    if number in EXCLUDED:
        raise ValueError('PR is held or reserved for another operation')
    current = snapshot(api, number, required_base_ref='main')
    if current['draft'] or not current['fileCount']:
        return current, []
    candidates = additive_candidates(current, 'open', registry, dispositions, rules)
    return current, sorted(candidates.keys() & allowed)


def canary_snapshot(api, canary, allowed, registry, rules, dispositions):
    current, names = predicted(api, allowed, canary['number'], registry, rules, dispositions)
    if current['head'] != canary['head'] or canary['label'] not in names:
        raise ValueError('canary head or candidate eligibility changed')
    definition_allowed(api, registry, canary['label'], batch=True)
    return current


def write_batch(api, number, before, additions, allowed, registry, rules, dispositions, guard, *,
                context, output=emit, clock=utcnow):
    if (not isinstance(allowed, frozenset) or not 1 <= len(additions) <= MAX_ADDITIONS
            or additions != sorted(set(additions)) or not set(additions) <= allowed):
        raise ValueError('mutation outside the exact allowlist or batch cap')
    events = event_snapshot(api, number)
    guard()
    started = clock().replace(microsecond=0)
    current, names = predicted(api, allowed, number, registry, rules, dispositions)
    if before != current or not set(additions) <= set(names):
        return 'skipped-evidence-drift'
    for name in additions:
        definition_allowed(api, registry, name, batch=True)
    audit = {'number': number, 'nodeId': current['id'], 'head': current['head'], 'base': current['base'],
             'beforeLabels': current['labels'], 'additions': additions, 'evidenceSha256': digest(current), **context}
    output({'status': 'write-intent', **audit})
    guard()
    if new_label_events(event_snapshot(api, number), events.keys()):
        return 'skipped-evidence-drift'
    final = snapshot(api, number, required_base_ref='main')
    if final != current:
        return 'skipped-evidence-drift'
    if not 0 <= (clock() - started).total_seconds() <= 60:
        return 'skipped-evidence-expired'
    try:
        api.add_many(number, additions)
        after = snapshot(api, number, required_base_ref='main')
        if (any(after[key] != before[key] for key in STABLE_FIELDS)
                or set(after['labels']) != set(before['labels']) | set(additions)):
            output({'status': 'postcondition-drift', 'afterLabels': after['labels'], **audit})
            return 'postcondition-drift'
        for name in additions:
            definition_allowed(api, registry, name, batch=True)
        native = verified_events(event_snapshot(api, number), events.keys(), additions, started)
    except (ValueError, RuntimeError, OSError, KeyError, TypeError):
        output({'status': 'write-outcome-uncertain', **audit})
        return 'write-outcome-uncertain'
    output({'status': 'applied-and-verified', 'afterLabels': after['labels'], 'nativeLabelEvents': native, **audit})
    return 'applied-and-verified'


def check_prior_runs(read_page, number, resume):
    if resume is not None and (type(resume) is not int or not 0 < resume < number):
        raise ValueError('invalid reviewed recovery run number')
    expected = set(range((resume or 0) + 1, number + 1))
    seen = set()
    for page in range(1, 11):
        rows = read_page(page)['workflow_runs']
        if not isinstance(rows, list) or not rows:
            break
        for row in rows:
            index = row['run_number']
            if index not in expected:
                continue
            if index in seen:
                raise ValueError('native workflow run history changed during pagination')
            seen.add(index)
            if index != number and (row['status'] != 'completed' or row['conclusion'] != 'success'
                                    or row['run_attempt'] != 1):
                raise ValueError(f'run number {index} requires native audit and reviewed recovery before writes')
        if expected == seen:
            return
    raise ValueError('native workflow run history is incomplete; verify or record a reviewed checkpoint')

def run(api, mode, number, policy, registry, rules, dispositions, *, guard, output=emit, context=None,
        preflight=False, dispatched_canary=False, canary_prestate=None, canary_config_sha=None,
        read_actions=public_actions, read_workflow=public_read):
    qualification = records(registry, rules, policy, dispositions)
    potential = frozenset(row['name'] for row in qualification if row['admissionFingerprint'] is not None)
    allowed = frozenset(row['name'] for row in qualification if row['productionEligible'])
    context = context or {}
    if mode not in ('dry-run', 'canary', 'normal'):
        raise ValueError('unsupported mode')
    if (preflight or dispatched_canary) and mode != 'dry-run':
        raise ValueError('canary preflight requires Dry Run mode')
    if mode != 'dry-run' and not allowed:
        raise ValueError('no reviewed Tier 1 admissions')
    _rate_and_repository(api)
    if preflight or mode in ('canary', 'normal'):
        config_sha = configuration_sha(registry, rules, policy)
        context = {**context, 'canaryConfigSha256': config_sha}
    if preflight:
        canary = reviewed_canary(policy['canary'], allowed, run_number=number if dispatched_canary else None)
        current = canary_snapshot(api, canary, allowed, registry, rules, dispositions)
        prestate_sha = digest(current)
        output({'status': 'canary-preflight', 'number': canary['number'], 'nodeId': current['id'],
                'head': current['head'], 'base': current['base'], 'beforeLabels': current['labels'],
                'evidenceSha256': prestate_sha, 'plannedAdditions': [canary['label']], **context})
        output({'status': 'summary', 'mode': 'dry-run', 'sampleSize': 1, 'attempts': 0,
                'plannedPosts': 1, 'qualifiedLabelCount': len(allowed), **context})
        return {'prestate': prestate_sha, 'config-sha256': config_sha}
    if mode == 'normal':
        receipt = verify_receipt(api, read_actions, read_workflow, policy=policy, allowed=allowed,
                                 run_number=number, config_sha=config_sha)
        context = {**context, 'verifiedCanaryRunId': receipt['runId']}

    limit = MAX_POSTS
    if mode == 'canary':
        canary = reviewed_canary(policy['canary'], allowed, run_number=number)
        current = canary_snapshot(api, canary, allowed, registry, rules, dispositions)
        if (not is_sha(canary_prestate, 64) or canary_prestate != digest(current)
                or canary_config_sha != config_sha):
            raise ValueError('canary apply requires the unchanged native prestate from the read-only preflight')
        result = write_batch(api, canary['number'], current, [canary['label']], allowed, registry,
                             rules, dispositions, guard, context={**context, 'canaryRunNumber': number},
                             output=output)
        if result != 'applied-and-verified':
            raise ValueError(f'canary did not produce a verified mutation ({result}); audit before resuming')
        output({'status': 'summary', 'mode': 'canary', 'sampleSize': 1, 'attempts': 1,
                'qualifiedLabelCount': len(allowed), **context})
        return

    numbers = open_window(api, number)
    attempts = 0
    planned_posts = 0
    observed = 0
    stop_reason = None
    for pr in numbers:
        before, names = predicted(api, potential if mode == 'dry-run' else allowed, pr, registry, rules, dispositions)
        observed += 1
        if mode == 'dry-run':
            eligible = sorted(set(names) & allowed)
            approved = eligible[:MAX_ADDITIONS] if planned_posts < limit else []
            for name in approved:
                definition_allowed(api, registry, name, batch=True)
            planned_posts += bool(approved)
            output({'status': 'dry-run', 'number': pr, 'head': before['head'], 'evidenceSha256': digest(before),
                    'candidates': names, 'plannedAdditions': approved,
                    'deferredAdditions': sorted(set(eligible) - set(approved)), **context})
            continue
        if not names:
            continue
        attempts += 1
        result = write_batch(api, pr, before, names[:MAX_ADDITIONS], allowed, registry, rules, dispositions,
                             guard, context=context, output=output)
        if result.startswith('skipped'):
            output({'status': result, 'number': pr, **context})
        if result != 'applied-and-verified':
            stop_reason = result
        if attempts == limit or stop_reason:
            break
    output({'status': 'summary', 'mode': mode, 'sampleSize': observed, 'windowSize': len(numbers),
            'attempts': attempts, 'plannedPosts': planned_posts, 'qualifiedLabelCount': len(allowed),
            'ownedPathCandidateCount': len(potential), **context})
    if stop_reason:
        raise ValueError(f'unverified write stopped the run ({stop_reason}); audit native state and label events before resuming')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['dry-run', 'canary', 'normal'])
    parser.add_argument('--local-read-only', type=int, metavar='WINDOW_NUMBER')
    preflight_mode = parser.add_mutually_exclusive_group()
    preflight_mode.add_argument('--canary-preflight', action='store_true')
    preflight_mode.add_argument('--dispatched-canary-preflight', action='store_true')
    args = parser.parse_args()
    registry, rules, policy = inputs()
    dispositions = load(ROOT / '.github/labels/legacy-dispositions.json')
    api = GitHub()
    if args.mode == 'dry-run':
        api = ReadOnly(api)
    if args.local_read_only is not None:
        if args.mode != 'dry-run' or args.local_read_only < 1 or args.canary_preflight or args.dispatched_canary_preflight:
            raise ValueError('local execution only supports a positive Dry Run window')
        run(api, args.mode, args.local_read_only, policy, registry, rules, dispositions, guard=None)
        return

    run_number = int(os.environ['GITHUB_RUN_NUMBER'])
    sha, event = os.environ['GITHUB_SHA'], os.environ['GITHUB_EVENT_NAME']
    if (os.environ.get('GITHUB_REPOSITORY') != REPO or os.environ.get('GITHUB_REPOSITORY_ID') != str(REPO_ID)
            or os.environ.get('GITHUB_REF') != 'refs/heads/main'
            or not re.fullmatch(r'[0-9a-f]{40}', sha) or run_number < 1
            or not os.environ.get('GH_TOKEN') or event not in ('schedule', 'workflow_dispatch')):
        raise ValueError('invalid trusted Actions context')
    context = {'runId': int(os.environ['GITHUB_RUN_ID']), 'mainSha': sha, 'policySha256': digest(policy)}
    preflight = args.canary_preflight or args.dispatched_canary_preflight
    if preflight and (args.mode != 'dry-run' or event != 'workflow_dispatch'):
        raise ValueError('canary preflight must be read-only and manually dispatched')

    def guard():
        if (api.read(f'repos/{REPO}/branches/main')['commit']['sha'] != sha
                or public_read('')['state'] != 'active'):
            raise ValueError('default branch advanced or workflow emergency stop is active')

    if args.mode != 'dry-run':
        if (os.environ.get('ORDINARY_PR_LABEL_WRITES_ENABLED') != args.mode
                or os.environ.get('GITHUB_RUN_ATTEMPT') != '1'
                or event != ('workflow_dispatch' if args.mode == 'canary' else 'schedule')):
            raise ValueError('write switch, event or run attempt is outside policy')
        guard()
        check_prior_runs(lambda page: public_read(f'/runs?branch=main&per_page=100&page={page}'),
                         run_number, policy['resumeAfterRun'])
    result = run(api, args.mode, run_number, policy, registry, rules, dispositions, guard=guard,
                 context=context, preflight=preflight, dispatched_canary=args.dispatched_canary_preflight,
                 canary_prestate=os.environ.get('ORDINARY_CANARY_PREFLIGHT'),
                 canary_config_sha=os.environ.get('ORDINARY_CANARY_CONFIG_SHA'))
    if args.dispatched_canary_preflight:
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as outputs:
            outputs.write(f'prestate={result["prestate"]}\nconfig-sha256={result["config-sha256"]}\n')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, OSError, KeyError, TypeError) as error:
        emit({'status': 'stopped', 'reason': str(error)})
        sys.exit(1)
