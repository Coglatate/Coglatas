"""Compare proposal pre-state with supplied item evidence without mutations."""
import re
from datetime import datetime


def prestate(item):
    if not isinstance(item, dict) or type(item.get('number')) is not int or item['number'] <= 0:
        raise ValueError('invalid item number')
    if item.get('state') not in ('open', 'closed') or not isinstance(item.get('labels'), list):
        raise ValueError('invalid item state or labels')
    names = []
    for label in item['labels']:
        if not isinstance(label, dict) or not isinstance(label.get('name'), str) or not label['name']:
            raise ValueError('invalid label evidence')
        names.append(label['name'])
    if len({name.casefold() for name in names}) != len(names):
        raise ValueError('duplicate label evidence')
    node = item.get('node_id')
    updated = item.get('updated_at')
    node_valid = isinstance(node, str) and bool(node.strip()) and node == node.strip()
    time_valid = isinstance(updated, str) and bool(re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', updated))
    if time_valid:
        try:
            datetime.strptime(updated, '%Y-%m-%dT%H:%M:%SZ')
        except ValueError:
            time_valid = False
    return {'number': item['number'], 'kind': 'pull-request' if 'pull_request' in item else 'issue',
            'state': item['state'], 'nodeId': node if node_valid else None,
            'updatedAt': updated if time_valid else None, 'labels': sorted(names),
            'evidenceComplete': node_valid and time_valid}


def compare(expected, current_item):
    """Compare supplied evidence; a match is not an authorization or lock."""
    current = prestate(current_item)
    if not isinstance(expected, dict):
        raise ValueError('invalid expected pre-state')
    required = {'number', 'kind', 'state', 'nodeId', 'updatedAt', 'labels', 'evidenceComplete'}
    if set(expected) != required or type(expected.get('evidenceComplete')) is not bool:
        raise ValueError('invalid expected pre-state')
    reasons = []
    if expected['evidenceComplete'] is not True or not current['evidenceComplete']:
        reasons.append('identity-or-timestamp-evidence-incomplete')
    for field, reason in [('number', 'number-changed'), ('kind', 'item-kind-changed'),
                          ('state', 'lifecycle-state-changed'), ('nodeId', 'identity-changed'),
                          ('updatedAt', 'updated-at-changed'), ('labels', 'labels-changed')]:
        if expected[field] != current[field]:
            reasons.append(reason)
    return {'evidenceMatches': not reasons, 'reasons': reasons,
            'limitations': ['The caller must independently obtain fresh authoritative evidence.',
                            'A match is not approval, a lock, or an atomic mutation precondition.',
                            'Changes can occur after a read or within timestamp precision.']}
