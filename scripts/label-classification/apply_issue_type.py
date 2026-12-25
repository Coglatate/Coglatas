#!/usr/bin/env python3
"""Apply one reviewed native Issue Type classification using guarded additive writes.

This is an operator entry point, not an event authenticator. Only run from a
reviewed main checkout; an event workflow needs its own authenticated bridge.
Current production registry entries are proposed and have no owner, so apply
is disabled until a separately reviewed policy enables the exact label.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

from classify_issue_type import classify_issue_type

REPO = 'Coglatate/Coglatas'
REPO_ID = 1261244608
ROOT = Path(__file__).resolve().parents[2]
QUERY = '''query($number:Int!) {
  rateLimit { remaining }
  repository(owner:"Coglatate",name:"Coglatas") {
    databaseId nameWithOwner issue(number:$number) {
      id number state updatedAt issueType { name }
      labels(first:100) { totalCount nodes { name } pageInfo { hasNextPage } }
    }
  }
}'''


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                     ensure_ascii=False, allow_nan=False).encode()).hexdigest()


def gh(args, payload=None):
    try:
        result = subprocess.run(['gh', 'api', *args], input=payload, text=True, encoding='utf-8',
                                capture_output=True, timeout=30, check=False)
        if result.returncode:
            raise RuntimeError('GitHub API request failed; write outcome may be unknown')
        return json.loads(result.stdout)
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
        raise RuntimeError('GitHub API request failed; write outcome may be unknown') from error


class GitHub:
    def main_revision(self):
        return gh([f'repos/{REPO}/git/ref/heads/main'])['object']['sha']

    def observe(self, number):
        return gh(['graphql', '-f', 'query='+QUERY, '-F', 'number='+str(number)])

    def definition(self, name):
        return gh([f'repos/{REPO}/labels/{quote(name, safe="")}'])

    def add(self, number, name):
        return gh(['--method', 'POST', f'repos/{REPO}/issues/{number}/labels', '--input', '-'],
                  json.dumps({'labels': [name]}))


def snapshot(api, number):
    response = api.observe(number)
    if not isinstance(response, dict) or response.get('errors'):
        raise ValueError('partial native issue evidence')
    try:
        data = response['data']
        repo, rate = data['repository'], data['rateLimit']['remaining']
        issue = repo['issue']
        labels = issue['labels']
        nodes = labels['nodes']
        if (repo['databaseId'] != REPO_ID or repo['nameWithOwner'] != REPO
                or type(rate) is not int or rate < 20 or issue['number'] != number
                or issue['state'] != 'OPEN' or not isinstance(issue['id'], str) or not issue['id']
                or not isinstance(issue['updatedAt'], str) or not issue['updatedAt']
                or not isinstance(nodes, list) or type(labels['totalCount']) is not int
                or type(labels['pageInfo']['hasNextPage']) is not bool
                or labels['pageInfo']['hasNextPage'] or labels['totalCount'] != len(nodes)):
            raise ValueError('repository, issue, pagination, or rate evidence incomplete')
        names = [node['name'] for node in nodes]
        if (any(not isinstance(name, str) or not name for name in names)
                or len({name.casefold() for name in names}) != len(names)):
            raise ValueError('invalid or duplicate label evidence')
        native = issue['issueType']
        if native is not None and (not isinstance(native, dict) or not isinstance(native.get('name'), str)):
            raise ValueError('invalid native type evidence')
        return {'number': number, 'id': issue['id'], 'state': issue['state'], 'updatedAt': issue['updatedAt'],
                'nativeType': native['name'] if native else None, 'labels': sorted(names)}
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError('missing native issue evidence') from error


def definition_allowed(registry, candidate):
    entries = [entry for entry in registry['labels'] if entry.get('name') == candidate]
    if len(entries) != 1:
        raise ValueError('missing or duplicate canonical definition')
    entry = entries[0]
    policy = registry['namespacePolicies'][entry['namespace']]
    if (candidate not in ('type: bug', 'type: feature')
            or registry.get('status') != 'active' or entry.get('lifecycle') != 'active'
            or entry.get('automationOwner') != 'issue-type-classifier' or entry['namespace'] != 'type'
            or policy.get('protected') is not False or policy.get('autoAssignable') is not False
            or 'issue' not in policy.get('appliesTo', [])):
        raise ValueError('native issue type ownership is not approved')
    return entry, policy


def plan(api, registry, number, revision, now):
    if type(number) is not int or number < 1 or not re.fullmatch(r'[0-9a-f]{40}', revision):
        raise ValueError('invalid issue number or reviewed revision')
    if api.main_revision() != revision:
        raise ValueError('reviewed revision is not current main')
    observed = snapshot(api, number)
    classification = classify_issue_type(observed['nativeType'], verified=observed['nativeType'] is not None,
                                         labels_complete=True, current_labels=observed['labels'])
    candidate = classification['candidate']
    if candidate is not None:
        definition_allowed(registry, candidate)
    value = {'repository': REPO, 'repositoryId': REPO_ID, 'revision': revision,
             'registrySha256': digest(registry), 'createdAt': now.isoformat(), 'observed': observed,
             'candidate': candidate, 'reason': classification['reason']}
    value['planSha256'] = digest(value)
    return value


def execute(api, registry, approved, approved_hash, revision, emit, now):
    if not callable(emit) or not isinstance(approved, dict):
        raise ValueError('durable write-ahead sink and approved plan required')
    body = {key: value for key, value in approved.items() if key != 'planSha256'}
    if (approved_hash != approved.get('planSha256') or digest(body) != approved_hash
            or approved.get('repository') != REPO or approved.get('repositoryId') != REPO_ID
            or approved.get('revision') != revision or approved.get('registrySha256') != digest(registry)):
        raise ValueError('approved plan, repository, revision, or registry mismatch')
    try:
        created = datetime.fromisoformat(approved['createdAt'])
        age = now - created
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError('invalid plan timestamp') from error
    if age < timedelta(0) or age > timedelta(minutes=15):
        raise ValueError('approved plan is stale or future-dated')
    before = approved['observed']
    candidate = approved['candidate']
    if candidate is None:
        return {'status': 'no-candidate'}
    entry, policy = definition_allowed(registry, candidate)
    definition = api.definition(candidate)
    if (not isinstance(definition, dict) or definition.get('name') != candidate or not isinstance(definition.get('color'), str)
            or definition['color'].upper() != policy['color'].upper()
            or definition.get('description') != entry['description']):
        raise ValueError('live label definition differs from registry')
    if snapshot(api, before['number']) != before or api.main_revision() != revision:
        raise ValueError('main or issue evidence changed before write')
    expected = classify_issue_type(before['nativeType'], verified=True, labels_complete=True,
                                   current_labels=before['labels'])
    if expected['candidate'] != candidate:
        raise ValueError('approved candidate is not supported by current evidence')
    emit({'event': 'write-started', 'planSha256': approved_hash, 'before': before, 'add': [candidate]})
    # The durable sink may block while the issue or main changes.
    if snapshot(api, before['number']) != before or api.main_revision() != revision:
        emit({'event': 'write-aborted-drift', 'planSha256': approved_hash})
        raise ValueError('main or issue evidence changed after intent')
    try:
        api.add(before['number'], candidate)  # Never retry an uncertain write.
        after = snapshot(api, before['number'])
    except (RuntimeError, ValueError, OSError, KeyError):
        emit({'event': 'write-outcome-uncertain', 'planSha256': approved_hash})
        return {'status': 'write-outcome-uncertain'}
    if (after['id'] != before['id'] or after['nativeType'] != before['nativeType']
            or set(after['labels']) != set(before['labels']) | {candidate}):
        emit({'event': 'postcondition-drift', 'planSha256': approved_hash, 'after': after})
        return {'status': 'postcondition-drift'}
    emit({'event': 'applied-and-verified', 'planSha256': approved_hash, 'after': after})
    return {'status': 'applied-and-verified'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--number', type=int, required=True)
    parser.add_argument('--revision', required=True, help='reviewed current main SHA')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--plan-file', type=Path)
    parser.add_argument('--approve-plan')
    parser.add_argument('--receipt-file', type=Path)
    args = parser.parse_args()
    try:
        registry = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
        local = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True, capture_output=True,
                               timeout=30, check=True).stdout.strip()
        if local != args.revision:
            raise ValueError('checkout does not match reviewed revision')
        dirty = subprocess.run(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=ROOT,
                               text=True, capture_output=True, timeout=30, check=True).stdout
        if dirty:
            raise ValueError('checkout contains uncommitted or untracked files')
        now = datetime.now(timezone.utc)
        if not args.apply:
            if args.plan_file or args.approve_plan or args.receipt_file:
                raise ValueError('approval and receipt arguments require apply')
            result = plan(GitHub(), registry, args.number, args.revision, now)
        else:
            if not args.plan_file or not args.approve_plan or not args.receipt_file:
                raise ValueError('apply requires plan, exact approval, and exclusive receipt')
            approved = json.loads(args.plan_file.read_text(encoding='utf-8'))
            if approved.get('observed', {}).get('number') != args.number:
                raise ValueError('plan does not match issue number')
            descriptor = os.open(args.receipt_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
                def emit(value):
                    stream.write(json.dumps(value, sort_keys=True) + '\n')
                    stream.flush()
                    os.fsync(stream.fileno())
                result = execute(GitHub(), registry, approved, args.approve_plan, args.revision, emit, now)
        print(json.dumps(result, sort_keys=True))
        return 0 if result.get('status') not in ('write-outcome-uncertain', 'postcondition-drift') else 1
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        print(f'issue type operation stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
