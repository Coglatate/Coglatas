"""Validate a proposed Issue Type event policy; never grant write authority.

This contract documents prerequisites only. Trusted event authentication and
durable receipt verification must be implemented independently before a future
reviewed policy can authorize writes. No caller assertion can enable it here.
"""
import json
from pathlib import Path

PATH = Path(__file__).with_name('issue_type_event_policy.json')
EXPECTED = {
    'version': 1, 'status': 'proposed', 'enabled': False,
    'repository': 'Coglatate/Coglatas', 'repositoryId': 1261244608,
    'event': 'issues', 'actions': ['typed', 'untyped'],
    'labels': ['type: bug', 'type: feature'],
    'requirements': ['trusted-event-identity', 'current-main-revision', 'fresh-native-evidence',
                     'durable-write-intent', 'active-registry-ownership', 'targeted-addition-only'],
}


def validate(policy):
    if (not isinstance(policy, dict) or
            json.dumps(policy, sort_keys=True, separators=(',', ':')) !=
            json.dumps(EXPECTED, sort_keys=True, separators=(',', ':'))):
        raise ValueError('unreviewed or malformed proposed event policy')
    return False  # Proposed policy never grants production write authority.


def authorizes(policy):
    """Accept only the exact approved active form; the checked-in form denies."""
    active = dict(EXPECTED, status='active', enabled=True)
    canonical = lambda value: json.dumps(value, sort_keys=True, separators=(',', ':'))
    if not isinstance(policy, dict):
        raise ValueError('invalid event policy')
    if canonical(policy) == canonical(EXPECTED):
        return False
    if canonical(policy) != canonical(active):
        raise ValueError('unreviewed or malformed active event policy')
    return True


def load():
    policy = json.loads(PATH.read_text(encoding='utf-8'))
    validate(policy)
    return policy
