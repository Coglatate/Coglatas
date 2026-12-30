#!/usr/bin/env python3
"""Provision a bounded label group, without updating or deleting labels.

Apply requires an explicitly activated registry and selected labels. Run it only
from a reviewed trusted revision. This tool does not assign labels to items.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from datetime import datetime, timezone

if __name__ == '__main__':
    # Keep a clean trusted checkout clean during command-line execution.
    sys.dont_write_bytecode = True

from plan_sync import plan_sync
from validate import LABEL_DIR, read_json, validate

REPOSITORY = 'Coglatate/Coglatas'
REPOSITORY_ID = 1261244608
MINIMUM = frozenset({'review: required', 'review-type: triage', 'status: needs-triage'})
REVIEW_ATTENTION = frozenset({'review-attention: outstanding-request',
                              'review-attention: unresolved-conversations'})
WORK_TYPES = frozenset({'type: enhancement', 'type: dependency'})
MANUAL_CONTROLS = frozenset({'control: do-not-merge', 'control: manual-review',
                             'control: security-review'})
GROUPS = {'minimum': MINIMUM, 'review-attention': REVIEW_ATTENTION, 'work-types': WORK_TYPES,
          'manual-controls': MANUAL_CONTROLS}
MAX_SELECTED = 50
MAX_SELECTION_BYTES = 16 * 1024


def selected_names(value):
    """Validate explicit canonical names without silently normalizing a selection."""
    if (not isinstance(value, list) or not 1 <= len(value) <= MAX_SELECTED
            or any(not isinstance(name, str) or not name for name in value)
            or len({name.casefold() for name in value}) != len(value)):
        raise ValueError('selection must contain one to 50 unique label names')
    return frozenset(value)


def read_selection(path):
    with path.open('rb') as stream:
        contents = stream.read(MAX_SELECTION_BYTES + 1)
    if len(contents) > MAX_SELECTION_BYTES:
        raise ValueError('selection file exceeds the byte budget')
    try:
        return selected_names(json.loads(contents.decode('utf-8')))
    except UnicodeDecodeError as error:
        raise ValueError('selection file must be UTF-8') from error


def select(registry, names=MINIMUM, explicit=False):
    if type(explicit) is not bool or not isinstance(names, frozenset):
        raise ValueError('invalid provisioning group')
    if explicit:
        selected_names(list(names))
    elif names not in GROUPS.values():
        raise ValueError('unknown provisioning group')
    labels = [item for item in registry['labels'] if item['name'] in names]
    if {item['name'] for item in labels} != names or len(labels) != len(names):
        raise ValueError('selected labels missing or duplicated in registry')
    if explicit and any(not re.fullmatch(r'[a-z]+(?:-[a-z]+)*: [a-z0-9]+(?:-[a-z0-9]+)*', item['name'])
                        or not item['name'].startswith(item['namespace'] + ': ') for item in labels):
        raise ValueError('selection contains a noncanonical label')
    if not explicit and names == MANUAL_CONTROLS:
        control = registry['namespacePolicies'].get('control', {})
        if (control.get('protected') is not True or control.get('manualAssignable') is not True
                or control.get('autoAssignable') is not False
                or any(item['namespace'] != 'control' or 'automationOwner' in item
                       or 'automationOwners' in item for item in labels)):
            raise ValueError('manual controls require exact protected, manual-only definitions')
    elif any(registry['namespacePolicies'].get(item['namespace'], {}).get('protected') is not False for item in labels):
        raise ValueError('selected namespace is protected or unknown')
    return {**registry, 'labels': labels}


def inventory(run):
    items = []
    for page_number in range(1, 101):
        page = run(['gh', 'api', f'repos/{REPOSITORY}/labels?per_page=100&page={page_number}'])
        if not isinstance(page, list):
            raise ValueError('invalid paginated inventory')
        items.extend(page)
        if len(page) < 100:
            return items
    raise ValueError('inventory exceeds page budget')


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                     ensure_ascii=False, allow_nan=False).encode('utf-8')).hexdigest()


def verify_repository(run):
    repo = run(['gh', 'api', f'repos/{REPOSITORY}'])
    if not isinstance(repo, dict) or repo.get('id') != REPOSITORY_ID or repo.get('full_name') != REPOSITORY:
        raise ValueError('repository identity could not be verified')


def trusted_revision():
    from issue_migration import GitHub

    return GitHub().revision()


def prepare(registry, dispositions, run, names=MINIMUM, explicit=False):
    selected = select(registry, names, explicit)
    verify_repository(run)
    result = plan_sync(selected, dispositions, inventory(run))
    if result['conflicts'] or result['update']:
        raise ValueError('selected label name or metadata conflict; no writes attempted')
    plan = {'repository': REPOSITORY, 'repository_id': REPOSITORY_ID, 'registry_sha256': fingerprint(registry),
            'create': result['create'], 'unchanged': result['unchanged'],
            'mode': 'reviewable-plan', 'executable': False}
    if explicit or names != MINIMUM:
        plan['selected_labels'] = sorted(names)
    if explicit:
        plan['selection_mode'] = 'explicit-canonical-labels'
    elif names == MANUAL_CONTROLS:
        plan['selection_mode'] = 'manual-controls'
        plan['main_sha'] = trusted_revision()
    plan['plan_sha256'] = fingerprint(plan)
    return plan


def execute(registry, dispositions, run, approved_plan, approved_hash, max_create, emit, names=MINIMUM, explicit=False):
    selected = select(registry, names, explicit)
    if registry.get('status') != 'active' or any(x.get('lifecycle') != 'active' for x in selected['labels']):
        raise ValueError('apply requires an active registry and active selected labels')
    if type(max_create) is not int or not 1 <= max_create <= min(len(names), MAX_SELECTED):
        raise ValueError('invalid creation budget')
    if not callable(emit):
        raise ValueError('a receipt sink is required')
    plan = prepare(registry, dispositions, run, names, explicit)
    if plan != approved_plan or approved_hash != plan['plan_sha256']:
        raise ValueError('approved plan does not match fresh label inventory and registry')
    emit({'event': 'start', 'plan_sha256': approved_hash, 'registry_sha256': plan['registry_sha256'],
          'repository_id': REPOSITORY_ID})
    receipts = []
    for label in plan['create'][:max_create]:
        receipt = {'name': label['name'], 'result': 'planned'}
        write_started = False
        try:
            # GitHub has no compare-and-swap; a concurrent create can race.
            verify_repository(run)
            fresh = plan_sync(selected, dispositions, inventory(run))
            if fresh['conflicts'] or fresh['update']:
                raise ValueError('inventory drift or metadata conflict during apply')
            if label['name'] in fresh['unchanged']:
                receipt['result'] = 'already-present'
            else:
                if 'main_sha' in plan and trusted_revision() != plan['main_sha']:
                    raise ValueError('trusted main changed before control creation')
                emit({'event': 'write-started', 'name': label['name'], 'plan_sha256': approved_hash})
                write_started = True
                run(['gh', 'api', '--method', 'POST', f'repos/{REPOSITORY}/labels',
                     '-f', f"name={label['name']}", '-f', f"color={label['color']}",
                     '-f', f"description={label['description']}"])
                verified = plan_sync(selected, dispositions, inventory(run))
                if label['name'] not in verified['unchanged']:
                    raise ValueError('postcondition failed')
                receipt['result'] = 'created-and-verified'
                receipt['before'] = 'missing'
                receipt['after'] = 'matching'
        except (ValueError, KeyError, OSError, RuntimeError, json.JSONDecodeError, subprocess.SubprocessError):
            receipt['result'] = 'write-outcome-uncertain' if write_started else 'failed-before-write'
            receipts.append(receipt)
            emit({'event': 'label', **receipt})
            return {'repository': REPOSITORY, 'mode': 'apply', 'complete': False, 'receipts': receipts}
        receipts.append(receipt)
        emit({'event': 'label', **receipt})
    try:
        verify_repository(run)
        final = plan_sync(selected, dispositions, inventory(run))
    except (ValueError, KeyError, OSError, RuntimeError, json.JSONDecodeError, subprocess.SubprocessError):
        emit({'event': 'final-verification-failed'})
        return {'repository': REPOSITORY, 'mode': 'apply', 'complete': False, 'receipts': receipts}
    if final['conflicts'] or final['update']:
        emit({'event': 'final-verification-failed'})
        return {'repository': REPOSITORY, 'mode': 'apply', 'complete': False, 'receipts': receipts}
    complete = not final['create']
    emit({'event': 'complete' if complete else 'partial', 'remaining': len(final['create'])})
    return {'repository': REPOSITORY, 'mode': 'apply', 'complete': complete, 'receipts': receipts}


def gh(args):
    # Only reads may be retried: a timed-out POST may have committed.
    attempts = 1 if '--method' in args else 3
    for attempt in range(attempts):
        try:
            result = subprocess.run(args, text=True, encoding='utf-8', capture_output=True, timeout=60, check=False)
            if result.returncode == 0:
                return json.loads(result.stdout)
        except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
            pass
        if attempt + 1 < attempts:
            time.sleep(2 ** attempt)
    raise RuntimeError('GitHub API request failed; inspect permissions or rate limits before retrying')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--plan-file', type=Path)
    parser.add_argument('--approve-plan')
    parser.add_argument('--max-create', type=int, default=1)
    parser.add_argument('--receipt-file', type=Path)
    parser.add_argument('--group', choices=[*GROUPS, 'selected'], default='minimum')
    parser.add_argument('--selection-file', type=Path, help='JSON array of canonical names for the selected group')
    args = parser.parse_args()
    try:
        if args.group == 'selected':
            if not args.selection_file:
                raise ValueError('selected group requires a bounded selection file')
            names = read_selection(args.selection_file)
        else:
            if args.selection_file:
                raise ValueError('selection file requires the selected group')
            names = GROUPS[args.group]
        explicit = args.group == 'selected'
        registry = read_json(LABEL_DIR / 'registry.json')
        dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        errors = validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'),
                          read_json(LABEL_DIR / 'legacy-dispositions.schema.json'))
        if errors:
            raise ValueError('registry validation failed: ' + '; '.join(errors))
        if args.apply:
            if not args.plan_file or not args.approve_plan or not args.receipt_file:
                raise ValueError('apply requires a plan file, explicit approved fingerprint and receipt file')
            approved_plan = json.loads(args.plan_file.read_text(encoding='utf-8'))
            descriptor = os.open(args.receipt_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
                def emit(entry):
                    record = {'recordedAtUtc': datetime.now(timezone.utc).isoformat(),
                              'runId': os.environ.get('GITHUB_RUN_ID'), **entry}
                    stream.write(json.dumps(record, sort_keys=True) + '\n')
                    stream.flush()
                    os.fsync(stream.fileno())
                result = execute(registry, dispositions, gh, approved_plan, args.approve_plan, args.max_create, emit, names, explicit)
        else:
            if args.plan_file or args.approve_plan or args.receipt_file:
                raise ValueError('plan and receipt arguments require --apply')
            result = prepare(registry, dispositions, gh, names, explicit)
        json.dump(result, sys.stdout, indent=2)
        print()
        if args.apply and not result['complete']:
            return 1
    except (ValueError, KeyError, OSError, RuntimeError, json.JSONDecodeError, subprocess.SubprocessError) as error:
        print(f'provisioning stopped: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
