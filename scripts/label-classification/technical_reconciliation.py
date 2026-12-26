"""Identify technical classification drift from complete native PR evidence."""
import re

from classify import classify

TECHNICAL = frozenset({'area', 'architecture', 'ci', 'component', 'layer', 'tech', 'test'})


def _evidence(paths, rules):
    result = classify(paths, True, {'metadata_verified': False}, rules)
    return {row['name']: row['evidencePaths'] for row in result['candidates']}


def assess(current, registry, rules, *, previous=None, unresolved_intent=False):
    """Report changes without deciding who owns an existing assignment.

    The caller supplies complete native snapshots and checks event provenance.
    An unresolved intent never produces a mutation proposal.
    """
    keys = ('number', 'id', 'head', 'base', 'paths', 'labels', 'fileCount')

    def complete(snapshot):
        return (isinstance(snapshot, dict) and set(keys) <= snapshot.keys()
                and type(snapshot['fileCount']) is int and 0 <= snapshot['fileCount'] < 3000
                and isinstance(snapshot['paths'], list)
                and snapshot['fileCount'] <= len(snapshot['paths']) <= 2 * snapshot['fileCount'])


    if (not complete(current)
            or type(current['number']) is not int or current['number'] < 1
            or not isinstance(current['id'], str) or not current['id']
            or any(not isinstance(current[key], str) or not re.fullmatch(r'[0-9a-f]{40}', current[key])
                   for key in ('head', 'base'))
            or not isinstance(current['labels'], list)
            or any(not isinstance(name, str) or not name for name in current['labels'])
            or len({name.casefold() for name in current['labels']}) != len(current['labels'])
            or type(unresolved_intent) is not bool or registry.get('status') != 'active'):
        raise ValueError('incomplete canonical or native evidence')
    if previous is not None and (not complete(previous)
                                 or any(previous[key] != current[key] for key in ('number', 'id'))):
        raise ValueError('previous native evidence refers to a different item')

    active = {}
    for row in registry['labels']:
        namespace = row['namespace']
        scope = registry['namespacePolicies'][namespace]
        if (row['lifecycle'] == 'active' and namespace in TECHNICAL
                and scope.get('protected') is False and not scope.get('derived')
                and 'pull-request' in scope.get('appliesTo', [])):
            active[row['name']] = namespace

    evidence = _evidence(current['paths'], rules)
    earlier = _evidence(previous['paths'], rules) if previous is not None else {}
    current_labels = set(current['labels'])
    supported = set(active) & evidence.keys()
    pinned_labels = {label for rule in rules['rules'] for label in rule['labels']}
    conflicts = {}
    for namespace in sorted(set(active.values())):
        names = {name for name in current_labels if re.match(
            r'^' + re.escape(namespace) + r'\s*:', name.strip(), re.IGNORECASE)}
        different_candidate = any(active[name] == namespace and name not in names for name in supported)
        if names and (not names <= supported or
                      (registry['namespacePolicies'][namespace]['cardinality'] != 'multiple'
                       and (len(names) > 1 or different_candidate))):
            conflicts[namespace] = sorted(names)

    stale = sorted((current_labels & active.keys() & pinned_labels) - supported)
    missing = {}
    if not unresolved_intent:
        for name in sorted(supported - current_labels):
            if active[name] not in conflicts:
                missing[name] = evidence[name]
    return {'number': current['number'], 'head': current['head'], 'base': current['base'],
            'changedRevision': previous is not None and any(previous[key] != current[key] for key in ('head', 'base')),
            'missingCandidates': missing, 'newEvidence': sorted(supported - earlier.keys()) if previous is not None else [],
            'staleEvidence': stale, 'namespaceConflicts': conflicts,
            'preserveLabels': sorted(current_labels), 'blockedByUncertainIntent': unresolved_intent}


def additive_candidates(native, state, registry, dispositions, rules):
    """Return corroborated additive candidates from a validated native snapshot."""
    proposal = classify(native['paths'], True, {'metadata_verified': False}, rules)
    evidence = {row['name']: row['evidencePaths'] for row in proposal['candidates']}
    existing = set(native['labels'])
    legacy = {row['name']: row['suggestedTargets'] for row in dispositions['entries']}
    compatible = {target for name in existing for target in legacy.get(name, [])}
    active = {row['name'] for row in registry['labels'] if row['lifecycle'] == 'active'}
    candidates = {}
    for label in registry['labels']:
        name, namespace = label['name'], label['namespace']
        scope = registry['namespacePolicies'][namespace]
        if (name not in active or namespace not in TECHNICAL or name not in evidence
                or scope.get('protected') is not False or scope.get('derived') is not False
                or scope.get('manualAssignable') is not True or scope.get('cardinality') != 'multiple'
                or 'pull-request' not in scope.get('appliesTo', [])
                or any(peer.casefold() == name.casefold() for peer in existing)
                or (state == 'closed' and name not in compatible)):
            continue
        peers = {peer for peer in existing if re.match(
            r'^' + re.escape(namespace) + r'\s*:', peer.strip(), re.IGNORECASE)}
        legacy_peers = {target for target in compatible if target.startswith(namespace + ': ')}
        if (peers | legacy_peers) <= (active & evidence.keys()):
            candidates[name] = evidence[name]
    return candidates
