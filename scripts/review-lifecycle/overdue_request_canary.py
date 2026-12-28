#!/usr/bin/env python3
"""Reconcile overdue review requests using complete native request history.

This operation is not connected to a workflow. Apply remains disabled until the
deadline policy and exact label ownership are separately activated and a trusted
caller supplies the approved PR head, a durable pre-write audit callback and
revision verification.
"""
import copy
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from urllib.parse import quote

import request_attention_canary as requests
import thread_attention_canary as threads
from deadlines import calculate, validate_policy

LABEL = 'review-attention: overdue'
OWNER = 'review-deadline-attention'
QUERY = '''query($number:Int!, $cursor:String) {
  rateLimit { remaining }
  repository(owner:"Coglatate",name:"Coglatas") {
    databaseId nameWithOwner
    pullRequest(number:$number) {
      id number state isDraft headRefOid updatedAt
      timelineItems(first:100,after:$cursor,itemTypes:[REVIEW_REQUESTED_EVENT,REVIEW_REQUEST_REMOVED_EVENT,CONVERT_TO_DRAFT_EVENT,READY_FOR_REVIEW_EVENT,CLOSED_EVENT,REOPENED_EVENT]) {
        pageInfo { hasNextPage endCursor }
        nodes {
          __typename
          ... on ReviewRequestedEvent { id createdAt requestedReviewer { __typename ... on Node { id } } }
          ... on ReviewRequestRemovedEvent { id createdAt requestedReviewer { __typename ... on Node { id } } }
          ... on ConvertToDraftEvent { id createdAt }
          ... on ReadyForReviewEvent { id createdAt }
          ... on ClosedEvent { id createdAt }
          ... on ReopenedEvent { id createdAt }
        }
      }
    }
  }
}'''


class DeadlineAPI(requests.RequestAPI):
    def timeline(self, number, cursor):
        args = ['graphql', '-f', f'query={QUERY}', '-F', f'number={number}']
        if cursor is not None:
            args += ['-f', f'cursor={cursor}']
        return self.request(args)

    def overdue_definition(self):
        return self.request([f'repos/{threads.REPO}/labels/{quote(LABEL, safe="")}'])

    def add_overdue(self, number):
        self.request(['--method', 'POST', f'repos/{threads.REPO}/issues/{number}/labels', '--input', '-'],
                     payload=json.dumps({'labels': [LABEL]}), attempts=1)


def observation(api, number, max_pages=20):
    """Join current requests with a complete, stable traversal of native events."""
    current = requests.snapshot(api, number)
    cursor, seen_cursors, seen_events, latest, identity, lifecycle = None, set(), set(), {}, None, None
    for _ in range(max_pages):
        if cursor in seen_cursors:
            raise ValueError('repeated timeline cursor')
        seen_cursors.add(cursor)
        response = api.timeline(number, cursor)
        if not isinstance(response, dict) or response.get('errors'):
            raise ValueError('partial timeline response')
        try:
            repo, rate = response['data']['repository'], response['data']['rateLimit']['remaining']
            pr = repo['pullRequest']
            state = (pr['id'], pr['number'], pr['state'], pr['isDraft'], pr['headRefOid'], pr['updatedAt'])
            if (repo['databaseId'] != threads.REPO_ID or repo['nameWithOwner'] != threads.REPO
                    or state[0] != current['id'] or state[1] != number or state[2] != 'OPEN'
                    or type(state[3]) is not bool or state[4] != current['head'] or state[5] != current['updatedAt']
                    or type(rate) is not int or rate < 20 or (identity is not None and state != identity)):
                raise ValueError('repository or PR changed during deadline observation')
            identity = state
            conn = pr['timelineItems']
            nodes, page = conn['nodes'], conn['pageInfo']
            if not isinstance(nodes, list) or type(page['hasNextPage']) is not bool:
                raise ValueError('incomplete request timeline')
            for node in nodes:
                event_id, event_type = node['id'], node['__typename']
                if not isinstance(event_id, str) or not event_id or event_id in seen_events:
                    raise ValueError('invalid native request history')
                stamp = datetime.fromisoformat(node['createdAt'].replace('Z', '+00:00'))
                if stamp.utcoffset() is None:
                    raise ValueError('request event time is not timezone-aware')
                if event_type in ('ConvertToDraftEvent', 'ReadyForReviewEvent', 'ClosedEvent', 'ReopenedEvent'):
                    lifecycle = max(lifecycle, stamp) if lifecycle else stamp
                    seen_events.add(event_id)
                    continue
                reviewer = node['requestedReviewer']
                if (event_type not in ('ReviewRequestedEvent', 'ReviewRequestRemovedEvent')
                        or not isinstance(reviewer, dict) or not isinstance(reviewer.get('id'), str)
                        or not reviewer['id'] or not isinstance(reviewer.get('__typename'), str)):
                    raise ValueError('invalid native request history')
                key = (reviewer['__typename'], reviewer['id'])
                if key in latest and stamp <= latest[key][0]:
                    raise ValueError('request event order is ambiguous')
                latest[key] = (stamp, event_type, event_id)
                seen_events.add(event_id)
            if not page['hasNextPage']:
                starts = []
                seen_reviewers = set()
                for request_id, reviewer in current['requests']:
                    key = tuple(reviewer)
                    if key in seen_reviewers:
                        raise ValueError('multiple current edges for one requested reviewer')
                    seen_reviewers.add(key)
                    event = latest.get(key)
                    if event is None or event[1] != 'ReviewRequestedEvent':
                        raise ValueError('current request lacks an unambiguous native start event')
                    if lifecycle and event[0] <= lifecycle:
                        raise ValueError('request predates a draft or closure transition')
                    starts.append((request_id, key, event[2], event[0].isoformat()))
                if requests.snapshot(api, number) != current:
                    raise ValueError('requests changed during deadline observation')
                return {'number': number, 'id': state[0], 'head': state[4], 'updatedAt': state[5],
                        'isDraft': state[3], 'starts': sorted(starts)}
            cursor = page['endCursor']
            if not isinstance(cursor, str) or not cursor:
                raise ValueError('missing request timeline cursor')
        except (KeyError, TypeError, AttributeError) as error:
            raise ValueError('missing request timeline evidence') from error
    raise ValueError('request timeline page budget exhausted')


def run(api, number, registry, policy, apply, emit, verify_revision, now=None, *, expected_head=None):
    if type(apply) is not bool or not callable(emit) or not callable(verify_revision):
        raise ValueError('trusted audit and revision checks are required')
    if apply and (not isinstance(expected_head, str) or not re.fullmatch(r'[0-9a-f]{40}', expected_head)):
        raise ValueError('overdue apply requires the exact approved PR head')
    # Callbacks are supplied by the trusted host but must not be able to rewrite
    # the policy or the pre-write baseline through aliases.
    registry, policy = copy.deepcopy(registry), copy.deepcopy(policy)
    validate_policy(policy)
    first = observation(api, number)
    if apply and first['head'] != expected_head:
        raise ValueError('observed PR head differs from the approved head')
    before = threads.names(api.labels(number))
    when = now or datetime.now(timezone.utc)
    results = [calculate(policy, kind='review-request', start=datetime.fromisoformat(stamp), now=when,
                         is_open=True, is_draft=first['isDraft'], is_deferred=False)
               for _, _, _, stamp in first['starts']]
    if any(result.status == 'unknown' for result in results):
        raise ValueError('request deadline evidence is unknown')
    overdue = sum(result.status == 'overdue' for result in results)
    if not overdue:
        return {'number': number, 'status': 'manual-removal-review' if LABEL in before else 'unchanged',
                'overdueRequests': 0}
    if LABEL in before:
        return {'number': number, 'status': 'unchanged', 'overdueRequests': overdue}
    if any(label.casefold() == LABEL.casefold() for label in before):
        raise ValueError('case-variant overdue label conflict')
    if not apply:
        return {'number': number, 'status': 'planned', 'overdueRequests': overdue, 'add': [LABEL]}
    entries = [entry for entry in registry['labels'] if entry['name'] == LABEL]
    if (policy.get('status') != 'active' or registry.get('status') != 'active' or len(entries) != 1
            or entries[0].get('lifecycle') != 'active' or entries[0].get('automationOwner') != OWNER):
        raise ValueError('deadline policy or overdue label ownership is not active')
    entry = entries[0]
    namespace = registry['namespacePolicies'][entry['namespace']]
    if namespace.get('protected') is not False or 'pull-request' not in namespace.get('appliesTo', []):
        raise ValueError('overdue namespace is protected or inapplicable')
    definition = copy.deepcopy(api.overdue_definition())
    if (not isinstance(definition, dict) or definition.get('name') != LABEL
            or not isinstance(definition.get('color'), str)
            or definition['color'].upper() != namespace['color'].upper()
            or definition.get('description') != entry['description']):
        raise ValueError('live overdue label metadata differs from registry')
    if observation(api, number) != first or threads.names(api.labels(number)) != before:
        raise ValueError('deadline evidence or labels changed before write')
    verify_revision()
    registry_sha = hashlib.sha256(json.dumps(registry, sort_keys=True, separators=(',', ':'),
                                             ensure_ascii=False).encode()).hexdigest()
    policy_sha = hashlib.sha256(json.dumps(policy, sort_keys=True, separators=(',', ':'),
                                           ensure_ascii=False).encode()).hexdigest()
    emit({'event': 'before-write', 'number': number, 'nodeId': first['id'], 'head': first['head'],
          'beforeLabels': list(before), 'intendedAdditions': [LABEL], 'overdueRequests': overdue,
          'registrySha256': registry_sha, 'policySha256': policy_sha, 'runId': os.environ.get('GITHUB_RUN_ID')})
    try:
        verify_revision()
        if (observation(api, number) != first or threads.names(api.labels(number)) != before
                or api.overdue_definition() != definition):
            emit({'event': 'write-aborted-drift', 'number': number})
            return {'number': number, 'status': 'skipped-drift', 'overdueRequests': overdue}
        # The final network reads can take time or overlap a main-branch update.
        verify_revision()
    except (OSError, ValueError, RuntimeError, KeyError, TypeError):
        emit({'event': 'write-aborted-precondition', 'number': number})
        raise
    try:
        api.add_overdue(number)
        after, labels = observation(api, number), threads.names(api.labels(number))
    except (OSError, ValueError, RuntimeError, KeyError, TypeError):
        emit({'event': 'write-outcome-uncertain', 'number': number})
        raise
    # GitHub may update the PR timestamp as a consequence of the label write.
    if (any(after[key] != first[key] for key in ('number', 'id', 'head', 'isDraft', 'starts'))
            or set(labels) != set(before) | {LABEL}):
        emit({'event': 'postcondition-drift', 'number': number, 'afterLabels': labels})
        raise RuntimeError('deadline write requires manual reconciliation')
    return {'number': number, 'status': 'write-accepted-and-observed', 'overdueRequests': overdue,
            'beforeLabels': before, 'afterLabels': labels}
