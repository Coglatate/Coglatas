#!/usr/bin/env python3
"""Build a non-executable migration proposal from verified checkpoint pages."""
import argparse
import importlib.util
import json
import sys
from pathlib import Path

from plan_historical import content_digest, plan
from plan_sync import legacy_snapshot_names, plan_sync
from validate import LABEL_DIR, read_json, validate

VERIFY_PATH = Path(__file__).resolve().parent.parent / 'label-governance' / 'verify-inventory.py'
SPEC = importlib.util.spec_from_file_location('verify_inventory', VERIFY_PATH)
VERIFY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFY)


def project_records(records):
    """Retain only fields used by these proposal engines, excluding issue bodies."""
    labels = [{key: entry[key] for key in ('name', 'color', 'description') if key in entry}
              for entry in records['labels']]
    items = []
    for entry in records['issues']:
        item = {key: entry[key] for key in ('number', 'state', 'node_id', 'updated_at') if key in entry}
        if 'pull_request' in entry:
            item['pull_request'] = {}
        if isinstance(entry.get('labels'), list):
            item['labels'] = [{'name': label.get('name')} if isinstance(label, dict) else label
                              for label in entry['labels']]
        else:
            item['labels'] = entry.get('labels')
        items.append(item)
    return {'labels': labels, 'issues': items}


def make_proposal(summary, records, registry, dispositions):
    projected = project_records(records)
    labels, items = projected['labels'], projected['issues']
    known = {label['name'].casefold() for label in labels}
    missing = set()
    for item in items:
        if not isinstance(item.get('labels'), list):
            raise ValueError('an item has no usable label list')
        for label in item['labels']:
            if not isinstance(label, dict) or not isinstance(label.get('name'), str) or not label['name']:
                raise ValueError('an item has an invalid label')
            if label['name'].casefold() not in known:
                missing.add(label['name'])
    if missing:
        raise ValueError('item labels do not match the label inventory; recapture and investigate')
    result = {'mode': 'proposal-only', 'executable': False, 'capture': summary,
              'projectedBaseline': projected,
              'registryProposal': plan_sync(registry, dispositions, labels),
              'itemProposal': plan(registry, dispositions, items),
              'inputDigests': {'labelsSha256': content_digest(labels), 'itemsSha256': content_digest(items),
                               'registrySha256': content_digest(registry),
                               'dispositionsSha256': content_digest(dispositions)},
              'limitations': ['The baseline retains only fields used by the proposal; it is not a complete item inventory.',
                              'Checkpoint manifests are not authenticated and do not establish full pagination.',
                              'Captures are non-atomic and may be stale; future changes require fresh reads.',
                              'This is not an approval or an executable apply, rollback, or complete migration plan.',
                              'Review, policy, branch, project and external dependency evidence remain incomplete.']}
    result['proposalSha256'] = content_digest(result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--repo', required=True)
    parser.add_argument('--repo-id', type=int, required=True, help='independently verified GitHub repository ID')
    args = parser.parse_args()
    try:
        summary, records = VERIFY.read_verified(args.directory, args.repo, args.repo_id)
        registry = read_json(LABEL_DIR / 'registry.json')
        dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        errors = validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'),
                          read_json(LABEL_DIR / 'legacy-dispositions.schema.json'),
                          legacy_snapshot_names(registry, records['labels']))
        if errors:
            raise ValueError('\n'.join(errors))
        result = make_proposal(summary, records, registry, dispositions)
    except (OSError, ValueError, TypeError, KeyError) as error:
        print(f'cannot generate verified capture proposal: {error}', file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, ensure_ascii=False, indent=2, sort_keys=True)
    print()
    return 0


if __name__ == '__main__':
    sys.exit(main())
