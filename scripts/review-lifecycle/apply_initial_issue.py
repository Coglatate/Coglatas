#!/usr/bin/env python3
"""Apply initial triage labels from a trusted, fresh issue lifecycle event."""
import argparse
import hashlib
import json
from copy import deepcopy
import os
import re
import subprocess
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'label-registry'))
from preflight_item import prestate, compare
from issue_triage import IssueEvidence, evaluate_issue

REPO = 'Coglatate/Coglatas'
REPO_ID = 1261244608
REGISTRY = Path(__file__).resolve().parents[2] / '.github/labels/registry.json'


def gh(args):
    try:
        result = subprocess.run(['gh', 'api', *args], capture_output=True, text=True, check=False, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError('GitHub API request failed; write outcome may be unknown') from error
    if result.returncode:
        raise RuntimeError('GitHub API request failed; write outcome may be unknown')
    return json.loads(result.stdout)


def read_item(api, number):
    item = api([f'repos/{REPO}/issues/{number}'])
    if not isinstance(item, dict):
        raise ValueError('invalid issue response')
    labels = []
    for page in range(1, 101):
        batch = api([f'repos/{REPO}/issues/{number}/labels?per_page=100&page={page}'])
        if not isinstance(batch, list):
            raise ValueError('invalid label response')
        labels.extend(batch)
        if len(batch) < 100:
            break
    else:
        raise ValueError('issue label page budget exceeded')
    item['labels'] = labels
    return item


def verify_repository(api):
    repository = api([f'repos/{REPO}'])
    if (not isinstance(repository, dict) or type(repository.get('id')) is not int
            or repository['id'] != REPO_ID or repository.get('full_name') != REPO):
        raise ValueError('repository identity does not match the allowlist')


def plan_digest(receipt, registry):
    plan = {'receipt': receipt, 'registry': registry}
    return hashlib.sha256(json.dumps(plan, sort_keys=True, separators=(',', ':'),
                                     ensure_ascii=False).encode('utf-8')).hexdigest()


def run(api, registry, event, apply=False, now=None, audit=None, expected_plan=None, expected_revision=None):
    # A callback must not be able to alter the evidence bound to this run.
    registry = deepcopy(registry)
    event = deepcopy(event)
    action = event.get('action')
    if action not in ('opened', 'reopened', 'edited') or not isinstance(event.get('issue'), dict):
        raise ValueError('only opened, reopened or edited issue events are supported')
    source = event['issue']
    number, node = source.get('number'), source.get('node_id')
    if type(number) is not int or number <= 0 or not isinstance(node, str) or not node:
        raise ValueError('event identity is incomplete')
    try:
        created = datetime.strptime(source['created_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
        updated = datetime.strptime(source['updated_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
        if updated < created:
            raise ValueError('issue update timestamp precedes creation')
        age = (now() if callable(now) else now or datetime.now(timezone.utc)) - (created if action == 'opened' else updated)
        if age < timedelta(0) or age > timedelta(minutes=10):
            raise ValueError('issue event is stale or has a future timestamp')
    except (KeyError, TypeError):
        raise ValueError('event timestamps are missing')
    if (event.get('repository', {}).get('full_name') != REPO
            or type(event.get('repository', {}).get('id')) is not int
            or event['repository']['id'] != REPO_ID):
        raise ValueError('repository is not allowlisted')
    verify_repository(api)
    if action == 'opened':
        projection = evaluate_issue(IssueEvidence(True, True, None, True, None, False, None))
        wanted = {projection.state, *projection.categories, *projection.statuses}
        reason = projection.reason
    else:
        # An unclassified reopened or edited issue may need triage. Neither
        # action establishes the outcome of any previous review.
        wanted = {'review: required', 'review-type: triage', 'status: needs-triage'}
        reason = ('A reopened issue without review or triage classifications needs triage.'
                  if action == 'reopened' else
                  'An edited issue without review or triage classifications needs triage.')
    registered = {entry['name']: entry for entry in registry['labels']}
    if registry.get('status') != 'active' or any(
        registered.get(name, {}).get('lifecycle') != 'active'
        or registered.get(name, {}).get('automationOwner') != 'initial-issue-triage'
        or registry['namespacePolicies'].get(registered.get(name, {}).get('namespace'), {}).get('protected') is not False
        for name in wanted
    ):
        raise ValueError('initial triage labels are not active in the registry')
    for name in sorted(wanted):
        desired = registered[name]
        label = api([f'repos/{REPO}/labels/{quote(name, safe="")}'])
        color = registry['namespacePolicies'][desired['namespace']]['color']
        if (not isinstance(label, dict) or label.get('name') != name
                or not isinstance(label.get('color'), str) or label['color'].upper() != color.upper()
                or label.get('description') != desired['description']):
            raise ValueError('live label metadata does not match the registry')
    before_item = read_item(api, number)
    before = prestate(before_item)
    if (not before['evidenceComplete'] or before['nodeId'] != node or before['number'] != number
            or before['kind'] != 'issue' or before['state'] != 'open'
            or before_item.get('created_at') != source['created_at']
            or before['updatedAt'] != source.get('updated_at')):
        raise ValueError('fresh issue identity or lifecycle does not match the event')
    existing = set(before['labels'])
    # A reopened or edited item may already have a human or historical review
    # decision. Do not supplement such classification from that event alone.
    classified = [name for name in existing if re.match(r'^(review(?:\s*-\s*type)?|status)\s*:', name.strip(), re.IGNORECASE)]
    if (action in ('reopened', 'edited') and classified) or any(name not in wanted for name in classified):
        return {'status': 'skipped-existing-classification', 'before': sorted(existing), 'add': []}
    add = tuple(sorted(wanted - existing))
    receipt = {'number': number, 'node_id': node, 'event_action': action,
               'event_updated_at': source['updated_at'], 'before': sorted(existing), 'add': list(add),
               'created_at': before_item['created_at'], 'updated_at': before['updatedAt'],
               'repository_id': REPO_ID, 'event_revision': expected_revision,
               'reason': reason, 'status': 'planned' if add else 'unchanged'}
    digest = plan_digest(receipt, registry)
    if not apply or not add:
        return {**receipt, 'plan_sha256': digest}
    if expected_plan != digest:
        raise ValueError('current write intent does not match the retained plan')
    if not isinstance(expected_revision, str) or not re.fullmatch(r'[0-9a-f]{40}', expected_revision):
        raise ValueError('trusted main revision is unavailable')
    fresh = read_item(api, number)
    if not compare(before, fresh)['evidenceMatches']:
        receipt['status'] = 'skipped-drift'
        return receipt
    verify_repository(api)
    if not callable(audit):
        raise ValueError('write-ahead audit is required before applying labels')
    audit({'event': 'write-started', 'number': number, 'node_id': node,
           'event_action': action, 'event_updated_at': source['updated_at'],
           'before': sorted(existing), 'add': list(add), 'plan_sha256': digest})
    # The audit sink can block or yield to another writer. Revalidate the item
    # after it returns rather than relying on the pre-intent observation.
    verify_repository(api)
    for name in sorted(wanted):
        desired = registered[name]
        label = api([f'repos/{REPO}/labels/{quote(name, safe="")}'])
        color = registry['namespacePolicies'][desired['namespace']]['color']
        if (not isinstance(label, dict) or label.get('name') != name
                or not isinstance(label.get('color'), str) or label['color'].upper() != color.upper()
                or label.get('description') != desired['description']):
            raise ValueError('live label metadata changed before write')
    fresh = read_item(api, number)
    if not compare(before, fresh)['evidenceMatches']:
        receipt['status'] = 'skipped-drift'
        return receipt
    revision = api([f'repos/{REPO}/git/ref/heads/main'])
    if not isinstance(revision, dict) or not isinstance(revision.get('object'), dict) or revision['object'].get('sha') != expected_revision:
        raise ValueError('trusted main revision changed before write')
    age = (now() if callable(now) else now or datetime.now(timezone.utc)) - (created if action == 'opened' else updated)
    if age < timedelta(0) or age > timedelta(minutes=10):
        raise ValueError('issue event is stale or has a future timestamp')
    try:
        # POST is additive; no unrelated label is replaced or removed.
        api(['--method', 'POST', f'repos/{REPO}/issues/{number}/labels',
             *sum((['-f', f'labels[]={name}'] for name in add), [])])
        after = prestate(read_item(api, number))
    except (ValueError, KeyError, OSError, RuntimeError, json.JSONDecodeError):
        receipt['status'] = 'write-or-verification-unknown'
        return receipt
    receipt['after'] = after['labels']
    after_labels = set(after['labels'])
    receipt['status'] = ('applied-and-verified' if after['evidenceComplete'] and after['nodeId'] == node
                         and after['kind'] == 'issue' and after['state'] == 'open'
                         and after_labels == existing | set(add) else 'postcondition-drift')
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--event', type=Path, required=True)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--expected-plan-sha256', help='fingerprint of the retained write intent')
    args = parser.parse_args()
    try:
        registry = json.loads(REGISTRY.read_text(encoding='utf-8'))
        event = json.loads(args.event.read_text(encoding='utf-8'))
        registry_sha256 = hashlib.sha256(json.dumps(
            registry, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
        def audit(entry):
            print(json.dumps({'recordedAtUtc': datetime.now(timezone.utc).isoformat(),
                              'run_id': os.environ.get('GITHUB_RUN_ID'),
                              'registry_sha256': registry_sha256, **entry}, sort_keys=True),
                  file=sys.stderr, flush=True)
        revision = os.environ.get('GITHUB_SHA')
        if not revision or not re.fullmatch(r'[0-9a-f]{40}', revision):
            raise ValueError('trusted main revision is unavailable')
        result = run(gh, registry, event, args.apply, audit=audit, expected_plan=args.expected_plan_sha256,
                     expected_revision=revision)
        result['registry_sha256'] = registry_sha256
        result['mode'] = 'apply' if args.apply else 'dry-run'
        result['run_id'] = os.environ.get('GITHUB_RUN_ID')
        print(json.dumps(result, indent=2, sort_keys=True))
        return 1 if result['status'] in ('write-or-verification-unknown', 'postcondition-drift') else 0
    except (ValueError, KeyError, OSError, RuntimeError, json.JSONDecodeError) as error:
        print(f'initial triage stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
