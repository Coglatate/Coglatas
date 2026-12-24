#!/usr/bin/env python3
"""Provision the initial triage labels, without updating or deleting labels.

Apply requires an explicitly activated registry and selected labels. Run it only
from a reviewed trusted revision. This tool does not assign labels to items.
"""
import argparse
import hashlib
import json
import subprocess
import sys

from plan_sync import plan_sync
from validate import LABEL_DIR, read_json, validate

REPOSITORY = 'Coglatate/Coglatas'
MINIMUM = frozenset({'review: required', 'review-type: triage', 'status: needs-triage'})


def select(registry):
    labels = [item for item in registry['labels'] if item['name'] in MINIMUM]
    if {item['name'] for item in labels} != MINIMUM or len(labels) != len(MINIMUM):
        raise ValueError('minimum labels missing or duplicated in registry')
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


def execute(registry, dispositions, run, apply=False):
    selected = select(registry)
    if apply and (registry.get('status') != 'active' or any(x.get('lifecycle') != 'active' for x in selected['labels'])):
        raise ValueError('apply requires an active registry and active minimum labels')
    plan = plan_sync(selected, dispositions, inventory(run))
    if plan['conflicts'] or plan['update']:
        raise ValueError('minimum label name or metadata conflict; no writes attempted')
    receipts = []
    for label in plan['create']:
        receipt = {'name': label['name'], 'result': 'planned'}
        if apply:
            try:
                # Recheck the complete inventory before each write. GitHub has no CAS;
                # a concurrent create can still race and is reported as failure.
                fresh = plan_sync(selected, dispositions, inventory(run))
                if fresh['conflicts'] or fresh['update']:
                    raise ValueError('inventory drift or metadata conflict during apply')
                if label['name'] in fresh['unchanged']:
                    receipt['result'] = 'already-present'
                else:
                    run(['gh', 'api', '--method', 'POST', f'repos/{REPOSITORY}/labels',
                         '-f', f"name={label['name']}", '-f', f"color={label['color']}",
                         '-f', f"description={label['description']}"])
                    verified = plan_sync(selected, dispositions, inventory(run))
                    if label['name'] not in verified['unchanged']:
                        raise ValueError(f"postcondition failed for {label['name']}")
                    receipt['result'] = 'created-and-verified'
            except (ValueError, KeyError, OSError, RuntimeError, json.JSONDecodeError) as error:
                receipt['result'] = 'failed'
                receipt['error'] = str(error)
                receipts.append(receipt)
                return {'repository': REPOSITORY, 'mode': 'apply', 'complete': False, 'receipts': receipts}
        receipts.append(receipt)
    receipts.extend({'name': name, 'result': 'unchanged'} for name in plan['unchanged'])
    return {'repository': REPOSITORY, 'mode': 'apply' if apply else 'dry-run', 'complete': True, 'receipts': receipts}


def gh(args):
    result = subprocess.run(args, text=True, capture_output=True, check=False)
    if result.returncode:
        raise RuntimeError('GitHub API request failed; inspect permissions or rate limits before retrying')
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        registry = read_json(LABEL_DIR / 'registry.json')
        dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        errors = validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'),
                          read_json(LABEL_DIR / 'legacy-dispositions.schema.json'))
        if errors:
            raise ValueError('registry validation failed: ' + '; '.join(errors))
        result = execute(registry, dispositions, gh, args.apply)
        result['registry_sha256'] = hashlib.sha256(
            json.dumps(registry, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
        ).hexdigest()
        json.dump(result, sys.stdout, indent=2)
        print()
        if not result['complete']:
            return 1
    except (ValueError, KeyError, OSError, RuntimeError, json.JSONDecodeError) as error:
        print(f'provisioning stopped: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
