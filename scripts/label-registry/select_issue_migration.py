"""Select evidence-backed issue candidates for subsequent human plan review."""
import argparse
import json
import sys
from pathlib import Path

from issue_migration import MAX_ITEMS, build_plan, proposal_items, validate_selection
from validate import LABEL_DIR, read_json


TRIAGE_STATUS = 'status: needs-triage'
EXPECTED_FLAGS = {'no-existing-labels', 'work-type-not-established'}


def select(proposal, dispositions, registry, limit=MAX_ITEMS):
    if type(limit) is not int or not 1 <= limit <= MAX_ITEMS:
        raise ValueError(f'limit must be between 1 and {MAX_ITEMS}')
    indexed = proposal_items(proposal, registry, dispositions)
    selections = []
    for number, row in sorted(indexed.items()):
        pre = row.get('preState')
        flags = row.get('investigationReasons')
        if (number <= 0 or row.get('kind') != 'issue' or row.get('state') != 'open'
                or not isinstance(pre, dict) or pre.get('number') != number or pre.get('labels') != []
                or not isinstance(flags, list)
                or any(not isinstance(flag, str) or flag not in EXPECTED_FLAGS for flag in flags)
                or row.get('cardinalityConflicts') != []):
            continue
        additions = [TRIAGE_STATUS]
        try:
            validate_selection(pre, additions)
        except ValueError:
            continue
        selections.append({'number': number, 'add': additions})
        if len(selections) == limit:
            break
    return selections


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('proposal', type=Path)
    parser.add_argument('--limit', type=int, default=MAX_ITEMS, help='maximum candidates to review')
    args = parser.parse_args()
    try:
        proposal = read_json(args.proposal)
        dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        registry = read_json(LABEL_DIR / 'registry.json')
        choices = select(proposal, dispositions, registry, args.limit)
        if choices:
            build_plan(proposal, choices, registry, dispositions)
        print(json.dumps(choices, indent=2, sort_keys=True))
        return 0
    except (OSError, KeyError, TypeError, ValueError) as error:
        print(f'cannot select candidates: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
