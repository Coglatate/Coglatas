#!/usr/bin/env python3
"""Reconcile one PR with bounded, independently revalidated attention adapters."""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import request_attention_canary as requests
import thread_attention_canary as threads

UNCERTAIN_ATTENTION_PRS = frozenset({1399, 2596, 3647})
ROOT = Path(__file__).resolve().parents[2]
OWNERS = {threads.LABEL: 'review-thread-attention', requests.LABEL: 'review-request-attention'}


def active(registry, label):
    entries = [entry for entry in registry['labels'] if entry.get('name') == label]
    if len(entries) != 1:
        raise ValueError('missing or duplicate registry entry')
    entry = entries[0]
    policy = registry['namespacePolicies'][entry['namespace']]
    return (registry.get('status') == 'active' and entry.get('lifecycle') == 'active'
            and entry.get('automationOwner') == OWNERS[label] and policy.get('protected') is False
            and 'pull-request' in policy.get('appliesTo', []))


def process(number, registry, apply, emit, thread_api=None, request_api=None):
    if type(number) is not int or number <= 0 or type(apply) is not bool:
        raise ValueError('invalid item or mode')
    if apply and number in UNCERTAIN_ATTENTION_PRS:
        raise ValueError('attention write quarantined pending reconciliation of a prior uncertain outcome')
    targets = [('threads', threads, thread_api or threads.GitHub()),
               ('requests', requests, request_api or requests.RequestAPI())]
    failures = 0
    for kind, module, api in targets:
        write_started = False
        def emit_item(entry):
            nonlocal write_started
            if entry.get('event') == 'before-write':
                write_started = True
            emit({'kind': kind, **entry})
        try:
            allowed = active(registry, module.LABEL)
            if apply and not allowed:
                emit({'kind': kind, 'number': number, 'status': 'skipped-inactive-registry'})
                continue
            result = module.run(api, number, registry, apply,
                                emit_item)
            emit({'kind': kind, **result})
        except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError) as error:
            failures += 1
            emit({'kind': kind, 'number': number, 'status': 'failed-requires-investigation',
                  'errorClass': type(error).__name__})
            if write_started:
                emit({'number': number, 'status': 'stopped-uncertain-write'})
                break
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--number', required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        if os.environ.get('GITHUB_REPOSITORY') != threads.REPO or not re.fullmatch(r'[1-9][0-9]{0,8}', args.number):
            raise ValueError('invalid repository or PR number')
        registry = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
        failures = process(int(args.number), registry, args.apply,
                           lambda entry: print(json.dumps(entry, sort_keys=True), flush=True))
        return 1 if failures else 0
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'review item stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
