"""Disconnected future closed-issue cleanup; caller must establish trust."""
import hashlib
import json
import re
from copy import deepcopy

REPOSITORY_ID = 1261244608


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def cleanup(number, label, policy, api, verifier, ledger, revision_guard, enabled=False):
    if type(number) is not int or number <= 0 or not isinstance(label, str) or not label:
        raise ValueError('invalid target')
    if type(enabled) is not bool:
        raise ValueError('invalid gate')
    if not enabled:
        return {'status': 'disabled'}
    policy = deepcopy(policy)
    if (not isinstance(policy, dict) or policy.get('enabled') is not True
            or policy.get('repositoryId') != REPOSITORY_ID
            or policy.get('exclusiveOwnership') is not True
            or label not in policy.get('eligibleLabels', [])
            or not re.fullmatch(r'[0-9a-f]{40}', policy.get('mainSha', ''))):
        raise ValueError('unapproved cleanup policy')
    policy_hash = digest(policy)
    revision_guard(policy['mainSha'], policy_hash)
    before = deepcopy(api.snapshot(number))
    if (not isinstance(before, dict) or before.get('repositoryId') != REPOSITORY_ID
            or before.get('number') != number or before.get('kind') != 'issue'
            or not isinstance(before.get('nodeId'), str) or not before['nodeId']
            or before.get('state') != 'closed' or before.get('complete') is not True
            or not isinstance(before.get('labels'), list)
            or any(not isinstance(x, str) or not x for x in before['labels'])
            or len(set(before['labels'])) != len(before['labels'])):
        raise ValueError('incomplete or changed issue evidence')
    if label not in before['labels']:
        return {'status': 'unchanged'}
    plan = {'number': number, 'label': label, 'snapshot': before, 'policySha256': policy_hash}
    plan_hash = digest(plan)
    # The future verifier must atomically establish per-instance exclusive
    # provenance/adoption and acquire the same durable fence as all writers.
    try:
        if verifier.acquire(deepcopy(plan), plan_hash) != {'status': 'durable-fenced-and-attributed', 'planSha256': plan_hash}:
            raise RuntimeError('ownership and fence not established')
        if ledger.intent(deepcopy(plan), plan_hash) != {'status': 'durable', 'planSha256': plan_hash}:
            raise RuntimeError('intent not retained')
        revision_guard(policy['mainSha'], policy_hash)
        if digest(policy) != policy_hash or api.snapshot(number) != before:
            raise ValueError('evidence changed after intent')
        api.remove(number, label)
        after = deepcopy(api.snapshot(number))
        expected = dict(before, labels=[x for x in before['labels'] if x != label])
        if after != expected:
            raise RuntimeError('postcondition uncertain')
        after_hash = digest(after)
        if ledger.complete(plan_hash, deepcopy(after)) != {'status': 'durable-complete', 'planSha256': plan_hash, 'afterSha256': after_hash}:
            raise RuntimeError('outcome not retained')
        if verifier.release(plan_hash) != {'status': 'released', 'planSha256': plan_hash}:
            raise RuntimeError('fence release uncertain')
    except Exception:
        try:
            ledger.uncertain(plan_hash)
        except Exception:
            pass
        raise
    return {'status': 'removal-observed', 'label': label}
