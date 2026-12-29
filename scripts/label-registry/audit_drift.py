#!/usr/bin/env python3
"""Read-only audit of an observed label snapshot against the proposed registry."""
import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from plan_sync import plan_sync
from validate import LABEL_DIR, read_json, validate


def audit(registry, dispositions, observed):
    proposal = plan_sync(registry, dispositions, observed)
    canonical = {item['name'].casefold() for item in registry['labels']}
    legacy = {item['name'].casefold(): item['name'] for item in dispositions['entries']}
    actual = {item['name'].casefold(): item['name'] for item in observed}
    proposal['legacyRetained'] = sorted(actual[key] for key in legacy.keys() & actual.keys())
    unexpected = sorted(actual[key] for key in actual.keys() - canonical - legacy.keys())
    missing_legacy = sorted(legacy[key] for key in legacy.keys() - actual.keys())
    return {
        'observedAtUtc': datetime.now(timezone.utc).isoformat(),
        'registryStatus': registry['status'],
        'observedLabels': len(observed),
        'unexpectedLabels': unexpected,
        'expectedLegacyMissing': missing_legacy,
        'attentionRequired': bool(unexpected or missing_legacy or proposal['conflicts']),
        'proposal': proposal,
        'limitations': ['No GitHub mutation is performed.', 'Registry definitions may be proposed rather than approved.',
                        'Pagination, external consumers and concurrent updates require separate verification.'],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('observed', type=Path, help='paginated REST label snapshot')
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    try:
        registry = read_json(LABEL_DIR / 'registry.json')
        dispositions = read_json(LABEL_DIR / 'legacy-dispositions.json')
        errors = validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'),
                          read_json(LABEL_DIR / 'legacy-dispositions.schema.json'))
        if errors:
            raise ValueError('\n'.join(errors))
        result = audit(registry, dispositions, read_json(args.observed))
        args.output.write_text(json.dumps(result, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f'audit failed: {error}', file=sys.stderr)
        return 1
    print(f"Label audit: {result['observedLabels']} labels observed; registry status {result['registryStatus']}")
    return 2 if result['attentionRequired'] else 0


if __name__ == '__main__':
    sys.exit(main())
