"""Inactive, explicitly owned lifecycle transition for a future trusted host.

This is not called by a workflow. A qualified ledger must enforce per-PR fencing,
provide independent attribution, and retain every intent and result durably.
"""
from copy import deepcopy
import re
from urllib.parse import quote

import native_review_decision as native
import native_review_lifecycle_executor as additive
from thread_attention_canary import REPO, names


class LiveAPI(additive.LiveAPI):
    def remove(self, number, label):
        self.request(['--method', 'DELETE', f'repos/{REPO}/issues/{number}/labels/{quote(label, safe="")}'], attempts=1)


def label_policy(registry, label):
    matches = [entry for entry in registry['labels'] if entry.get('name') == label]
    if len(matches) != 1:
        raise ValueError('missing or duplicate lifecycle label')
    entry = matches[0]
    if (entry.get('namespace') != 'review' or entry.get('lifecycle') != 'active'
            or entry.get('automationOwner') != additive.OWNER):
        raise ValueError('lifecycle label is not owned')
    return entry


def receipt(value, status, plan_hash, number, step):
    return value == {'status': status, 'planSha256': plan_hash, 'number': number, 'step': step}


def transition(number, registry, api, ledger, enabled=False, expected_main=None, revision_guard=additive.trusted_revision):
    if type(number) is not int or number < 1 or type(enabled) is not bool:
        raise ValueError('invalid number or gate')
    # Never retain references owned by an API adapter: later callbacks or reads
    # may mutate its internal cache in place and otherwise rewrite our baseline.
    first = deepcopy(api.snapshot(number))
    projection = native.project(first, api.snapshot(number))
    target = projection['proposedLabel']
    if target is None:
        return {'status': projection['status']}
    before = names(api.labels(number))
    review = [name for name in before if re.match(r'^\s*review\s*:', name, re.IGNORECASE)]
    if review == [target]:
        return {'status': 'unchanged'}
    if len(review) != 1 or review[0] not in ('review: approved', 'review: changes-requested',
                                             'review: required', 'review: deferred'):
        return {'status': 'manual-conflict'}
    source = review[0]
    if not enabled:
        return {'status': 'disabled'}
    if not isinstance(expected_main, str) or not re.fullmatch(r'[0-9a-f]{40}', expected_main):
        raise ValueError('pinned main revision required')
    digest = additive.registry_digest(registry)
    revision_guard(expected_main, digest)
    policy = registry['namespacePolicies']['review']
    if (registry.get('status') != 'active' or policy.get('protected') is not False
            or policy.get('autoAssignable') is not True or policy.get('manualAssignable') is not False
            or policy.get('cardinality') != 'at-most-one'
            or policy.get('transitionOwnership') != 'exclusive'
            or 'pull-request' not in policy.get('appliesTo', [])):
        raise ValueError('exclusive lifecycle ownership is not activated')
    entries = {label: label_policy(registry, label) for label in (source, target)}
    definitions = {label: deepcopy(api.definition(label)) for label in (source, target)}
    for label in (source, target):
        definition = definitions[label]
        if (definition.get('name') != label or definition.get('description') != entries[label].get('description')
                or str(definition.get('color', '')).upper() != policy['color'].upper()):
            raise ValueError('live lifecycle metadata differs from registry')
    plan = {'number': number, 'mainSha': expected_main, 'registrySha256': digest,
            'snapshot': deepcopy(first), 'beforeLabels': list(before), 'source': source, 'target': target}
    plan_hash = additive.registry_digest(plan)
    # The trusted ledger must atomically validate an immutable adoption receipt,
    # acquire an exclusive PR fence, and persist the plan before acknowledging it.
    submitted_plan = deepcopy(plan)
    try:
        acknowledgement = ledger.begin(submitted_plan, plan_hash)
        if (additive.registry_digest(submitted_plan) != plan_hash
                or not receipt(acknowledgement, 'durable-fenced-and-attributed', plan_hash, number, 'begin')):
            raise RuntimeError('durable ownership and fence not established')
    except Exception:
        # begin may have persisted a fence before raising or returning an invalid
        # acknowledgement; leave it for the host to inspect, never write.
        try:
            ledger.uncertain(plan_hash, number)
        except Exception:
            pass
        raise
    expected_labels = set(before)
    try:
        for action, label in (('add', target), ('remove', source)):
            revision_guard(expected_main, digest)
            if additive.registry_digest(registry) != digest:
                raise ValueError('registry changed')
            if any(api.definition(key) != definitions[key] for key in (source, target)):
                raise ValueError('label definition changed')
            current = deepcopy(api.snapshot(number))
            if (any(current[key] != first[key] for key in ('number', 'state', 'isDraft', 'headRefOid', 'reviewDecision'))
                    or current != api.snapshot(number) or set(names(api.labels(number))) != expected_labels):
                raise ValueError('lifecycle evidence or labels changed')
            if not receipt(ledger.step(plan_hash, number, action, 'before'), 'durable', plan_hash, number, action + ':before'):
                raise RuntimeError('step intent was not retained')
            # Recheck after durable recording, immediately before the only write.
            revision_guard(expected_main, digest)
            if (additive.registry_digest(registry) != digest or api.snapshot(number) != current
                    or set(names(api.labels(number))) != expected_labels
                    or any(api.definition(key) != definitions[key] for key in (source, target))):
                raise ValueError('evidence changed after step intent')
            getattr(api, action)(number, label)
            if action == 'add':
                expected_labels.add(label)
            else:
                expected_labels.remove(label)
            after = deepcopy(api.snapshot(number))
            if (any(after[key] != first[key] for key in ('number', 'state', 'isDraft', 'headRefOid', 'reviewDecision'))
                    or set(names(api.labels(number))) != expected_labels):
                raise RuntimeError('postcondition drift')
            if not receipt(ledger.step(plan_hash, number, action, 'after'), 'durable', plan_hash, number, action + ':after'):
                raise RuntimeError('step result was not retained')
        if not receipt(ledger.finish(plan_hash, number), 'durable-complete', plan_hash, number, 'finish'):
            raise RuntimeError('completion was not retained')
    except Exception:
        try:
            ledger.uncertain(plan_hash, number)
        except Exception:
            pass
        raise
    return {'status': 'write-observed', 'source': source, 'target': target}
