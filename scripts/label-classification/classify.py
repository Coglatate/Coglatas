#!/usr/bin/env python3
"""Propose PR labels from trusted, complete file-path and author metadata.

This pure classifier performs no GitHub writes and never removes labels. The
caller is responsible for obtaining complete API data and verifying author
identity; untrusted titles and bodies are not classification inputs.
"""
import argparse
import json
import sys
from pathlib import Path


def valid_path(value):
    return (isinstance(value, str) and bool(value) and not value.startswith('/') and '\\' not in value
            and not any(ord(char) < 32 for char in value)
            and all(part not in ('', '.', '..') for part in value.split('/')))


def classify(paths, files_complete, author, rules):
    if not isinstance(paths, list) or any(not valid_path(path) for path in paths):
        raise ValueError('paths must be safe relative repository paths')
    if len(set(paths)) != len(paths):
        raise ValueError('duplicate changed paths')
    if not isinstance(files_complete, bool):
        raise ValueError('files_complete must be boolean')
    if not isinstance(author, dict) or not isinstance(author.get('metadata_verified'), bool):
        raise ValueError('trusted author metadata status is required')
    if rules.get('schemaVersion') != 1 or not isinstance(rules.get('rules'), list):
        raise ValueError('invalid rule set')
    evidence = {}
    for rule in rules['rules']:
        if (not isinstance(rule, dict) or not isinstance(rule.get('prefix'), str)
                or not rule['prefix'].endswith('/') or not valid_path(rule['prefix'][:-1])):
            raise ValueError('invalid path rule')
        if not isinstance(rule.get('labels'), list) or not rule['labels'] or any(not isinstance(label, str) or not label for label in rule['labels']):
            raise ValueError('invalid label rule')
        matches = [path for path in paths if path.startswith(rule['prefix'])]
        for label in rule['labels']:
            if matches:
                evidence.setdefault(label, set()).update(matches)
    if paths and files_complete and all(path.startswith('docs/') or path.lower().endswith('.md') for path in paths):
        evidence['type: documentation'] = set(paths)
    provenance = []
    if author['metadata_verified'] and author.get('type') == 'Bot' and author.get('login') == 'dependabot[bot]':
        provenance = ['automation: dependabot']
    covered = set().union(*evidence.values()) if evidence else set()
    return {
        'mode': 'proposal-only',
        'executable': False,
        'filesComplete': files_complete,
        'candidates': [{'name': name, 'evidencePaths': sorted(values)} for name, values in sorted(evidence.items())],
        'provenanceCandidates': provenance,
        'needsInvestigation': not files_complete or not paths or bool(set(paths) - covered),
        'limitations': ['No labels are added or removed.', 'Partial file lists cannot establish complete classification.',
                        'Priority, severity, risk, approvals, review exemptions, and protected controls are not inferred.'],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='normalized, trusted evidence JSON')
    args = parser.parse_args()
    try:
        data = json.loads(args.input.read_text(encoding='utf-8'))
        rules = json.loads(Path(__file__).with_name('rules.json').read_text(encoding='utf-8'))
        result = classify(data['paths'], data['filesComplete'], data['author'], rules)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f'cannot classify: {error}', file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, indent=2, sort_keys=True)
    print()
    return 0


if __name__ == '__main__':
    sys.exit(main())
