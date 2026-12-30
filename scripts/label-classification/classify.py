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

NPM_MANIFESTS = frozenset({'package.json', 'package-lock.json', 'npm-shrinkwrap.json'})
COMPOSE_ENTRYPOINTS = frozenset({'docker-compose.yml', 'deploy/azure/compose.yml',
                                'deploy/onprem/compose.yml', 'deploy/sakura/docker-compose.yml'})


def valid_path(value):
    return (isinstance(value, str) and bool(value) and not value.startswith('/') and '\\' not in value
            and not any(ord(char) < 32 for char in value)
            and all(part not in ('', '.', '..') for part in value.split('/')))


def rule_paths(rule, paths):
    if not isinstance(rule, dict) or set(rule) - {'prefix', 'path', 'basenames', 'suffixes', 'labels'}:
        raise ValueError('invalid path rule')
    selectors = set(rule) - {'labels'}
    if selectors == {'path'} and valid_path(rule['path']):
        return [path for path in paths if path == rule['path']]
    if selectors == {'basenames'}:
        basenames = rule['basenames']
        if not isinstance(basenames, list) or not basenames or any(
                not valid_path(name) or '/' in name for name in basenames):
            raise ValueError('invalid path rule')
        return [path for path in paths if path.rsplit('/', 1)[-1] in basenames]
    if not selectors or selectors - {'prefix', 'suffixes'}:
        raise ValueError('invalid path rule')
    prefix = rule.get('prefix', '')
    if 'prefix' in rule and (not isinstance(prefix, str) or not prefix.endswith('/') or not valid_path(prefix[:-1])):
        raise ValueError('invalid path rule')
    suffixes = rule.get('suffixes', [''])
    if 'suffixes' in rule and (not isinstance(suffixes, list) or not suffixes or any(
            not valid_path(suffix) or not suffix.startswith('.') or '/' in suffix for suffix in suffixes)):
        raise ValueError('invalid path rule')
    return [path for path in paths if path.startswith(prefix) and path.endswith(tuple(suffixes))]


def infrastructure_configuration(path):
    return (path == 'Dockerfile' or path in COMPOSE_ENTRYPOINTS
            or (path.startswith('infra/docker/') and path.endswith('.Dockerfile'))
            or (path.startswith('infra/compose/') and path.endswith(('.yml', '.yaml'))))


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
    source_paths = [path for path in paths if not path.startswith('src/Coglatas.Web/wwwroot/')]
    evidence = {}
    for rule in rules['rules']:
        matches = rule_paths(rule, source_paths)
        if not isinstance(rule.get('labels'), list) or not rule['labels'] or any(not isinstance(label, str) or not label for label in rule['labels']):
            raise ValueError('invalid label rule')
        for label in rule['labels']:
            if matches:
                evidence.setdefault(label, set()).update(matches)
    verified_dependabot = (author['metadata_verified'] and author.get('type') == 'Bot'
                           and author.get('login') == 'dependabot[bot]')
    if paths and files_complete and len(source_paths) == len(paths) and all(
            path.startswith('docs/') or path.lower().endswith('.md') for path in paths):
        evidence['type: documentation'] = set(paths)
    elif paths and files_complete:
        if len(source_paths) == len(paths) and verified_dependabot and all(
                path.rsplit('/', 1)[-1] in NPM_MANIFESTS for path in paths):
            evidence['type: dependency'] = set(paths)
        if all(infrastructure_configuration(path) for path in paths):
            evidence['type: infrastructure'] = set(paths)
        test_paths = set().union(*(matches for name, matches in evidence.items() if name.startswith('test: ')))
        if set(paths) == test_paths:
            evidence['type: test'] = test_paths
    provenance = ['automation: dependabot'] if verified_dependabot else []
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
