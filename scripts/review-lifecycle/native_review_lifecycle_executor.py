"""Gated additive lifecycle executor for a future trusted durable worker.

No CLI or workflow invokes this module. The caller owns the durable uncertainty
fence and must not release it after any attempted write without recovery.
"""
import hashlib
import json
from urllib.parse import quote

import native_review_decision as native
from thread_attention_canary import GitHub, REPO, names

OWNER = 'native-review-lifecycle'


class LiveAPI(GitHub):
    def snapshot(self, number):
        return native.read_snapshot(number)

    def definition(self, label):
        return self.request([f'repos/{REPO}/labels/{quote(label, safe="")}'])

    def add(self, number, label):
        self.request(['--method', 'POST', f'repos/{REPO}/issues/{number}/labels', '--input', '-'],
                     payload=json.dumps({'labels': [label]}), attempts=1)

def execute(number, registry, api, ledger, enabled=False):
    if type(number) is not int or number <= 0 or type(enabled) is not bool:
        raise ValueError('invalid number or gate')
    first = api.snapshot(number)
    proposal = native.project(first, api.snapshot(number))
    label = proposal['proposedLabel']
    if label is None:
        return {'status': proposal['status']}
    before = names(api.labels(number))
    review_labels = [item for item in before if item.strip().casefold().startswith('review:')]
    if label in before and len(review_labels) == 1:
        return {'status': 'unchanged', 'label': label}
    if review_labels:
        return {'status': 'manual-conflict', 'label': label}
    if not enabled:
        return {'status': 'disabled', 'label': label}
    entries = [entry for entry in registry['labels'] if entry.get('name') == label]
    if registry.get('status') != 'active' or len(entries) != 1:
        raise ValueError('lifecycle registry entry unavailable')
    entry = entries[0]
    policy = registry['namespacePolicies'][entry['namespace']]
    if (entry.get('namespace') != 'review' or entry.get('lifecycle') != 'active' or entry.get('automationOwner') != OWNER
            or policy.get('protected') is not False or policy.get('autoAssignable') is not True
            or 'pull-request' not in policy.get('appliesTo', [])):
        raise ValueError('lifecycle ownership is not active')
    definition = api.definition(label)
    if (definition.get('name') != label or definition.get('description') != entry.get('description')
            or str(definition.get('color', '')).upper() != policy['color'].upper()):
        raise ValueError('live label metadata differs from registry')
    if api.snapshot(number) != first or names(api.labels(number)) != before:
        raise ValueError('evidence or labels changed before intent')
    digest = hashlib.sha256(json.dumps(registry, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
    intent = {'number': number, 'head': first['headRefOid'], 'decision': first['reviewDecision'],
              'beforeLabels': before, 'add': label, 'registrySha256': digest}
    # This callback must atomically retain the intent and fence the PR before returning.
    # Failures or interruption after this point require explicit recovery; no retry here.
    ledger.prepare(intent)
    try:
        if api.snapshot(number) != first or names(api.labels(number)) != before:
            raise RuntimeError('evidence changed after durable intent')
        api.add(number, label)
        after_snapshot = api.snapshot(number)
        after = names(api.labels(number))
        if (any(after_snapshot[key] != first[key] for key in ('number', 'state', 'isDraft', 'headRefOid', 'reviewDecision'))
                or set(after) != set(before) | {label}):
            raise RuntimeError('postcondition drift')
        ledger.complete(intent, after)
    except Exception:
        # The fence remains active even if writing the uncertainty record fails.
        try:
            ledger.uncertain(intent)
        except Exception:
            pass
        raise
    return {'status': 'write-observed', 'label': label}



