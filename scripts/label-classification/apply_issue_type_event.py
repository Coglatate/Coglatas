#!/usr/bin/env python3
"""Reconcile a single trusted issues.typed/untyped event under active policy.

The checked-in policy denies every write. A future reviewed main revision must
activate policy and registry ownership before the workflow can plan or apply.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path

from apply_issue_type import GitHub, REPO, REPO_ID, ROOT, definition_allowed, digest, gh, snapshot
from classify_issue_type import classify_issue_type
from issue_type_event_policy import authorizes

WORKFLOW = '.github/workflows/issue-type-event.yml'
POLICY = Path(__file__).with_name('issue_type_event_policy.json')


def event_age(updated, now):
    age = now - datetime.strptime(updated, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    if age < timedelta(0) or age > timedelta(minutes=10):
        raise ValueError('stale or future event')


class EventGitHub(GitHub):
    def run(self, run_id):
        return gh([f'repos/{REPO}/actions/runs/{run_id}'])

    def workflow(self):
        return gh([f'repos/{REPO}/actions/workflows/issue-type-event.yml'])


def context(api, event, env, revision, now):
    if (env.get('GITHUB_ACTIONS') != 'true' or env.get('GITHUB_EVENT_NAME') != 'issues'
            or env.get('GITHUB_REPOSITORY') != REPO or env.get('GITHUB_REF') != 'refs/heads/main'
            or env.get('GITHUB_SHA') != revision
            or env.get('GITHUB_WORKFLOW_REF') != f'{REPO}/{WORKFLOW}@refs/heads/main'
            or not re.fullmatch(r'[0-9a-f]{40}', revision)
            or not re.fullmatch(r'[1-9][0-9]*', env.get('GITHUB_RUN_ID', ''))
            # An earlier attempt may have posted before interruption. Require
            # manual reconciliation; a rerun must not issue a second POST.
            or env.get('GITHUB_RUN_ATTEMPT') != '1'):
        raise ValueError('untrusted workflow context')
    if not isinstance(event, dict) or event.get('action') not in ('typed', 'untyped'):
        raise ValueError('unsupported event')
    try:
        repo, issue = event['repository'], event['issue']
        number, node, updated = issue['number'], issue['node_id'], issue['updated_at']
        if (repo['id'] != REPO_ID or repo['full_name'] != REPO or type(number) is not int or number <= 0
                or not isinstance(node, str) or not node or issue['state'] != 'open'
                or 'pull_request' in issue):
            raise ValueError('invalid event identity')
        event_age(updated, now)
        run, workflow = api.run(env['GITHUB_RUN_ID']), api.workflow()
        if (type(workflow['id']) is not int or run['id'] != int(env['GITHUB_RUN_ID'])
                or run['workflow_id'] != workflow['id'] or workflow['path'] != WORKFLOW
                or run['event'] != 'issues' or run['head_sha'] != revision
                or run['run_attempt'] != int(env['GITHUB_RUN_ATTEMPT'])
                or run['repository']['id'] != REPO_ID or run['head_repository']['id'] != REPO_ID
                or run['status'] != 'in_progress'):
            raise ValueError('workflow run identity is not verified')
        return {'number': number, 'id': node, 'updatedAt': updated, 'action': event['action'],
                'runId': env['GITHUB_RUN_ID'], 'runAttempt': env['GITHUB_RUN_ATTEMPT']}
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError('invalid event or workflow evidence') from error


def prepare(api, registry, policy, event, env, revision, now):
    if not authorizes(policy):
        return {'status': 'disabled'}
    identity = context(api, event, env, revision, now)
    if api.main_revision() != revision:
        raise ValueError('main advanced')
    before = snapshot(api, identity['number'])
    if before['id'] != identity['id'] or before['updatedAt'] != identity['updatedAt']:
        raise ValueError('event and native issue evidence differ')
    # An untyped delivery is never evidence to add a type label, even if a
    # subsequent observation reports a non-null type (for example, on a race).
    if identity['action'] == 'untyped':
        return {'status': 'unchanged', 'reason': 'untyped event requires no inferred classification'}
    projection = classify_issue_type(before['nativeType'], verified=before['nativeType'] is not None,
                                     labels_complete=True, current_labels=before['labels'])
    candidate = projection['candidate']
    if not candidate:
        return {'status': 'unchanged', 'reason': projection['reason']}
    if candidate not in policy['labels']:
        raise ValueError('candidate outside approved policy')
    definition_allowed(registry, candidate)
    return {'status': 'planned', 'revision': revision, 'event': identity, 'before': before,
            'candidate': candidate, 'registrySha256': digest(registry), 'policySha256': digest(policy)}


def validate_canary_scope(intent, env):
    number = env.get('ISSUE_TYPE_CANARY_TARGET_NUMBER', '')
    expected = env.get('ISSUE_TYPE_CANARY_EXPECTED_NATIVE_TYPE', '')
    if (not isinstance(number, str) or not re.fullmatch(r'[1-9][0-9]*', number) or expected not in ('Bug', 'Feature')
            or intent['event']['action'] != 'typed' or str(intent['event']['number']) != number
            or intent['before']['nativeType'] != expected
            or intent['candidate'] != {'Bug': 'type: bug', 'Feature': 'type: feature'}[expected]):
        raise ValueError('intent does not match the approved issue and native type')


def apply(api, registry, policy, event, env, revision, intent, now, emit, *, clock=None):
    if not callable(emit):
        raise ValueError('result receipt sink required')
    if clock is None:
        clock = lambda: datetime.now(timezone.utc)
    current = prepare(api, registry, policy, event, env, revision, now)
    if current.get('status') != 'planned' or current != intent:
        raise ValueError('durable intent no longer matches current evidence')
    validate_canary_scope(intent, env)
    entry, namespace = definition_allowed(registry, intent['candidate'])
    label = deepcopy(api.definition(intent['candidate']))
    if (not isinstance(label, dict) or label.get('name') != intent['candidate']
            or not isinstance(label.get('color'), str) or label['color'].upper() != namespace['color'].upper()
            or label.get('description') != entry['description']):
        raise ValueError('live label metadata differs from registry')
    if snapshot(api, intent['event']['number']) != intent['before'] or api.main_revision() != revision:
        raise ValueError('issue or revision changed after durable intent')
    emit({'event': 'write-started', 'intentSha256': digest(intent), 'before': deepcopy(intent['before']),
          'add': [intent['candidate']]})
    # The sink can block, and evidence may change while retaining the intent.
    # Revalidate before POST; GitHub does not provide an atomic compare-and-add.
    context(api, event, env, revision, clock())
    validate_canary_scope(intent, env)
    if (snapshot(api, intent['event']['number']) != intent['before'] or api.main_revision() != revision
            or api.definition(intent['candidate']) != label):
        raise ValueError('issue, revision, or label changed after write intent')
    event_age(intent['event']['updatedAt'], clock())
    try:
        api.add(intent['event']['number'], intent['candidate'])
        after = snapshot(api, intent['event']['number'])
    except (RuntimeError, ValueError, OSError, KeyError):
        emit({'event': 'write-outcome-uncertain', 'intentSha256': digest(intent)})
        return {'status': 'write-outcome-uncertain'}
    before = intent['before']
    if (after['id'] != before['id'] or after['nativeType'] != before['nativeType']
            or set(after['labels']) != set(before['labels']) | {intent['candidate']}):
        emit({'event': 'postcondition-drift', 'after': after})
        return {'status': 'postcondition-drift'}
    emit({'event': 'applied-and-verified', 'after': after})
    return {'status': 'applied-and-verified'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--event', type=Path, required=True)
    parser.add_argument('--intent', type=Path, required=True)
    parser.add_argument('--intent-sha256')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        revision = os.environ.get('GITHUB_SHA', '')
        local = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True,
                               text=True, timeout=30, check=True).stdout.strip()
        if local != revision:
            raise ValueError('checkout revision mismatch')
        policy = json.loads(POLICY.read_text(encoding='utf-8'))
        registry = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
        event = json.loads(args.event.read_text(encoding='utf-8'))
        now = datetime.now(timezone.utc)
        if not args.apply:
            result = prepare(EventGitHub(), registry, policy, event, os.environ, revision, now)
            args.intent.write_text(json.dumps(result, sort_keys=True), encoding='utf-8')
        else:
            data = args.intent.read_bytes()
            if not args.intent_sha256 or hashlib.sha256(data).hexdigest() != args.intent_sha256:
                raise ValueError('downloaded durable intent digest mismatch')
            intent = json.loads(data)
            result = apply(EventGitHub(), registry, policy, event, os.environ, revision, intent, now,
                           lambda record: print(json.dumps(record, sort_keys=True), flush=True))
        print(json.dumps(result, sort_keys=True), flush=True)
        return 1 if result.get('status') in ('write-outcome-uncertain', 'postcondition-drift') else 0
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
        print(f'issue type event stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
