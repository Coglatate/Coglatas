#!/usr/bin/env python3
"""Generate a read-only, non-executable proposal from a REST label snapshot."""
import argparse
import json
import re
import sys
from pathlib import Path

from validate import LABEL_DIR, read_json, validate


def plan_sync(registry, dispositions, observed):
    if not isinstance(observed, list):
        raise ValueError('observed labels must be a REST array')
    by_name = {}
    for entry in observed:
        if not isinstance(entry, dict):
            raise ValueError('observed labels must be objects')
        name, color, description = entry.get('name'), entry.get('color'), entry.get('description')
        if not isinstance(name, str) or not name or not isinstance(color, str) or not re.fullmatch(r'[0-9a-fA-F]{6}', color):
            raise ValueError('invalid observed label name or color')
        if description is not None and not isinstance(description, str):
            raise ValueError(f'invalid description for {name}')
        if name.casefold() in by_name:
            raise ValueError(f'duplicate observed label name: {name}')
        by_name[name.casefold()] = entry
    policies = registry['namespacePolicies']
    creations, updates, unchanged, conflicts = [], [], [], []
    for label in registry['labels']:
        policy = policies[label['namespace']]
        desired = {'name': label['name'], 'color': policy['color'], 'description': label['description']}
        current = by_name.get(label['name'].casefold())
        if current is None:
            creations.append(desired)
        elif current['name'] != label['name']:
            conflicts.append({'name': label['name'], 'existingName': current['name'], 'reason': 'case-insensitive name collision'})
        else:
            changes = {}
            if current['color'].upper() != desired['color']:
                changes['color'] = {'before': current['color'], 'after': desired['color']}
            if (current['description'] or '') != desired['description']:
                changes['description'] = {'before': current['description'], 'after': desired['description']}
            if changes and policy['protected']:
                conflicts.append({'name': label['name'], 'reason': 'protected label requires manual review', 'changes': changes})
            elif changes:
                updates.append({'name': label['name'], 'changes': changes})
            else:
                unchanged.append(label['name'])
    return {
        'mode': 'proposal-only',
        'executable': False,
        'limitations': ['No GitHub writes occur.', 'This plan does not authorize creation, update, migration, or deletion.',
                        'Snapshot completeness, external dependencies and applicable policy require separate verification.'],
        'create': creations,
        'update': updates,
        'unchanged': unchanged,
        'conflicts': conflicts,
        'legacyRetained': [entry['name'] for entry in dispositions['entries']],
        'delete': [],
    }


def legacy_snapshot_names(registry, observed):
    # Existing canonical labels are handled by the sync comparison; they are
    # not newly discovered legacy labels requiring migration dispositions.
    canonical = {label['name'].casefold() for label in registry['labels']}
    return [label['name'] for label in observed if label['name'].casefold() not in canonical]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('observed_labels', type=Path)
    args = parser.parse_args()
    try:
        registry = read_json(LABEL_DIR / 'registry.json')
        dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        observed = read_json(args.observed_labels)
        plan = plan_sync(registry, dispositions, observed)
        errors = validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'),
                          read_json(LABEL_DIR / 'legacy-dispositions.schema.json'), legacy_snapshot_names(registry, observed))
        if errors:
            raise ValueError('\n'.join(errors))
    except (ValueError, OSError, KeyError) as error:
        print(f'cannot produce proposal: {error}', file=sys.stderr)
        return 1
    json.dump(plan, sys.stdout, indent=2, sort_keys=True)
    print()
    return 0


if __name__ == '__main__':
    sys.exit(main())
