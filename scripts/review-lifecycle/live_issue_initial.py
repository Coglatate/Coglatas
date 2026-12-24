#!/usr/bin/env python3
"""Add initial triage labels to a recently opened issue using trusted code."""
import json
import hashlib
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from issue_triage import IssueEvidence, evaluate_issue

REPO = 'Coglatate/Coglatas'
REPO_ID = 1261244608
ALLOWED = {'review: required', 'review-type: triage', 'status: needs-triage'}
MAX_AGE = timedelta(hours=1)
ROOT = Path(__file__).resolve().parents[2]


class GitHub:
    def get(self, endpoint, paginated=False):
        args = ['gh', 'api'] + (['--paginate', '--slurp'] if paginated else []) + [endpoint]
        data = None
        for attempt in range(3):
            try:
                result = subprocess.run(args, text=True, encoding='utf-8', capture_output=True, timeout=60, check=False)
                if result.returncode == 0:
                    data = json.loads(result.stdout)
                    break
            except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
                pass
            if attempt < 2:
                time.sleep(2 ** attempt)
        if data is None:
            raise RuntimeError('GitHub read failed after bounded retries')
        if paginated:
            if not isinstance(data, list) or any(not isinstance(page, list) for page in data):
                raise ValueError('invalid paginated response')
            return [entry for page in data for entry in page]
        return data

    def add(self, number, labels):
        result = subprocess.run(['gh', 'api', '--method', 'POST', f'repos/{REPO}/issues/{number}/labels',
                                 '--input', '-'], input=json.dumps({'labels': labels}), text=True,
                                encoding='utf-8', capture_output=True, timeout=60, check=False)
        if result.returncode:
            raise RuntimeError('label write failed or outcome is uncertain')


def read_state(api, number):
    item = api.get(f'repos/{REPO}/issues/{number}')
    labels = api.get(f'repos/{REPO}/issues/{number}/labels?per_page=100', paginated=True)
    if (not isinstance(item, dict) or item.get('number') != number or 'pull_request' in item
            or item.get('state') != 'open' or not isinstance(item.get('node_id'), str)
            or not item['node_id'] or not isinstance(item.get('updated_at'), str)):
        raise ValueError('issue identity or lifecycle unavailable')
    names = []
    for label in labels:
        if not isinstance(label, dict) or not isinstance(label.get('name'), str) or not label['name']:
            raise ValueError('invalid label evidence')
        names.append(label['name'])
    if len({name.casefold() for name in names}) != len(names):
        raise ValueError('duplicate label evidence')
    try:
        created = datetime.strptime(item['created_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError('missing issue creation time') from error
    return {'number': number, 'nodeId': item['node_id'], 'updatedAt': item['updated_at'],
            'createdAt': created, 'labels': sorted(names)}


def plan(state, now):
    if now.tzinfo is None or state['createdAt'] > now or now - state['createdAt'] > MAX_AGE:
        raise ValueError('issue creation evidence is outside the initial window')
    existing = {name.casefold() for name in state['labels']}
    primary = {name for name in existing if name.startswith('review: ')}
    if primary - {'review: required'}:
        raise ValueError('existing review state requires reconciliation')
    result = evaluate_issue(IssueEvidence(is_open=True, is_new=True, authorized_reviewer_assigned=None,
                                          triage_pending=True, decision=None, decision_authorized=False,
                                          decision_current=None))
    desired = {result.state, *result.categories, *result.statuses}
    if not desired <= ALLOWED:
        raise ValueError('issue policy returned a non-allowlisted label')
    other_status = {name for name in existing if name.startswith('status: ') and name != 'status: needs-triage'}
    if other_status:
        desired.discard('status: needs-triage')
    return sorted(name for name in desired if name.casefold() not in existing)


def registry_definitions(registry, policy):
    raw = json.dumps(registry, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
    fingerprint = hashlib.sha256(raw).hexdigest()
    if (not isinstance(policy, dict) or policy.get('enabled') is not True
            or policy.get('repository') != REPO or policy.get('repositoryId') != REPO_ID
            or policy.get('registrySha256') != fingerprint
            or set(policy.get('labels', [])) != ALLOWED):
        raise ValueError('initial issue automation policy is disabled or mismatched')
    definitions = {}
    for entry in registry['labels']:
        if entry['name'] in ALLOWED:
            namespace = registry['namespacePolicies'][entry['namespace']]
            if namespace['protected']:
                raise ValueError('protected label cannot be assigned by this executor')
            definitions[entry['name']] = {'color': namespace['color'].lower(), 'description': entry['description']}
    if set(definitions) != ALLOWED:
        raise ValueError('registry is missing an allowed definition')
    return fingerprint, definitions


def run(api, number, event_node_id, now, registry, policy, emit):
    fingerprint, definitions = registry_definitions(registry, policy)
    repository = api.get(f'repos/{REPO}')
    if not isinstance(repository, dict) or repository.get('id') != REPO_ID or repository.get('full_name') != REPO:
        raise ValueError('unexpected repository identity')
    first = read_state(api, number)
    if first['nodeId'] != event_node_id:
        raise ValueError('event and current issue identities differ')
    additions = plan(first, now)
    if not additions:
        return {'number': number, 'status': 'unchanged', 'added': []}
    available = api.get(f'repos/{REPO}/labels?per_page=100', paginated=True)
    available_names = {entry.get('name'): entry for entry in available if isinstance(entry, dict)}
    for name in additions:
        label = available_names.get(name)
        expected = definitions[name]
        if (not label or not isinstance(label.get('color'), str) or label['color'].lower() != expected['color']
                or (label.get('description') or '') != expected['description']):
            raise ValueError('required canonical label is missing or has metadata drift')
    second = read_state(api, number)
    if second != first or plan(second, now) != additions:
        raise ValueError('issue changed before label write')
    emit({'event': 'before-write', 'number': number, 'nodeId': event_node_id,
          'beforeLabels': first['labels'], 'intendedAdditions': additions,
          'registrySha256': fingerprint, 'runId': os.environ.get('GITHUB_RUN_ID')})
    try:
        api.add(number, additions)
    except (RuntimeError, OSError, subprocess.SubprocessError):
        emit({'event': 'write-outcome-uncertain', 'number': number})
        raise
    after = read_state(api, number)
    after_names = {name.casefold() for name in after['labels']}
    if after['nodeId'] != event_node_id or not set(additions) <= after_names:
        raise RuntimeError('post-write verification failed')
    if {name for name in after_names if name.startswith('review: ')} != {'review: required'}:
        raise RuntimeError('concurrent review-state conflict requires manual reconciliation')
    return {'event': 'after-write', 'number': number, 'status': 'added-and-observed', 'added': additions,
            'beforeLabels': first['labels'], 'afterLabels': after['labels'],
            'registrySha256': fingerprint, 'runId': os.environ.get('GITHUB_RUN_ID'),
            'limitations': ['GitHub does not provide atomic compare-and-swap for labels; a race can occur after a read.',
                            'Reviewer authorization and review approval were not inferred.']}


def main():
    try:
        if os.environ.get('GITHUB_REPOSITORY') != REPO or os.environ.get('GITHUB_EVENT_NAME') != 'issues':
            raise ValueError('untrusted repository or event')
        event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text(encoding='utf-8'))
        issue = event['issue']
        number = issue['number']
        if event.get('action') != 'opened' or type(number) is not int or number <= 0:
            raise ValueError('unsupported issue event')
        if not isinstance(issue.get('node_id'), str) or not issue['node_id']:
            raise ValueError('missing event identity')
        registry = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
        policy = json.loads((ROOT / '.github/labels/initial-issue-policy.json').read_text(encoding='utf-8'))
        receipt = run(GitHub(), number, issue['node_id'], datetime.now(timezone.utc), registry, policy,
                      lambda entry: print(json.dumps(entry, sort_keys=True), flush=True))
        print(json.dumps(receipt, sort_keys=True), flush=True)
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'initial issue reconciliation stopped: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
