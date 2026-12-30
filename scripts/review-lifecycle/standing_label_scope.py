"""Validate and admit an exact standing label operation under a trusted host.

The host resolves the protected policy pin, verifies source and writer identity,
and independently authenticates native evidence. This module never writes to
GitHub and does not load policy or credentials from an event.
"""
import hashlib
import json
import re

from initial_pr_canary_admission import QUARANTINED_PR_NUMBERS
from validate import TECHNICAL_PR_LABELS

REPOSITORY_ID = 1261244608
FAMILIES = {
    'initial-pr': ('pull-request', 'open', frozenset({'review: required'})),
    'technical-pr': ('pull-request', 'open', (TECHNICAL_PR_LABELS | {'component: export', 'component: realtime'})),
    'native-issue-type': ('issue', 'open', frozenset({'type: bug', 'type: feature'})),
    'native-review-attention': ('pull-request', 'open', frozenset({
        'review-attention: outstanding-request', 'review-attention: unresolved-conversations',
    })),
    'native-duplicate-resolution': ('issue', 'closed', frozenset({'resolution: duplicate'})),
}
WINDOWS = (900, 3600, 86400)
POLICY_KEYS = {'schemaVersion', 'repositoryId', 'family', 'writer', 'sourceSha256', 'registrySha256',
               'operation', 'labels', 'maxLabels', 'startsAt', 'expiresAt', 'limits', 'excludeNumbers'}
OPERATION_KEYS = {'number', 'kind', 'state', 'additions', 'draft'}


def fingerprint(policy):
    data = json.dumps(policy, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


def _digest(value):
    return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{64}', value) is not None


def verify_scope(policy, expected_digest, *, writer, source_sha, registry_sha, operation, now):
    """Check immutable policy bytes and the requested operation scope."""
    if (not isinstance(policy, dict) or set(policy) != POLICY_KEYS or not _digest(expected_digest)
            or fingerprint(policy) != expected_digest or type(policy['schemaVersion']) is not int
            or policy['schemaVersion'] != 1 or type(policy['repositoryId']) is not int
            or policy['repositoryId'] != REPOSITORY_ID or policy['operation'] != 'add'
            or not isinstance(writer, str) or not writer or policy['writer'] != writer
            or not _digest(source_sha) or policy['sourceSha256'] != source_sha
            or not _digest(registry_sha) or policy['registrySha256'] != registry_sha):
        raise ValueError('standing policy identity or pin does not match')

    family = policy['family']
    if not isinstance(family, str) or family not in FAMILIES:
        raise ValueError('unknown standing policy family')
    item_kind, item_state, supported = FAMILIES[family]
    labels, limit = policy['labels'], policy['maxLabels']
    if (not isinstance(labels, list) or not labels
            or any(not isinstance(name, str) or name not in supported for name in labels)
            or labels != sorted(set(labels)) or type(limit) is not int
            or not 1 <= limit <= (1 if family == 'native-issue-type' else min(8, len(labels)))):
        raise ValueError('standing policy labels or cardinality are outside family scope')

    starts, expires = policy['startsAt'], policy['expiresAt']
    if (type(starts) is not int or type(expires) is not int or type(now) not in (float, int)
            or not 0 <= starts <= now < expires or (family == 'initial-pr' and expires - starts > 72 * 3600)):
        raise ValueError('standing policy is outside its authorized time window')
    limits = policy['limits']
    if (not isinstance(limits, list) or len(limits) != len(WINDOWS)
            or any(type(value) is not int or value < 1 for value in limits)
            or limits != sorted(limits)
            or (family == 'initial-pr' and any(actual > maximum for actual, maximum in zip(limits, (1, 4, 12))))):
        raise ValueError('standing policy limits are outside family scope')

    exclusions = policy['excludeNumbers']
    if (not isinstance(exclusions, list) or any(type(value) is not int or value < 1 for value in exclusions)
            or exclusions != sorted(set(exclusions))):
        raise ValueError('invalid standing policy exclusions')

    if (not isinstance(operation, dict) or set(operation) != OPERATION_KEYS
            or type(operation['number']) is not int or operation['number'] < 1
            or operation['kind'] != item_kind or operation['state'] != item_state
            or type(operation['draft']) is not bool or (family != 'technical-pr' and operation['draft'])
            or operation['number'] in exclusions
            or (item_kind == 'pull-request' and operation['number'] in QUARANTINED_PR_NUMBERS | {3690})):
        raise ValueError('item is outside standing policy scope')
    additions = operation['additions']
    if (not isinstance(additions, list) or not 1 <= len(additions) <= limit
            or any(not isinstance(name, str) or name not in labels for name in additions)
            or additions != sorted(set(additions))):
        raise ValueError('addition set is outside standing policy scope')
    return dict(zip(WINDOWS, limits))
