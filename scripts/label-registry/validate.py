#!/usr/bin/env python3
"""Validate the proposed label registry and non-mutating legacy dispositions."""
import argparse
import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[2]
LABEL_DIR = ROOT / '.github' / 'labels'
PROTECTED_LEGACY = {
    'ci', 'dependencies', 'security', 'Do-Not-Merge', 'ci-axe-single-frame-shadow', 'ci-penpot-phase-profile',
    'ci-security-prebuilt-shadow', 'ci-static-asset-cache-shadow', 'polling-only', 'self-hosted',
}
REVIEW_STATES = {
    'required', 'pending', 'in-progress', 'changes-requested', 're-review-required',
    'approved', 'completed', 'deferred', 'not-required',
}
TECHNICAL_PR_LABELS = frozenset({
    'ci: pipeline',
    'ci: workflow-maintenance',
    'layer: api',
    'layer: backend',
    'layer: database',
    'layer: frontend',
    'layer: infrastructure',
    'layer: runtime',
    'layer: shared',
    'tech: angular',
    'tech: docker',
    'tech: docker-compose',
    'tech: dotnet',
    'tech: github-actions',
    'tech: javascript',
    'tech: postgresql',
    'tech: typescript',
    'test: acceptance',
    'test: architecture',
    'test: e2e',
    'test: integration',
    'test: unit',
    'test: visual',
})
PROTECTED_LEGACY_FOLDED = {name.casefold() for name in PROTECTED_LEGACY}


def validate(registry, dispositions, registry_schema, dispositions_schema, observed_labels=None):
    errors = []
    for name, document, schema in [('registry', registry, registry_schema), ('dispositions', dispositions, dispositions_schema)]:
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema, format_checker=FormatChecker())
        errors.extend(f'{name}: {error.json_path}: {error.message}' for error in validator.iter_errors(document))
    if errors:
        return sorted(errors)
    names = set()
    aliases = set()
    namespaces = registry['namespacePolicies']
    for label in registry['labels']:
        name = label['name']
        normalized = name.casefold()
        if normalized in names:
            errors.append(f'duplicate canonical label: {name}')
        names.add(normalized)
        namespace = label['namespace']
        if namespace not in namespaces or not name.startswith(namespace + ': '):
            errors.append(f'namespace mismatch: {name}')
        if label.get('automationOwner'):
            allowed = {'review: required': 'initial-issue-triage',
                       'review-type: triage': 'initial-issue-triage',
                       'status: needs-triage': 'initial-issue-triage',
                       'review-attention: outstanding-request': 'review-request-attention',
                       'review-attention: unresolved-conversations': 'review-thread-attention',
                       'type: bug': 'issue-type-classifier',
                       'type: feature': 'issue-type-classifier',
                       'component: export': 'pr-path-classifier',
                       'component: realtime': 'pr-path-classifier'}
            allowed.update(dict.fromkeys(TECHNICAL_PR_LABELS, 'pr-technical-classifier'))
            if (allowed.get(label['name']) != label['automationOwner']
                    or label['lifecycle'] != 'active' or registry['status'] != 'active'
                    or namespaces.get(namespace, {}).get('protected') is not False
                    or (label['automationOwner'] == 'pr-technical-classifier'
                        and (namespaces[namespace]['autoAssignable'] is not True
                             or namespaces[namespace]['cardinality'] != 'multiple'
                             or 'pull-request' not in namespaces[namespace]['appliesTo']))
                    or (label['automationOwner'] == 'issue-type-classifier'
                        and namespaces.get(namespace, {}).get('autoAssignable') is not False)):
                errors.append(f'invalid automated label ownership: {name}')
        if 'automationOwners' in label:
            if (name != 'review: required' or label.get('automationOwner') != 'initial-issue-triage'
                    or set(label['automationOwners']) != {'initial-issue-triage', 'initial-pr-triage'}
                    or label['lifecycle'] != 'active' or registry['status'] != 'active'
                    or namespaces.get(namespace, {}).get('protected') is not False
                    or not {'issue', 'pull-request'} <= set(namespaces.get(namespace, {}).get('appliesTo', []))):
                errors.append(f'invalid shared automated label ownership: {name}')
        for alias in label['aliases']:
            normalized_alias = alias.casefold()
            if normalized_alias in aliases:
                errors.append(f'duplicate alias: {alias}')
            aliases.add(normalized_alias)
    if names & aliases:
        errors.append('aliases must not collide with canonical names')
    for namespace, policy in namespaces.items():
        if policy['protected'] and policy['autoAssignable']:
            errors.append(f'protected namespace must not be auto-assigned: {namespace}')
        if policy['derived'] and policy['manualAssignable']:
            errors.append(f'derived namespace must not be manually assigned: {namespace}')
    if namespaces.get('review', {}).get('cardinality') != 'exactly-one-open':
        errors.append('review namespace must have exactly one primary state on applicable open items')
    if {x['name'].split(': ', 1)[1] for x in registry['labels'] if x['namespace'] == 'review'} != REVIEW_STATES:
        errors.append('primary review states do not match the required baseline')
    if not namespaces.get('control', {}).get('protected'):
        errors.append('operational controls must be protected')
    legacy_names = set()
    for entry in dispositions['entries']:
        name = entry['name']
        normalized = name.casefold()
        if normalized in legacy_names:
            errors.append(f'duplicate legacy label: {name}')
        legacy_names.add(normalized)
        if normalized in PROTECTED_LEGACY_FOLDED and entry['disposition'] != 'retain-compatibility':
            errors.append(f'operational legacy label must be retained: {name}')
        for target in entry['suggestedTargets']:
            if target.casefold() not in names:
                errors.append(f'unknown target for {name}: {target}')
    for name in PROTECTED_LEGACY:
        if name.casefold() not in legacy_names:
            errors.append(f'missing protected legacy label: {name}')
    if observed_labels is not None:
        observed = {name.casefold() for name in observed_labels}
        for name in sorted(observed - legacy_names):
            errors.append(f'observed legacy label missing a disposition: {name}')
        for name in sorted(legacy_names - observed):
            errors.append(f'legacy disposition absent from observed snapshot: {name}')
    return sorted(errors)


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--observed-labels', type=Path, help='REST API label array to compare with dispositions')
    args = parser.parse_args()
    try:
        observed = None
        if args.observed_labels:
            labels = read_json(args.observed_labels)
            if not isinstance(labels, list) or any(not isinstance(item, dict) or not isinstance(item.get('name'), str) for item in labels):
                raise ValueError('observed labels must be an array of objects with names')
            observed = [item['name'] for item in labels]
            if len({name.casefold() for name in observed}) != len(observed):
                raise ValueError('observed labels contain duplicate names')
        errors = validate(read_json(LABEL_DIR / 'registry.json'), read_json(LABEL_DIR / 'legacy-dispositions.json'),
                          read_json(LABEL_DIR / 'registry.schema.json'), read_json(LABEL_DIR / 'legacy-dispositions.schema.json'), observed)
    except (OSError, ValueError) as error:
        print(f'validation failed: {error}', file=sys.stderr)
        return 1
    if errors:
        print('\n'.join(errors), file=sys.stderr)
        return 1
    print('Registry and legacy dispositions are valid; deployment and migration remain unverified.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
