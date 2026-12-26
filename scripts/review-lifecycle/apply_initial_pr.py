#!/usr/bin/env python3
"""Guarded initial PR review-label operation for an authenticated event bridge.

This module deliberately has no privileged entry point or workflow. Its caller
must authenticate the event and execute reviewed default-branch code.
"""
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'label-registry'))
from preflight_item import compare, prestate
from ownership import is_owner
from provision_minimum import REPOSITORY, REPOSITORY_ID
from apply_initial_issue import read_item

LABEL = 'review: required'


def repository(api):
    value = api([f'repos/{REPOSITORY}'])
    if not isinstance(value, dict) or value.get('id') != REPOSITORY_ID or value.get('full_name') != REPOSITORY:
        raise ValueError('repository identity mismatch')


def registered_label(api, registry):
    entries = [entry for entry in registry['labels'] if entry['name'] == LABEL]
    if len(entries) != 1 or registry.get('status') != 'active':
        raise ValueError('PR review policy is not active')
    entry = entries[0]
    scope = registry['namespacePolicies'][entry['namespace']]
    if (entry.get('lifecycle') != 'active' or not is_owner(entry, 'initial-pr-triage')
            or scope.get('protected') is not False or 'pull-request' not in scope.get('appliesTo', [])):
        raise ValueError('PR review ownership or applicability is not approved')
    observed = api([f'repos/{REPOSITORY}/labels/{quote(LABEL, safe="")}'])
    if (not isinstance(observed, dict) or observed.get('name') != LABEL
            or not isinstance(observed.get('color'), str) or observed['color'].upper() != scope['color'].upper()
            or observed.get('description') != entry['description']):
        raise ValueError('review label metadata mismatch')


def event_evidence(event, now, *, allowed_actions=('opened', 'ready_for_review')):
    if not isinstance(event, dict) or event.get('action') not in allowed_actions:
        raise ValueError('unsupported PR event')
    repo = event.get('repository')
    pr = event.get('pull_request')
    if (not isinstance(repo, dict) or repo.get('id') != REPOSITORY_ID or repo.get('full_name') != REPOSITORY
            or not isinstance(pr, dict) or type(pr.get('number')) is not int or pr['number'] <= 0
            or event.get('number') != pr['number'] or not isinstance(pr.get('node_id'), str) or not pr['node_id']
            or pr.get('state') != 'open' or not isinstance(pr.get('draft'), bool)
            or not isinstance(pr.get('head'), dict) or not isinstance(pr['head'].get('sha'), str)
            or not re.fullmatch(r'[0-9a-f]{40}', pr['head']['sha'])
            or not isinstance(pr.get('base'), dict) or not isinstance(pr['base'].get('repo'), dict)
            or pr['base']['repo'].get('id') != REPOSITORY_ID):
        raise ValueError('incomplete PR event identity')
    try:
        updated = datetime.strptime(pr['updated_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
        age = now - updated
        if age < timedelta(0) or age > timedelta(minutes=10):
            raise ValueError('PR event timestamp is stale or future')
    except (KeyError, TypeError) as error:
        raise ValueError('PR event timestamp is missing') from error
    return pr


def read_labels_bounded(api, number):
    def bounded(args):
        if '/labels?' in args[0]:
            match = re.search(r'[?&]page=([0-9]+)(?:&|$)', args[0])
            if not match or int(match.group(1)) > 5:
                raise ValueError('label page budget exhausted')
        return api(args)
    return read_item(bounded, number)


def comment_only_review_history(api, number):
    """Return a stable bounded history, or None if any review is not COMMENTED.

    Comment-only reviews do not constitute an approval or changes request. All
    pages must be available, and two complete reads must match. These reads are
    not atomic; a review can still change after the last observation.
    """
    def scan():
        seen, result = set(), []
        for page in range(1, 6):
            rows = api([f'repos/{REPOSITORY}/pulls/{number}/reviews?per_page=100&page={page}'])
            if not isinstance(rows, list) or len(rows) > 100:
                raise ValueError('incomplete native review history')
            for row in rows:
                if (not isinstance(row, dict) or type(row.get('id')) is not int
                        or row['id'] <= 0 or row['id'] in seen
                        or not isinstance(row.get('state'), str)):
                    raise ValueError('invalid native review history')
                seen.add(row['id'])
                if row['state'] != 'COMMENTED':
                    return None
                stamp = row.get('submitted_at')
                if not isinstance(stamp, str):
                    raise ValueError('invalid native review time')
                try:
                    datetime.strptime(stamp, '%Y-%m-%dT%H:%M:%SZ')
                except ValueError as error:
                    raise ValueError('invalid native review time') from error
                result.append((row['id'], stamp))
            if len(rows) < 100:
                return tuple(result)
        raise ValueError('native review page budget exhausted')
    first = scan()
    if first is None:
        return None
    second = scan()
    if first != second:
        raise ValueError('native review history changed between reads')
    return first


def snapshot(api, source):
    number = source['number']
    issue = read_labels_bounded(api, number)
    pr = api([f'repos/{REPOSITORY}/pulls/{number}'])
    state = prestate(issue)
    if (not isinstance(pr, dict) or pr.get('number') != number or pr.get('node_id') != source['node_id']
            or pr.get('state') != 'open' or pr.get('draft') != source['draft']
            or pr.get('updated_at') != source['updated_at'] or not isinstance(pr.get('head'), dict)
            or pr['head'].get('sha') != source['head']['sha']
            or not isinstance(pr.get('base'), dict) or not isinstance(pr['base'].get('repo'), dict)
            or pr['base']['repo'].get('id') != REPOSITORY_ID
            or not state['evidenceComplete'] or state['number'] != number or state['nodeId'] != source['node_id']
            or state['kind'] != 'pull-request' or state['state'] != 'open'
            or state['updatedAt'] != source['updated_at']):
        raise ValueError('fresh PR evidence does not match event')
    return issue


def run(api, registry, event, *, trusted_event=False, apply=False, now=None, audit=None, before_post=None,
        clock=None):
    """Reconcile one event; caller must attest trusted provenance, persist audit and enforce policy revision."""
    if trusted_event is not True:
        raise ValueError('authenticated trusted event bridge required')
    if apply and not callable(audit):
        raise ValueError('write-ahead receipt required')
    current_time = clock if clock is not None else lambda: now or datetime.now(timezone.utc)
    if not callable(current_time):
        raise ValueError('clock must be callable')
    source = event_evidence(event, current_time())
    repository(api)
    registered_label(api, registry)
    before_item = snapshot(api, source)
    before = prestate(before_item)
    result = {'number': source['number'], 'node_id': source['node_id'], 'before': before['labels'], 'add': []}
    if source['draft']:
        return {**result, 'status': 'skipped-draft'}
    if any(re.match(r'^review\s*:', name.strip(), re.IGNORECASE) for name in before['labels']):
        return {**result, 'status': 'skipped-existing-review'}
    history = comment_only_review_history(api, source['number'])
    if history is None:
        return {**result, 'status': 'skipped-existing-native-review'}
    result['add'] = [LABEL]
    if not apply:
        return {**result, 'status': 'planned'}
    fresh = snapshot(api, source)
    if not compare(before, fresh)['evidenceMatches']:
        return {**result, 'status': 'skipped-drift'}
    repository(api)
    registered_label(api, registry)
    fresh = snapshot(api, source)
    if not compare(before, fresh)['evidenceMatches']:
        return {**result, 'status': 'skipped-drift'}
    audit({'event': 'write-started', **result})
    # Receipt persistence may take time. A newly submitted review must prevent
    # assigning an initial-review state; GitHub offers no atomic review/label CAS.
    current_history = comment_only_review_history(api, source['number'])
    if current_history is None:
        return {**result, 'status': 'skipped-existing-native-review'}
    if current_history != history:
        return {**result, 'status': 'skipped-drift'}
    # The review lookup may block while the event expires or the PR changes.
    # Repeat event, policy, identity and label checks after that lookup.
    source = event_evidence(event, current_time())
    repository(api)
    registered_label(api, registry)
    fresh = snapshot(api, source)
    if not compare(before, fresh)['evidenceMatches']:
        return {**result, 'status': 'skipped-drift'}
    if before_post is not None:
        before_post()
    # Guard callbacks can themselves block long enough for the event to expire.
    event_evidence(event, current_time())
    try:
        api(['--method', 'POST', f'repos/{REPOSITORY}/issues/{source["number"]}/labels', '-f', f'labels[]={LABEL}'])
        after_item = read_labels_bounded(api, source['number'])
        after = prestate(after_item)
        pr = api([f'repos/{REPOSITORY}/pulls/{source["number"]}'])
        after_history = comment_only_review_history(api, source['number'])
    except (ValueError, KeyError, OSError, RuntimeError):
        return {**result, 'status': 'write-or-verification-unknown'}
    if (not after['evidenceComplete'] or after['nodeId'] != source['node_id'] or after['kind'] != 'pull-request'
            or after['state'] != 'open' or set(after['labels']) != set(before['labels']) | {LABEL}
            or not isinstance(pr, dict) or pr.get('node_id') != source['node_id'] or pr.get('state') != 'open'
            or pr.get('draft') is not False or not isinstance(pr.get('head'), dict)
            or pr['head'].get('sha') != source['head']['sha'] or after_history != history):
        return {**result, 'after': after['labels'], 'status': 'postcondition-drift'}
    return {**result, 'after': after['labels'], 'status': 'applied-and-verified'}
