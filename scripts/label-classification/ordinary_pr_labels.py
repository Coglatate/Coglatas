"""Plan and apply reviewed additive labels on open Coglatas PRs."""
import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone
from urllib.request import Request, urlopen

from apply_pr_classification import (
    GitHub, REPO, REPO_ID, _pages, _rate_and_repository, definition_allowed, digest, snapshot,
)
from tier1_qualification import ROOT, inputs, load, records

from technical_reconciliation import additive_candidates

sys.path.insert(0, str(ROOT / 'scripts/review-lifecycle'))
from pr_label_exclusions import TECHNICAL_LABEL_HELD as EXCLUDED

WORKFLOW = 'ordinary-pr-labels.yml'
WINDOW = 8
MAX_POSTS = 2
MAX_ADDITIONS = 4
BOT_ID = 41898282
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


def public_read(endpoint):
    request = Request(f'https://api.github.com/repos/{REPO}/actions/workflows/{WORKFLOW}{endpoint}',
                      headers={'Accept': 'application/vnd.github+json', 'Cache-Control': 'no-cache',
                               'User-Agent': 'Coglatas-labels'})
    with urlopen(request, timeout=12) as response:
        return json.load(response)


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


def event_snapshot(api, number):
    rows = _pages(api, f'repos/{REPO}/issues/{number}/events', max_pages=8)
    events = {}
    for row in rows:
        event_id = row['id']
        if type(event_id) is not int or event_id <= 0 or event_id in events:
            raise ValueError('invalid or duplicate native event identity')
        events[event_id] = row
    return events


def verified_events(events, prior_ids, additions, started):
    found = {}
    for identifier, event in events.items():
        if identifier in prior_ids or event.get('event') != 'labeled':
            continue
        name = (event.get('label') or {}).get('name')
        if name not in additions:
            continue
        actor = event.get('actor') or {}
        at = datetime.strptime(event['created_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
        if (name in found or actor.get('id') != BOT_ID or actor.get('login') != 'github-actions[bot]'
                or at < started):
            raise ValueError('native label event has ambiguous actor, identity or timestamp')
        found[name] = identifier
    if set(found) != set(additions):
        raise ValueError('native label event missing for a requested addition')
    return found


def write_batch(api, number, before, additions, allowed, registry, rules, dispositions, guard, *,
                context, output=emit, clock=utcnow):
    if (not isinstance(allowed, frozenset) or not 1 <= len(additions) <= MAX_ADDITIONS
            or additions != sorted(set(additions)) or not set(additions) <= allowed):
        raise ValueError('mutation outside the exact allowlist or batch cap')
    for name in additions:
        definition_allowed(api, registry, name, batch=True)
    events = event_snapshot(api, number)
    guard()
    started = clock().replace(microsecond=0)
    current, names = predicted(api, allowed, number, registry, rules, dispositions)
    if before != current or not set(additions) <= set(names):
        return 'skipped-evidence-drift'
    audit = {'number': number, 'nodeId': current['id'], 'head': current['head'], 'base': current['base'],
             'beforeLabels': current['labels'], 'additions': additions, 'evidenceSha256': digest(current), **context}
    output({'status': 'write-intent', **audit})
    guard()
    if not 0 <= (clock() - started).total_seconds() <= 60:
        return 'skipped-evidence-expired'
    try:
        api.add_many(number, additions)
        after = snapshot(api, number, required_base_ref='main')
        if (any(after[key] != before[key] for key in STABLE_FIELDS)
                or set(after['labels']) != set(before['labels']) | set(additions)):
            output({'status': 'postcondition-drift', 'afterLabels': after['labels'], **audit})
            return 'postcondition-drift'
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

def run(api, mode, number, policy, registry, rules, dispositions, *, guard, output=emit, context=None):
    qualification = records(registry, rules, policy, dispositions)
    potential = frozenset(row['name'] for row in qualification if row['admissionFingerprint'] is not None)
    allowed = frozenset(row['name'] for row in qualification if row['productionEligible'])
    context = context or {}
    if mode not in ('dry-run', 'canary', 'normal'):
        raise ValueError('unsupported mode')
    if mode != 'dry-run' and not allowed:
        raise ValueError('no reviewed Tier 1 admissions')
    canary_evidence = policy.get('canaryEvidence')
    if mode == 'normal' and (not isinstance(canary_evidence, str)
                             or not re.fullmatch(r'https://github.com/Coglatate/Coglatas/actions/runs/[1-9][0-9]*',
                                                 canary_evidence)):
        raise ValueError('normal mode requires reviewed native canary evidence')
    _rate_and_repository(api)
    limit = MAX_POSTS
    if mode == 'canary':
        canary = policy['canary']
        if (not isinstance(canary, dict) or set(canary) != {'number', 'head', 'label', 'runNumber'}
                or type(canary['number']) is not int or not 1 <= canary['number'] <= 999999999
                or not isinstance(canary['head'], str) or not re.fullmatch(r'[0-9a-f]{40}', canary['head'])
                or type(canary['runNumber']) is not int or canary['runNumber'] != number
                or canary['label'] not in allowed):
            raise ValueError('canary requires one reviewed PR, exact head, admitted label and run number')
        numbers, limit = [canary['number']], 1
    else:
        numbers = open_window(api, number)
    attempts = 0
    uncertain = False
    for pr in numbers:
        before, names = predicted(api, potential if mode == 'dry-run' else allowed, pr, registry, rules, dispositions)
        if mode == 'dry-run':
            approved = sorted(set(names) & allowed)[:MAX_ADDITIONS]
            for name in approved:
                definition_allowed(api, registry, name, batch=True)
            output({'status': 'dry-run', 'number': pr, 'head': before['head'], 'evidenceSha256': digest(before),
                    'candidates': names, 'plannedAdditions': approved, **context})
            continue
        if mode == 'canary':
            if before['head'] != canary['head'] or canary['label'] not in names:
                raise ValueError('canary head or candidate eligibility changed')
            names = [canary['label']]
        if not names:
            continue
        attempts += 1
        result = write_batch(api, pr, before, names[:MAX_ADDITIONS], allowed, registry, rules, dispositions,
                             guard, context=context, output=output)
        if result.startswith('skipped'):
            output({'status': result, 'number': pr, **context})
        uncertain = result in ('postcondition-drift', 'write-outcome-uncertain')
        if attempts == limit or uncertain:
            break
    output({'status': 'summary', 'mode': mode, 'sampleSize': len(numbers), 'attempts': attempts,
            'qualifiedLabelCount': len(allowed), 'ownedPathCandidateCount': len(potential), **context})
    if uncertain:
        raise ValueError('unverified write stopped the run; audit native state and label events before resuming')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['dry-run', 'canary', 'normal'])
    parser.add_argument('--local-read-only', type=int, metavar='WINDOW_NUMBER')
    args = parser.parse_args()
    registry, rules, policy = inputs()
    dispositions = load(ROOT / '.github/labels/legacy-dispositions.json')
    api = GitHub()
    if args.mode == 'dry-run':
        api = ReadOnly(api)
    if args.local_read_only is not None:
        if args.mode != 'dry-run' or args.local_read_only < 1:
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
    run(api, args.mode, run_number, policy, registry, rules, dispositions, guard=guard, context=context)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, OSError, KeyError, TypeError) as error:
        emit({'status': 'stopped', 'reason': str(error)})
        sys.exit(1)
