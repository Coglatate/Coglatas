#!/usr/bin/env python3
"""Bind one review-attention mutation to a retained, fresh write-ahead intent."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import request_attention_canary as requests
import thread_attention_canary as threads
from review_batch_item import UNCERTAIN_ATTENTION_PRS, active

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = ROOT / '.github/labels/registry.json'
MAX_AGE = timedelta(minutes=5)
MODULES = {'threads': threads, 'requests': requests}
UNCERTAIN_ATTENTION_PRS = frozenset({1399, 2596, 3647})


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                     ensure_ascii=False, allow_nan=False).encode('utf-8')).hexdigest()


def normalized(value):
    return json.loads(json.dumps(value, sort_keys=True, allow_nan=False))


def validate_canary_head(intent, expected_head, kind):
    if not isinstance(expected_head, str) or not re.fullmatch(r'[0-9a-f]{40}', expected_head):
        raise ValueError('approved PR head is invalid')
    candidate = intent.get('candidate') if isinstance(intent, dict) else None
    if (kind not in MODULES or not isinstance(candidate, dict) or candidate.get('kind') != kind
            or candidate.get('action') != 'add' or not isinstance(candidate.get('snapshot'), dict)
            or candidate['snapshot'].get('head') != expected_head):
        raise ValueError('intent differs from approved additive PR head or kind')


def context(env):
    sha, run_id, attempt = env.get('GITHUB_SHA', ''), env.get('GITHUB_RUN_ID', ''), env.get('GITHUB_RUN_ATTEMPT', '')
    if (env.get('GITHUB_REPOSITORY') != threads.REPO or not re.fullmatch(r'[0-9a-f]{40}', sha)
            or not re.fullmatch(r'[1-9][0-9]*', run_id) or not re.fullmatch(r'[1-9][0-9]*', attempt)):
        raise ValueError('trusted workflow context is incomplete')
    if attempt != '1':
        raise ValueError('rerun may follow an uncertain write; inspect retained intent and live state before a new run')
    return {'repository': threads.REPO, 'repositoryId': threads.REPO_ID, 'revision': sha,
            'runId': run_id, 'runAttempt': attempt}


def check_revision(api, sha):
    try:
        local = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], capture_output=True,
                               text=True, check=True, timeout=30).stdout.strip()
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError('checked-out revision is unavailable') from error
    remote = api.request([f'repos/{threads.REPO}/commits/main'])
    if local != sha or not isinstance(remote, dict) or remote.get('sha') != sha:
        raise ValueError('trusted main revision changed')


def make_api(kind):
    return threads.GitHub() if kind == 'threads' else requests.RequestAPI()


def plan(number, registry, env, *, kinds=('threads', 'requests'), apis=None, now=None):
    if type(number) is not int or number <= 0 or not kinds or any(kind not in MODULES for kind in kinds):
        raise ValueError('invalid PR number or attention selection')
    ctx = context(env)
    apis = apis or {kind: make_api(kind) for kind in kinds}
    candidate, active_count = None, 0
    for kind in kinds:
        module, api = MODULES[kind], apis[kind]
        if not active(registry, module.LABEL):
            continue
        active_count += 1
        snap = normalized(module.snapshot(api, number))
        labels = threads.names(api.labels(number))
        if any(name.casefold() == module.LABEL.casefold() and name != module.LABEL for name in labels):
            raise ValueError('case-variant attention label conflict')
        needed = (any(not resolved for _, resolved in snap['threads']) if kind == 'threads'
                  else bool(snap['requests']))
        entry = next(entry for entry in registry['labels'] if entry['name'] == module.LABEL)
        action = ('add' if needed and module.LABEL not in labels else
                  'remove' if not needed and module.LABEL in labels
                  and entry.get('removalPolicy') == 'exclusive-automation' else None)
        if action:
            candidate = {'kind': kind, 'label': module.LABEL, 'action': action,
                         'snapshot': snap, 'beforeLabels': labels}
            break
    if not active_count:
        raise ValueError('no selected attention labels have active ownership')
    result = {**ctx, 'number': number, 'registrySha256': digest(registry),
              'createdAtUtc': (now or datetime.now(timezone.utc)).isoformat(), 'candidate': candidate}
    result['intentSha256'] = digest(result)
    return result


def validate_intent(intent, registry, env, now=None):
    if not isinstance(intent, dict) or intent.get('intentSha256') != digest(
            {key: value for key, value in intent.items() if key != 'intentSha256'}):
        raise ValueError('intent fingerprint mismatch')
    if any(intent.get(key) != value for key, value in context(env).items()):
        raise ValueError('intent does not belong to this run and revision')
    if intent.get('registrySha256') != digest(registry):
        raise ValueError('registry changed after intent')
    try:
        created = datetime.fromisoformat(intent['createdAtUtc'])
        age = (now or datetime.now(timezone.utc)) - created
        if created.tzinfo is None or age < timedelta(0) or age > MAX_AGE:
            raise ValueError('intent is stale or from the future')
    except (KeyError, TypeError, OverflowError) as error:
        raise ValueError('intent timestamp is invalid') from error
    if type(intent.get('number')) is not int or intent['number'] <= 0:
        raise ValueError('invalid intent PR number')


def apply(intent, registry, env, emit, *, api=None, revision_check=check_revision, registry_loader=None, now=None):
    validate_intent(intent, registry, env, now)
    candidate = intent.get('candidate')
    if candidate is None:
        return {'status': 'unchanged', 'number': intent['number']}
    if intent['number'] in UNCERTAIN_ATTENTION_PRS:
        raise ValueError('attention write quarantined pending reconciliation of a prior uncertain outcome')
    if not isinstance(candidate, dict) or candidate.get('kind') not in MODULES:
        raise ValueError('invalid candidate')
    kind = candidate['kind']
    module = MODULES[kind]
    if candidate.get('label') != module.LABEL or candidate.get('action') not in ('add', 'remove'):
        raise ValueError('invalid intended operation')
    if not active(registry, module.LABEL):
        raise ValueError('attention ownership is inactive')
    api = api or make_api(kind)
    revision_check(api, intent['revision'])
    attempted = False
    def checked_emit(entry):
        nonlocal attempted
        if entry.get('event') == 'before-write':
            if attempted:
                raise ValueError('intent permits only one write')
            expected_delta = ('intendedAdditions' if candidate['action'] == 'add' else 'intendedRemovals')
            if (entry.get(expected_delta) != [module.LABEL] or entry.get('beforeLabels') != candidate['beforeLabels']
                    or entry.get('number') != intent['number'] or entry.get('runId') != intent['runId']
                    or entry.get('nodeId') != candidate['snapshot']['id']
                    or entry.get('head') != candidate['snapshot']['head']
                    or entry.get('registrySha256') != intent['registrySha256']
                    or normalized(module.snapshot(api, intent['number'])) != candidate['snapshot']
                    or threads.names(api.labels(intent['number'])) != candidate['beforeLabels']):
                raise ValueError('fresh write preconditions differ from retained intent')
            if registry_loader is not None and digest(registry_loader()) != intent['registrySha256']:
                raise ValueError('checked-out registry changed before write')
            validate_intent(intent, registry, env, now)
            revision_check(api, intent['revision'])
            attempted = True
        emit(entry)
    result = module.run(api, intent['number'], registry, True, checked_emit)
    if not attempted:
        raise ValueError('current evidence no longer matches retained intent')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--number', required=True)
    parser.add_argument('--kind', choices=('threads', 'requests', 'either'), default='either')
    parser.add_argument('--intent-file', type=Path, required=True)
    parser.add_argument('--expected-head', help='approved head for scoped additive canary')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        if not re.fullmatch(r'[1-9][0-9]{0,8}', args.number):
            raise ValueError('invalid PR number')
        registry = json.loads(REGISTRY.read_text(encoding='utf-8'))
        if args.apply:
            intent = json.loads(args.intent_file.read_text(encoding='utf-8'))
            if intent.get('number') != int(args.number):
                raise ValueError('intent PR number differs')
            if args.expected_head is not None:
                validate_canary_head(intent, args.expected_head, args.kind)
            result = apply(intent, registry, os.environ, lambda value: print(json.dumps(value, sort_keys=True), flush=True),
                           registry_loader=lambda: json.loads(REGISTRY.read_text(encoding='utf-8')))
        else:
            kinds = ('threads', 'requests') if args.kind == 'either' else (args.kind,)
            result = plan(int(args.number), registry, os.environ, kinds=kinds)
            if args.expected_head is not None:
                validate_canary_head(result, args.expected_head, args.kind)
            descriptor = os.open(args.intent_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
                json.dump(result, stream, sort_keys=True)
                stream.write('\n')
                stream.flush()
                os.fsync(stream.fileno())
        if args.apply:
            print(json.dumps(result, sort_keys=True), flush=True)
        else:
            candidate = result['candidate']
            print(json.dumps({'number': result['number'], 'intentSha256': result['intentSha256'],
                              'candidate': None if candidate is None else
                              {'kind': candidate['kind'], 'action': candidate['action']}}, sort_keys=True), flush=True)
        return 0
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'review durable intent stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
