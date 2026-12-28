"""Inactive closed-PR lifecycle cleanup; requires a trusted attributed fence."""
import re
from copy import deepcopy
import native_review_lifecycle_executor as additive
import native_review_transition as transitions
from thread_attention_canary import names


def cleanup(number, registry, api, ledger, enabled=False, expected_main=None, revision_guard=additive.trusted_revision):
    if type(number) is not int or number <= 0 or type(enabled) is not bool:
        raise ValueError('invalid number or gate')
    first = deepcopy(api.snapshot(number))
    if first != api.snapshot(number):
        raise ValueError('lifecycle evidence changed')
    if first['state'] not in ('CLOSED', 'MERGED'):
        return {'status': 'active'}
    before = names(api.labels(number))
    labels = [label for label in before if re.match(r'^\s*review\s*:', label, re.IGNORECASE)]
    if not labels:
        return {'status': 'unchanged'}
    if len(labels) != 1 or labels[0] not in ('review: approved', 'review: changes-requested', 'review: required', 'review: deferred'):
        return {'status': 'manual-conflict'}
    label = labels[0]
    if not enabled:
        return {'status': 'disabled'}
    if not isinstance(expected_main, str) or not re.fullmatch(r'[0-9a-f]{40}', expected_main):
        raise ValueError('pinned main revision required')
    digest = additive.registry_digest(registry)
    revision_guard(expected_main, digest)
    policy = registry['namespacePolicies']['review']
    if (registry.get('status') != 'active' or policy.get('protected') is not False
            or policy.get('autoAssignable') is not True or policy.get('manualAssignable') is not False
            or policy.get('cardinality') != 'at-most-one' or policy.get('transitionOwnership') != 'exclusive'
            or 'pull-request' not in policy.get('appliesTo', [])):
        raise ValueError('exclusive ownership not activated')
    entry = transitions.label_policy(registry, label)
    definition = deepcopy(api.definition(label))
    if (definition.get('name') != label or definition.get('description') != entry.get('description')
            or str(definition.get('color', '')).upper() != policy['color'].upper()):
        raise ValueError('label metadata changed')
    plan = {'number': number, 'mainSha': expected_main, 'registrySha256': digest,
            'snapshot': deepcopy(first), 'beforeLabels': list(before), 'remove': label}
    plan_hash = additive.registry_digest(plan)
    submitted_plan = deepcopy(plan)
    try:
        acknowledgement = ledger.begin(submitted_plan, plan_hash)
        if (additive.registry_digest(submitted_plan) != plan_hash
                or not transitions.receipt(acknowledgement, 'durable-fenced-and-attributed', plan_hash, number, 'begin')):
            raise RuntimeError('ownership and durable fence not established')
    except Exception:
        # The ledger may have persisted a fence before failing or returning an
        # invalid acknowledgement. The host must inspect it before retrying.
        try: ledger.uncertain(plan_hash, number)
        except Exception: pass
        raise
    try:
        revision_guard(expected_main, digest)
        if (additive.registry_digest(registry) != digest or api.definition(label) != definition
                or api.snapshot(number) != first or set(names(api.labels(number))) != set(before)):
            raise ValueError('evidence changed')
        if not transitions.receipt(ledger.step(plan_hash, number, 'remove', 'before'), 'durable', plan_hash, number, 'remove:before'):
            raise RuntimeError('removal intent not retained')
        revision_guard(expected_main, digest)
        if (additive.registry_digest(registry) != digest or api.definition(label) != definition
                or api.snapshot(number) != first or set(names(api.labels(number))) != set(before)):
            raise ValueError('evidence changed after intent')
        api.remove(number, label)
        after = deepcopy(api.snapshot(number))
        if (any(after[key] != first[key] for key in ('number', 'state', 'isDraft', 'headRefOid', 'reviewDecision'))
                or set(names(api.labels(number))) != set(before) - {label}):
            raise RuntimeError('postcondition drift')
        if not transitions.receipt(ledger.step(plan_hash, number, 'remove', 'after'), 'durable', plan_hash, number, 'remove:after'):
            raise RuntimeError('removal result not retained')
        if not transitions.receipt(ledger.finish(plan_hash, number), 'durable-complete', plan_hash, number, 'finish'):
            raise RuntimeError('completion not retained')
    except Exception:
        try: ledger.uncertain(plan_hash, number)
        except Exception: pass
        raise
    return {'status': 'removal-observed', 'label': label}
