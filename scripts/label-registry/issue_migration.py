#!/usr/bin/env python3
"""Plan and apply explicitly selected, additive issue-triage label changes."""
import argparse
import json
import os
import re
import subprocess
import sys
import uuid
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path

from preflight_item import compare, prestate
from provision_minimum import MINIMUM, REPOSITORY, REPOSITORY_ID, fingerprint, gh, inventory, verify_repository
from plan_sync import plan_sync
from validate import LABEL_DIR, read_json, validate

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'review-lifecycle'))
from apply_initial_issue import read_item

MAX_ITEMS = 10
MAX_REPO_LABEL_PAGES = 10
MAX_ISSUE_LABEL_PAGES = 5
MIN_CORE_REMAINING = 120
TRUSTED_REVISION_PAUSE = 'trusted-revision-unavailable-or-changed'


def policy(registry):
    if registry.get('status') != 'active':
        raise ValueError('registry is not active')
    entries = {entry['name']: entry for entry in registry['labels'] if entry['name'] in MINIMUM}
    if set(entries) != MINIMUM:
        raise ValueError('initial triage definitions are incomplete')
    for entry in entries.values():
        scope = registry['namespacePolicies'][entry['namespace']]
        if (entry.get('lifecycle') != 'active' or entry.get('automationOwner') != 'initial-issue-triage'
                or scope.get('protected') is not False or 'issue' not in scope.get('appliesTo', [])):
            raise ValueError('initial triage ownership or applicability is not approved')
    return entries


def validate_selection(pre, additions):
    if not isinstance(pre, dict) or not isinstance(additions, list) or not additions:
        raise ValueError('missing issue pre-state or additions')
    if any(not isinstance(label, str) for label in additions) or len(set(additions)) != len(additions):
        raise ValueError('invalid or duplicate additions')
    if not set(additions) <= MINIMUM:
        raise ValueError('addition is outside the triage allowlist')
    try:
        reconstructed = prestate({'number': pre['number'], 'state': pre['state'], 'node_id': pre['nodeId'],
                                  'updated_at': pre['updatedAt'], 'labels': [{'name': name} for name in pre['labels']]})
    except (KeyError, TypeError) as error:
        raise ValueError('invalid issue pre-state') from error
    if pre != reconstructed or not pre['evidenceComplete'] or pre['kind'] != 'issue' or pre['state'] != 'open':
        raise ValueError('issue identity, lifecycle, or timestamp evidence is incomplete')
    existing = {name.casefold() for name in pre['labels']}
    if any(name.casefold() in existing for name in additions):
        raise ValueError('proposed addition already exists')
    if 'review: required' in additions and any(re.match(r'^review\s*:', name.strip()) for name in existing):
        raise ValueError('existing review state conflicts with proposed initial review')
    if 'review-type: triage' in additions and any(re.match(r'^review\s*-\s*type\s*:', name.strip()) for name in existing):
        raise ValueError('existing review category conflicts with proposed triage category')
    if 'status: needs-triage' in additions and any(re.match(r'^status\s*:', name.strip()) for name in existing):
        raise ValueError('existing status conflicts with proposed triage status')


def proposal_items(proposal, registry, dispositions):
    policy(registry)
    if not isinstance(proposal, dict):
        raise ValueError('invalid proposal')
    digest = proposal.get('proposalSha256')
    body = {key: value for key, value in proposal.items() if key != 'proposalSha256'}
    if (proposal.get('mode') != 'proposal-only' or proposal.get('executable') is not False
            or not isinstance(digest, str) or fingerprint(body) != digest):
        raise ValueError('proposal fingerprint or mode is invalid')
    if (proposal['capture']['repository'] != REPOSITORY or proposal['capture']['repositoryId'] != REPOSITORY_ID
            or proposal['inputDigests']['registrySha256'] != fingerprint(registry)
            or proposal['inputDigests']['dispositionsSha256'] != fingerprint(dispositions)):
        raise ValueError('proposal repository, registry, or dispositions do not match')
    rows = proposal['itemProposal']['items']
    if (not isinstance(rows, list) or proposal['itemProposal']['itemsProcessed'] != len(rows)
            or proposal['capture']['issuesAndPullRequests'] != len(rows)):
        raise ValueError('proposal item coverage does not match its capture')
    indexed = {}
    for row in rows:
        if not isinstance(row, dict) or type(row.get('number')) is not int or row['number'] in indexed:
            raise ValueError('invalid or duplicate proposal item')
        indexed[row['number']] = row
    return indexed


def build_plan(proposal, selections, registry, dispositions):
    if not isinstance(selections, list) or not selections:
        raise ValueError('invalid proposal or empty selection')
    indexed = proposal_items(proposal, registry, dispositions)
    digest = proposal['proposalSha256']
    result = []
    for choice in selections:
        if (not isinstance(choice, dict) or set(choice) != {'number', 'add'}
                or type(choice['number']) is not int or choice['number'] not in indexed):
            raise ValueError('selection does not identify an observed item')
        row = indexed[choice['number']]
        if row.get('kind') != 'issue' or row.get('state') != 'open':
            raise ValueError('selected proposal item is not an open issue')
        pre = row['preState']
        validate_selection(pre, choice['add'])
        if pre['number'] != choice['number']:
            raise ValueError('proposal item identity mismatch')
        flags, conflicts = row.get('investigationReasons'), row.get('cardinalityConflicts')
        if (not isinstance(flags, list) or any(not isinstance(flag, str) or not flag for flag in flags)
                or not isinstance(conflicts, list) or any(not isinstance(value, dict) for value in conflicts)):
            raise ValueError('proposal investigation evidence is incomplete')
        result.append({'number': choice['number'], 'preState': pre, 'add': sorted(choice['add']),
                       'investigationReasons': flags, 'cardinalityConflicts': conflicts})
    if len({item['number'] for item in result}) != len(result):
        raise ValueError('duplicate selected issue')
    result.sort(key=lambda item: item['number'])
    plan = {'mode': 'human-selected-issue-additions', 'repository': REPOSITORY, 'repositoryId': REPOSITORY_ID,
            'registrySha256': fingerprint(registry), 'dispositionsSha256': fingerprint(dispositions),
            'sourceProposalSha256': digest, 'items': result,
            'limitations': ['Selections require individual human review and exact-plan approval.',
                            'The source capture is non-atomic; review history and approval are not inferred.',
                            'No removal, rollback, or automatic eligibility determination is included.']}
    plan['planSha256'] = fingerprint(plan)
    return plan


def verify_plan(plan, registry, dispositions, approved_hash):
    policy(registry)
    keys = {'mode', 'repository', 'repositoryId', 'registrySha256', 'dispositionsSha256',
            'sourceProposalSha256', 'items', 'limitations', 'planSha256'}
    if (not isinstance(plan, dict) or set(plan) != keys or not isinstance(plan.get('items'), list)
            or not plan['items'] or len(plan['items']) > 5000 or not isinstance(plan.get('limitations'), list)
            or any(not isinstance(value, str) or not value for value in plan['limitations'])
            or not isinstance(plan.get('sourceProposalSha256'), str)
            or not re.fullmatch(r'[0-9a-f]{64}', plan['sourceProposalSha256'])):
        raise ValueError('invalid plan')
    body = {key: value for key, value in plan.items() if key != 'planSha256'}
    if (plan.get('mode') != 'human-selected-issue-additions' or plan.get('repository') != REPOSITORY
            or plan.get('repositoryId') != REPOSITORY_ID or plan.get('registrySha256') != fingerprint(registry)
            or plan.get('dispositionsSha256') != fingerprint(dispositions)
            or approved_hash != plan.get('planSha256') or fingerprint(body) != approved_hash):
        raise ValueError('plan fingerprint, repository, or registry does not match approval')
    last = 0
    for item in plan['items']:
        if (not isinstance(item, dict) or set(item) != {'number', 'preState', 'add', 'investigationReasons', 'cardinalityConflicts'}
                or not isinstance(item['investigationReasons'], list)
                or any(not isinstance(flag, str) or not flag for flag in item['investigationReasons'])
                or not isinstance(item['cardinalityConflicts'], list)
                or any(not isinstance(value, dict) for value in item['cardinalityConflicts'])):
            raise ValueError('invalid plan item')
        validate_selection(item['preState'], item['add'])
        if type(item['number']) is not int or item['number'] <= last or item['preState']['number'] != item['number']:
            raise ValueError('plan item order or identity is invalid')
        last = item['number']


class GitHub:
    def read(self, args):
        return gh(['gh', 'api', *args])

    def repository(self):
        verify_repository(gh)

    def revision(self):
        from review_webhook_worker import verify_revision

        return verify_revision()

    def labels(self):
        def bounded(args):
            match = re.search(r'[?&]page=([0-9]+)(?:&|$)', args[-1])
            if not match or int(match.group(1)) > MAX_REPO_LABEL_PAGES:
                raise ValueError('repository label page budget exhausted')
            return gh(args)
        return inventory(bounded)

    def issue(self, number):
        def bounded(args):
            if '/labels?' in args[0]:
                match = re.search(r'[?&]page=([0-9]+)(?:&|$)', args[0])
                if not match or int(match.group(1)) > MAX_ISSUE_LABEL_PAGES:
                    raise ValueError('issue label page budget exhausted')
            return self.read(args)
        return read_item(bounded, number)

    def rate_remaining(self):
        response = self.read(['rate_limit'])
        try:
            remaining = response['resources']['core']['remaining']
        except (KeyError, TypeError) as error:
            raise ValueError('rate budget evidence unavailable') from error
        if type(remaining) is not int or remaining < 0:
            raise ValueError('invalid rate budget evidence')
        return remaining

    def add(self, number, additions):
        result = subprocess.run(['gh', 'api', '--method', 'POST', f'repos/{REPOSITORY}/issues/{number}/labels',
                                 '--input', '-'], input=json.dumps({'labels': additions}), text=True,
                                encoding='utf-8', capture_output=True, timeout=60, check=False)
        if result.returncode:
            raise RuntimeError('write failed or outcome is uncertain')


def write_intent(item):
    return {'event': 'write-started', 'number': item['number'], 'nodeId': item['preState']['nodeId'],
            'beforeLabels': list(item['preState']['labels']), 'intendedAdditions': list(item['add'])}


def execute(plan, registry, dispositions, api, approved_hash, after, max_items, emit, stop_requested=lambda: False,
            *, verifier=verify_plan, allowed_labels=MINIMUM, kind='issue', state='open', item_matches=None, post_matches=None):
    plan, registry, dispositions = deepcopy(plan), deepcopy(registry), deepcopy(dispositions)
    verifier(plan, registry, dispositions, approved_hash)
    if kind not in ('issue', 'pull-request') or state not in ('open', 'closed'):
        raise ValueError('invalid expected item kind or state')
    if item_matches is None:
        item_matches = lambda item, current: compare(item['preState'], current)['evidenceMatches']
    if type(after) is not int or after < 0 or type(max_items) is not int or not 1 <= max_items <= MAX_ITEMS:
        raise ValueError('invalid continuation cursor or batch budget')
    numbers = [item['number'] for item in plan['items']]
    if after and after not in numbers:
        raise ValueError('continuation cursor is not in the approved plan')
    if api.rate_remaining() < MIN_CORE_REMAINING:
        raise ValueError('core API rate budget is too low')
    api.repository()
    initial_revision = api.revision()
    if not isinstance(initial_revision, str) or not re.fullmatch(r'[0-9a-f]{40}', initial_revision):
        raise ValueError('trusted main revision unavailable')
    selected_registry = {**registry, 'labels': [entry for entry in registry['labels'] if entry['name'] in allowed_labels]}
    label_plan = plan_sync(selected_registry, dispositions, api.labels())
    if label_plan['create'] or label_plan['update'] or label_plan['conflicts']:
        raise ValueError('canonical labels are missing or have metadata conflicts')
    pending = [item for item in plan['items'] if item['number'] > after]
    batch = pending[:max_items]
    emit({'event': 'batch-start', 'planSha256': approved_hash, 'registrySha256': plan['registrySha256'],
          'after': after, 'items': len(batch)})
    completed = after
    applied = skipped = 0
    for item in batch:
        number = item['number']
        try:
            if stop_requested():
                result = {'status': 'partial', 'resumeAfter': completed, 'applied': applied, 'skipped': skipped,
                          'planSha256': approved_hash, 'stopReason': 'operator-stop'}
                emit({'event': 'batch-end', **result})
                return result
            if api.rate_remaining() < MIN_CORE_REMAINING:
                result = {'status': 'partial', 'resumeAfter': completed, 'applied': applied, 'skipped': skipped,
                          'planSha256': approved_hash, 'stopReason': 'rate-budget-low'}
                emit({'event': 'batch-end', **result})
                return result
            first = api.issue(number)
            if not item_matches(item, first):
                emit({'event': 'skipped-drift', 'number': number})
                skipped += 1
                completed = number
                continue
            second = api.issue(number)
            if not item_matches(item, second):
                emit({'event': 'skipped-drift', 'number': number})
                skipped += 1
                completed = number
                continue
            api.repository()
            current_labels = plan_sync(selected_registry, dispositions, api.labels())
            if current_labels['create'] or current_labels['update'] or current_labels['conflicts']:
                emit({'event': 'label-metadata-drift', 'number': number})
                return {'status': 'interrupted', 'resumeAfter': completed}
            if not item_matches(item, api.issue(number)):
                emit({'event': 'skipped-drift', 'number': number})
                skipped += 1
                completed = number
                continue
            if stop_requested():
                result = {'status': 'partial', 'resumeAfter': completed, 'applied': applied, 'skipped': skipped,
                          'planSha256': approved_hash, 'stopReason': 'operator-stop'}
                emit({'event': 'batch-end', **result})
                return result
        except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError):
            emit({'event': 'read-failed', 'number': number})
            return {'status': 'interrupted', 'resumeAfter': completed}
        emit(write_intent(item))
        try:
            api.repository()
            current_labels = plan_sync(selected_registry, dispositions, api.labels())
            if (current_labels['create'] or current_labels['update'] or current_labels['conflicts']
                    or not item_matches(item, api.issue(number)) or stop_requested()):
                emit({'event': 'write-not-attempted', 'number': number})
                return {'status': 'interrupted', 'resumeAfter': completed}
        except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError):
            emit({'event': 'write-not-attempted', 'number': number})
            return {'status': 'interrupted', 'resumeAfter': completed}
        try:
            revision_is_current = api.revision() == initial_revision
        except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError):
            revision_is_current = False
        if not revision_is_current:
            emit({'event': 'write-not-attempted', 'number': number})
            result = {'status': 'partial', 'resumeAfter': completed, 'applied': applied, 'skipped': skipped,
                      'planSha256': approved_hash, 'stopReason': TRUSTED_REVISION_PAUSE}
            emit({'event': 'batch-end', **result})
            return result
        try:
            api.add(number, list(item['add']))
            current = api.issue(number)
            observed = prestate(current)
        except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError):
            emit({'event': 'write-outcome-uncertain', 'number': number})
            return {'status': 'interrupted', 'resumeAfter': completed}
        expected = set(item['preState']['labels']) | set(item['add'])
        if (not observed['evidenceComplete'] or observed['nodeId'] != item['preState']['nodeId']
                or observed['kind'] != kind or observed['state'] != state or set(observed['labels']) != expected
                or (post_matches is not None and not post_matches(item, current))):
            emit({'event': 'postcondition-drift', 'number': number, 'afterLabels': observed['labels']})
            return {'status': 'interrupted', 'resumeAfter': completed}
        emit({'event': 'write-accepted-and-observed', 'number': number, 'afterLabels': observed['labels'],
              'limitation': 'Another actor may have added the same label concurrently.'})
        applied += 1
        completed = number
    status = 'partial' if len(pending) > len(batch) else ('complete-with-skips' if skipped else 'complete')
    result = {'status': status, 'resumeAfter': completed, 'applied': applied, 'skipped': skipped,
              'planSha256': approved_hash}
    emit({'event': 'batch-end', **result})
    return result


def resume_cursor(records, plan, approved_hash):
    if not isinstance(records, list) or len(records) < 2 or any(not isinstance(row, dict) for row in records):
        raise ValueError('invalid prior receipt')
    start, end = records[0], records[-1]
    execution_id = start.get('executionId')
    try:
        if not isinstance(execution_id, str) or str(uuid.UUID(execution_id)) != execution_id:
            raise ValueError('invalid receipt execution identity')
    except (ValueError, AttributeError) as error:
        raise ValueError('invalid receipt execution identity') from error
    if any(row.get('executionId') != execution_id for row in records):
        raise ValueError('receipt combines multiple executions')
    if (start.get('event') != 'batch-start' or start.get('planSha256') != approved_hash
            or start.get('registrySha256') != plan['registrySha256']
            or end.get('event') != 'batch-end' or end.get('planSha256') != approved_hash
            or end.get('status') != 'partial' or type(start.get('after')) is not int
            or type(start.get('items')) is not int or not 1 <= start['items'] <= MAX_ITEMS):
        raise ValueError('receipt is not a completed partial batch for this plan')
    numbers = [item['number'] for item in plan['items']]
    if start['after'] and start['after'] not in numbers:
        raise ValueError('prior receipt cursor is not in the plan')
    if any(type(end.get(field)) is not int for field in ('applied', 'skipped', 'resumeAfter')):
        raise ValueError('prior receipt has invalid outcome counts')
    processed = end['applied'] + end['skipped']
    revision_pause = end.get('stopReason') == TRUSTED_REVISION_PAUSE
    if (end['applied'] < 0 or end['skipped'] < 0 or processed > start['items']
            or (revision_pause and processed == start['items'])
            or (processed < start['items'] and end.get('stopReason') not in
                ('rate-budget-low', 'operator-stop', TRUSTED_REVISION_PAUSE))):
        raise ValueError('prior receipt has incomplete batch evidence')
    pending = [number for number in numbers if number > start['after']]
    expected = pending[:processed]
    cursor = expected[-1] if expected else start['after']
    if (len(pending) < start['items'] or end.get('resumeAfter') != cursor
            or not any(number > cursor for number in numbers)):
        raise ValueError('prior receipt does not cover a contiguous batch')
    events = records[1:-1]
    index = applied = skipped = 0
    plan_items = {item['number']: item for item in plan['items']}
    for number in expected:
        if index >= len(events) or events[index].get('number') != number:
            raise ValueError('prior receipt lacks a planned item outcome')
        if events[index].get('event') == 'skipped-drift':
            skipped += 1
            index += 1
        elif events[index].get('event') == 'write-started':
            item = plan_items[number]
            if any(events[index].get(key) != value for key, value in write_intent(item).items()):
                raise ValueError('prior write evidence does not match the approved item')
            index += 1
            if index >= len(events) or events[index].get('event') != 'write-accepted-and-observed' or events[index].get('number') != number:
                raise ValueError('prior write was not fully observed')
            if events[index].get('afterLabels') != sorted(set(item['preState']['labels']) | set(item['add'])):
                raise ValueError('prior observed labels do not match the approved item')
            applied += 1
            index += 1
        else:
            raise ValueError('prior receipt contains an uncertain item')
    if revision_pause:
        number = pending[processed]
        envelope = {'recordedAtUtc', 'executionId', 'runId'}
        checkpoint = {'event', 'status', 'resumeAfter', 'applied', 'skipped', 'planSha256', 'stopReason'}
        tail = [{key: value for key, value in record.items() if key not in envelope} for record in events[index:]]
        if (set(end) - envelope != checkpoint or any(type(record.get('number')) is not int for record in tail)
                or tail != [write_intent(plan_items[number]), {'event': 'write-not-attempted', 'number': number}]):
            raise ValueError('prior receipt lacks the exact revision-pause nonattempt evidence')
        index += 2
    if index != len(events) or end.get('applied') != applied or end.get('skipped') != skipped:
        raise ValueError('prior receipt outcome counts do not match')
    return end['resumeAfter']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--build-plan', action='store_true')
    parser.add_argument('--proposal-file', type=Path)
    parser.add_argument('--selection-file', type=Path)
    mode.add_argument('--apply', action='store_true')
    parser.add_argument('--plan-file', type=Path)
    parser.add_argument('--approve-plan')
    parser.add_argument('--receipt-file', type=Path)
    parser.add_argument('--resume-from', type=Path, help='completed partial-batch receipt to resume')
    parser.add_argument('--stop-file', type=Path, help='pause before a write if this path exists')
    parser.add_argument('--max-items', type=int, default=1)
    args = parser.parse_args()
    try:
        registry = read_json(LABEL_DIR / 'registry.json')
        dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        errors = validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'),
                          read_json(LABEL_DIR / 'legacy-dispositions.schema.json'))
        if errors:
            raise ValueError('registry validation failed')
        if (args.build_plan and args.proposal_file and args.selection_file and not args.plan_file
                and not args.approve_plan and not args.receipt_file and not args.resume_from and not args.stop_file):
            result = build_plan(read_json(args.proposal_file), read_json(args.selection_file), registry, dispositions)
        elif (args.apply and args.plan_file and args.approve_plan and args.receipt_file
              and not args.proposal_file and not args.selection_file):
            plan = read_json(args.plan_file)
            verify_plan(plan, registry, dispositions, args.approve_plan)
            after = 0
            if args.resume_from:
                records = [json.loads(line) for line in args.resume_from.read_text(encoding='utf-8').splitlines() if line.strip()]
                after = resume_cursor(records, plan, args.approve_plan)
            execution_id = str(uuid.uuid4())
            descriptor = os.open(args.receipt_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
                def emit(entry):
                    record = {'recordedAtUtc': datetime.now(timezone.utc).isoformat(),
                              'executionId': execution_id, 'runId': os.environ.get('GITHUB_RUN_ID'), **entry}
                    stream.write(json.dumps(record, sort_keys=True) + '\n')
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
                result = execute(plan, registry, dispositions, GitHub(), args.approve_plan, after, args.max_items, emit,
                                 stop_requested)
        else:
            raise ValueError('specify either build-plan inputs or apply inputs')
        print(json.dumps(result, indent=2, sort_keys=True))
        return 1 if args.apply and result['status'] != 'complete' else 0
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'issue migration stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
