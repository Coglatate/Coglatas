#!/usr/bin/env python3
"""Produce a non-executable, additive historical label proposal from a snapshot."""
import argparse
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path

from preflight_item import prestate
from validate import LABEL_DIR, read_json, validate


def content_digest(value):
    """Hash the canonical JSON representation, independently of formatting."""
    encoded = json.dumps(value, sort_keys=True, separators=(',', ':'),
                         ensure_ascii=False, allow_nan=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def plan(registry, dispositions, items):
    if not isinstance(items, list):
        raise ValueError('items must be a REST issue-list array')
    canonical = {entry['name'].casefold(): entry['name'] for entry in registry['labels']}
    namespaces = {entry['name'].casefold(): entry['namespace'] for entry in registry['labels']}
    single_value = {name for name, policy in registry['namespacePolicies'].items()
                    if policy['cardinality'] in ('at-most-one', 'exactly-one')}
    single_value_open = {name for name, policy in registry['namespacePolicies'].items()
                         if policy['cardinality'] == 'exactly-one-open'}
    legacy = {entry['name'].casefold(): entry for entry in dispositions['entries']}
    numbers, proposals, totals = set(), [], Counter()
    for item in items:
        if not isinstance(item, dict) or type(item.get('number')) is not int or item.get('state') not in ('open', 'closed'):
            raise ValueError('item has invalid number or state')
        number = item['number']
        if number in numbers:
            raise ValueError(f'duplicate item: {number}')
        numbers.add(number)
        if not isinstance(item.get('labels'), list):
            raise ValueError(f'item {number} has invalid labels')
        labels = []
        for label in item['labels']:
            if not isinstance(label, dict) or not isinstance(label.get('name'), str) or not label['name']:
                raise ValueError(f'item {number} has an invalid label')
            labels.append(label['name'])
        existing = {name.casefold() for name in labels}
        if len(existing) != len(labels):
            raise ValueError(f'item {number} has duplicate labels')
        candidates, reasons = {}, set()
        if not labels:
            reasons.add('no-existing-labels')
        for name in labels:
            if name.casefold() in canonical:
                continue
            entry = legacy.get(name.casefold())
            if entry is None:
                reasons.add('unmapped-label')
                continue
            if entry['condition'] == 'manual-investigation-required':
                reasons.add('ambiguous-legacy-label')
            if not entry['suggestedTargets']:
                reasons.add('legacy-label-without-proposed-target')
            for target in entry['suggestedTargets']:
                if target.startswith('automation: '):
                    reasons.add('provenance-requires-trusted-actor-metadata')
                    continue
                if target.casefold() not in existing:
                    candidates.setdefault(target, []).append(name)
        conflicts = []
        applicable = single_value | (single_value_open if item['state'] == 'open' else set())
        for namespace in sorted(applicable):
            present = sorted(canonical[name] for name in existing if namespaces.get(name) == namespace)
            proposed = sorted(name for name in candidates if namespaces.get(name.casefold()) == namespace)
            if len(present) + len(proposed) > 1:
                conflicts.append({'namespace': namespace, 'existing': present,
                                  'withheldCandidates': [{'name': name, 'evidenceLegacyLabels': sorted(candidates[name])}
                                                         for name in proposed]})
                for name in proposed:
                    del candidates[name]
                reasons.add('single-value-namespace-conflict')
        if not any(name.startswith('type: ') for name in candidates) and not any(name.startswith('type: ') for name in existing):
            reasons.add('work-type-not-established')
        kind = 'pull-request' if 'pull_request' in item else 'issue'
        item_prestate = prestate(item)
        if not item_prestate['evidenceComplete']:
            reasons.add('identity-or-timestamp-evidence-incomplete')
        totals[f'{kind}:{item["state"]}'] += 1
        if candidates:
            totals['items-with-candidates'] += 1
        if reasons:
            totals['items-needing-investigation'] += 1
        proposals.append({'number': number, 'kind': kind, 'state': item['state'], 'preState': item_prestate,
                          'addCandidates': [{'name': label, 'evidenceLegacyLabels': sorted(sources)}
                                            for label, sources in sorted(candidates.items())],
                          'cardinalityConflicts': conflicts,
                          'remove': [], 'investigationReasons': sorted(reasons)})
    result = {'mode': 'proposal-only', 'executable': False, 'itemsProcessed': len(items),
            'counts': dict(sorted(totals.items())), 'items': proposals,
            'inputDigests': {'registrySha256': content_digest(registry),
                             'dispositionsSha256': content_digest(dispositions),
                             'itemsSha256': content_digest(items)},
            'limitations': ['No labels are created, added, removed, or retired.',
                            'Only current legacy labels are considered; item content, paths, reviews and native metadata are not reconstructed.',
                            'Candidates require dependency audit, current-state checks, authorization and manual policy review.',
                            'Processing all input records does not prove complete historical classification or pagination.']}
    result['proposalSha256'] = content_digest(result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('issues', type=Path, help='captured REST issue-list array')
    args = parser.parse_args()
    try:
        registry, dispositions = read_json(LABEL_DIR / 'registry.json'), read_json(LABEL_DIR / 'legacy-dispositions.json')
        errors = validate(registry, dispositions, read_json(LABEL_DIR / 'registry.schema.json'),
                          read_json(LABEL_DIR / 'legacy-dispositions.schema.json'))
        if errors:
            raise ValueError('\n'.join(errors))
        result = plan(registry, dispositions, read_json(args.issues))
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f'cannot generate historical proposal: {error}', file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, indent=2, sort_keys=True)
    print()
    return 0


if __name__ == '__main__':
    sys.exit(main())
