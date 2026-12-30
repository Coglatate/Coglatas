#!/usr/bin/env python3
"""Observe a bounded selected batch without GitHub mutations."""
import argparse
import json
import os
import sys
from pathlib import Path

from review_batch_item import process
from select_review_batch import MAX_BATCH, REPO

ROOT = Path(__file__).resolve().parents[2]


def observe(numbers, registry, emit, process_item=process):
    if (not isinstance(numbers, list) or len(numbers) > MAX_BATCH
            or any(type(number) is not int or number <= 0 for number in numbers)
            or len(numbers) != len(set(numbers))):
        raise ValueError('invalid bounded PR batch')
    failures = 0
    attention = {'planned': 0, 'manualRemovalReview': 0}
    def record(entry):
        if entry.get('status') == 'planned':
            attention['planned'] += 1
        elif entry.get('status') == 'manual-removal-review':
            attention['manualRemovalReview'] += 1
        emit(entry)
    for number in numbers:
        failures += process_item(number, registry, False, record)
    emit({'event': 'observation-complete', 'items': len(numbers), 'failures': failures, **attention})
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--numbers', required=True, help='JSON array of PR numbers')
    args = parser.parse_args()
    try:
        if os.environ.get('GITHUB_REPOSITORY') != REPO:
            raise ValueError('repository is not allowlisted')
        registry = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
        failures = observe(json.loads(args.numbers), registry,
                           lambda entry: print(json.dumps(entry, sort_keys=True), flush=True))
        return 1 if failures else 0
    except (OSError, ValueError, RuntimeError, KeyError, TypeError) as error:
        print(f'review batch observation stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
