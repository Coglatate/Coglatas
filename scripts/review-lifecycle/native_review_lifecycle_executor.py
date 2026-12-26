"""Gated additive lifecycle executor and read-only qualification.

Only read-only qualification is available from the CLI. An executor caller
owns the durable uncertainty fence and must hold it after any attempted write.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
from copy import deepcopy
from pathlib import Path
from urllib.parse import quote

import native_review_decision as native
from thread_attention_canary import GitHub, REPO, names

OWNER = 'native-review-lifecycle'
ROOT = Path(__file__).resolve().parents[2]


def registry_digest(registry):
    return hashlib.sha256(json.dumps(registry, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


def trusted_revision(expected_main, expected_registry):
    local = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True, text=True, check=True, timeout=30).stdout.strip()
    dirty = subprocess.run(['git', 'status', '--porcelain=v1', '--untracked-files=all'], cwd=ROOT, capture_output=True, text=True, check=True, timeout=30).stdout
    remote = subprocess.run(['gh', 'api', f'repos/{REPO}/git/ref/heads/main'], capture_output=True, text=True, check=True, timeout=30)
    actual = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
    if dirty or local != expected_main or json.loads(remote.stdout)['object']['sha'] != expected_main or registry_digest(actual) != expected_registry:
        raise ValueError('trusted main or registry changed')


class ReadOnlyAPI(GitHub):
    def snapshot(self, number):
        return native.read_snapshot(number)

    def definition(self, label):
        return self.request([f'repos/{REPO}/labels/{quote(label, safe="")}'])


class LiveAPI(ReadOnlyAPI):
    def add(self, number, label):
        self.request(['--method', 'POST', f'repos/{REPO}/issues/{number}/labels', '--input', '-'],
                     payload=json.dumps({'labels': [label]}), attempts=1)


def qualify(number, registry, api, expected_main, revision_guard=trusted_revision):
    """Check native evidence and registry eligibility without preparing intent."""
    return _evaluate(number, registry, api, None, True, expected_main, revision_guard, qualification=True)


def execute(number, registry, api, ledger, enabled=False, expected_main=None, revision_guard=trusted_revision):
    return _evaluate(number, registry, api, ledger, enabled, expected_main, revision_guard)


def _evaluate(number, registry, api, ledger, enabled, expected_main, revision_guard, qualification=False):
    if type(number) is not int or number <= 0 or type(enabled) is not bool:
        raise ValueError('invalid number or gate')
    registry = deepcopy(registry)
    first = deepcopy(api.snapshot(number))
    proposal = native.project(first, deepcopy(api.snapshot(number)))
    label = proposal['proposedLabel']
    if label is None:
        return {'status': proposal['status']}
    before = names(api.labels(number))
    review_labels = [item for item in before if re.match(r'^\s*review\s*:', item, re.IGNORECASE)]
    if label in before and len(review_labels) == 1:
        return {'status': 'unchanged', 'label': label}
    if review_labels:
        return {'status': 'manual-conflict', 'label': label}
    if not enabled:
        return {'status': 'disabled', 'label': label}
    if not isinstance(expected_main, str) or not re.fullmatch(r'[0-9a-f]{40}', expected_main):
        raise ValueError('a pinned trusted main revision is required')
    digest = registry_digest(registry)
    revision_guard(expected_main, digest)
    entries = [entry for entry in registry['labels'] if entry.get('name') == label]
    if registry.get('status') != 'active' or len(entries) != 1:
        raise ValueError('lifecycle registry entry unavailable')
    entry = entries[0]
    policy = registry['namespacePolicies'][entry['namespace']]
    if (entry.get('namespace') != 'review' or entry.get('lifecycle') != 'active' or entry.get('automationOwner') != OWNER
            or policy.get('protected') is not False or policy.get('autoAssignable') is not True
            or 'pull-request' not in policy.get('appliesTo', [])):
        raise ValueError('lifecycle ownership is not active')
    definition = deepcopy(api.definition(label))
    if (definition.get('name') != label or definition.get('description') != entry.get('description')
            or str(definition.get('color', '')).upper() != policy['color'].upper()):
        raise ValueError('live label metadata differs from registry')
    if api.snapshot(number) != first or names(api.labels(number)) != before:
        raise ValueError('evidence or labels changed before intent')
    if qualification:
        revision_guard(expected_main, digest)
        return {'status': 'eligible-at-read', 'label': label, 'mainSha': expected_main,
                'registrySha256': digest}
    intent = {'number': number, 'head': first['headRefOid'], 'decision': first['reviewDecision'],
              'beforeLabels': before, 'add': label, 'registrySha256': digest, 'mainSha': expected_main}
    # This callback must atomically retain the intent and fence the PR before returning.
    # Failures or interruption after this point require explicit recovery; no retry here.
    intent_hash = registry_digest(intent)
    try:
        receipt = ledger.prepare(deepcopy(intent))
        if receipt != {'status': 'durable-fenced', 'intentSha256': intent_hash, 'number': number}:
            raise RuntimeError('durable intent and fence were not acknowledged')
        revision_guard(expected_main, digest)
        if (registry_digest(registry) != digest or api.definition(label) != definition
                or api.snapshot(number) != first or names(api.labels(number)) != before):
            raise RuntimeError('evidence changed after durable intent')
        api.add(number, label)
        after_snapshot = deepcopy(api.snapshot(number))
        after = names(api.labels(number))
        if (any(after_snapshot[key] != first[key] for key in ('number', 'state', 'isDraft', 'headRefOid', 'reviewDecision'))
                or set(after) != set(before) | {label}):
            raise RuntimeError('postcondition drift')
        # The host must durably retain the postcondition and ownership evidence
        # before reporting success. A missing or mismatched acknowledgment is
        # uncertain even when the label was observed in the preceding read.
        after_hash = registry_digest(after)
        completion = ledger.complete(deepcopy(intent), deepcopy(after))
        if completion != {'status': 'durable-complete', 'intentSha256': intent_hash,
                          'afterSha256': after_hash, 'number': number}:
            raise RuntimeError('durable completion was not acknowledged')
    except Exception:
        # The fence remains active even if writing the uncertainty record fails.
        try:
            ledger.uncertain(deepcopy(intent))
        except Exception:
            pass
        raise
    return {'status': 'write-observed', 'label': label}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('number', type=int)
    parser.add_argument('--expected-main', required=True)
    args = parser.parse_args()
    if not re.fullmatch(r'[0-9a-f]{40}', args.expected_main):
        parser.error('--expected-main requires a full commit SHA')
    if not os.environ.get('GH_TOKEN') or os.environ.get('GH_HOST', 'github.com') != 'github.com':
        parser.error('an explicit GH_TOKEN for github.com is required')
    os.environ['GH_HOST'] = 'github.com'
    os.environ['GH_PROMPT_DISABLED'] = '1'
    registry = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
    trusted_revision(args.expected_main, registry_digest(registry))
    result = qualify(args.number, registry, ReadOnlyAPI(), args.expected_main)
    report = {'repositoryId': native.REPOSITORY_ID, 'pullRequest': args.number, 'result': result}
    print(json.dumps(report, sort_keys=True))


if __name__ == '__main__':
    main()
