#!/usr/bin/env python3
"""Read-only report of current PR review requests and unresolved threads.

The affectedPullRequests collection reports requests, threads, or incomplete
evidence. The separate reviewLabelProposals collection contains PR numbers
and proposed labels from native observations, and stays empty for partial
reports. Proposals grant no authority to write labels.
"""
import argparse
import json
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

QUERY = '''query($owner:String!, $name:String!, $cursor:String) {
  rateLimit { remaining }
  repository(owner:$owner,name:$name) {
    nameWithOwner
    pullRequests(first:25,states:OPEN,after:$cursor) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes {
        number isDraft reviewDecision headRefOid
        author { login }
        headRef {
          target {
            ... on Commit { oid tree { oid } parents(first:2) { totalCount nodes { oid } } }
          }
        }
        latestOpinionatedReviews(first:50) {
          totalCount pageInfo { hasNextPage }
          nodes { state authorCanPushToRepository author { login } commit { oid tree { oid } } }
        }
        reviewRequests(first:100) { totalCount pageInfo { hasNextPage } nodes { requestedReviewer { __typename } } }
        reviewThreads(first:100) { totalCount pageInfo { hasNextPage } nodes { isResolved } }
      }
    }
  }
}'''


def fetch_page(owner, name, cursor):
    args = ['gh', 'api', 'graphql', '-f', f'query={QUERY}', '-f', f'owner={owner}', '-f', f'name={name}']
    if cursor is not None:
        args += ['-f', f'cursor={cursor}']
    for attempt in range(3):
        try:
            result = subprocess.run(args, capture_output=True, text=True, timeout=45)
        except subprocess.TimeoutExpired:
            result = None
        if result is not None and result.returncode == 0:
            try:
                data = json.loads(result.stdout)
                if isinstance(data, dict) and not data.get('errors'):
                    return data
            except ValueError:
                pass
        if attempt < 2:
            time.sleep(2 ** attempt)
    raise RuntimeError('api-request-failed')


def valid_oid(value):
    return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{40}', value) is not None


def changed_review_evidence(pr):
    """Project only when native latest reviews refer to the verified changed parent."""
    try:
        head = pr['headRef']['target']
        parent_nodes = head['parents']['nodes']
        tree = head['tree']['oid']
        author = pr['author']['login']
        if (not valid_oid(head['oid']) or head['oid'] != pr['headRefOid'] or not valid_oid(tree)
                or head['parents']['totalCount'] != 1 or len(parent_nodes) != 1
                or not isinstance(author, str) or not author):
            return False, False
        parent = parent_nodes[0]['oid']
        if not valid_oid(parent) or parent == head['oid']:
            return False, False
        connection = pr['latestOpinionatedReviews']
        reviews = connection['nodes']
        if (not isinstance(reviews, list) or type(connection['totalCount']) is not int
                or connection['totalCount'] != len(reviews)
                or connection['pageInfo']['hasNextPage'] is not False):
            return False, False
        reviewers, changes = set(), []
        stale = False
        for review in reviews:
            state = review['state']
            if state not in ('APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'):
                return False, False
            reviewer = review['author']['login']
            if not isinstance(reviewer, str) or not reviewer or reviewer.casefold() in reviewers:
                return False, False
            reviewers.add(reviewer.casefold())
            if state == 'DISMISSED':
                continue
            commit = review['commit']
            changed = (reviewer.casefold() != author.casefold() and review['authorCanPushToRepository'] is True
                       and isinstance(commit, dict) and commit['oid'] == parent
                       and valid_oid(commit['tree']['oid']) and commit['tree']['oid'] != tree)
            if state == 'CHANGES_REQUESTED':
                changes.append(changed)
            elif changed:
                stale = True
        return bool(changes) and all(changes), stale
    except (KeyError, TypeError, IndexError):
        return False, False


def collect(repository, fetch=fetch_page, max_pages=50):
    if not isinstance(repository, str) or not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
        raise ValueError('invalid repository name')
    if type(max_pages) is not int or max_pages < 1:
        raise ValueError('invalid page budget')
    owner, name = repository.split('/')
    cursor, seen_cursors, seen_numbers, totals = None, set(), set(), set()
    pages, rows, problems, label_proposals = 0, [], [], []
    terminal = False
    while pages < max_pages:
        if cursor in seen_cursors:
            problems.append('repeated-cursor')
            break
        seen_cursors.add(cursor)
        try:
            response = fetch(owner, name, cursor)
            data = response['data']
            repo = data['repository']
            connection = repo['pullRequests']
            page_info = connection['pageInfo']
            total = connection['totalCount']
            nodes = connection['nodes']
            remaining = data['rateLimit']['remaining']
            if (not isinstance(repo['nameWithOwner'], str) or repo['nameWithOwner'].casefold() != repository.casefold()
                    or type(total) is not int or total < 0):
                raise ValueError('invalid repository or total')
            if not isinstance(nodes, list) or type(page_info['hasNextPage']) is not bool or type(remaining) is not int:
                raise ValueError('invalid page metadata')
            totals.add(total)
            for pr in nodes:
                number = pr['number']
                if type(number) is not int or number < 1 or number in seen_numbers or type(pr['isDraft']) is not bool:
                    raise ValueError('invalid or duplicate pull request')
                seen_numbers.add(number)
                request = pr['reviewRequests']
                threads = pr['reviewThreads']
                nested_incomplete = False
                for nested in (request, threads):
                    if (type(nested['totalCount']) is not int or nested['totalCount'] < 0
                            or type(nested['pageInfo']['hasNextPage']) is not bool or not isinstance(nested['nodes'], list)):
                        raise ValueError('invalid nested metadata')
                    if nested['pageInfo']['hasNextPage'] or len(nested['nodes']) != nested['totalCount']:
                        nested_incomplete = True
                if any(not isinstance(node, dict) or type(node.get('isResolved')) is not bool for node in threads['nodes']):
                    raise ValueError('invalid review thread')
                unresolved = sum(not node['isResolved'] for node in threads['nodes'])
                decision = pr['reviewDecision']
                if decision not in (None, 'APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'):
                    raise ValueError('invalid native review decision')
                supported_requests = all(
                    isinstance(node, dict)
                    and isinstance(node.get('requestedReviewer'), dict)
                    and node['requestedReviewer'].get('__typename') in ('Bot', 'EnterpriseTeam', 'Team', 'User')
                    for node in request['nodes']
                )
                proposals = []
                if not pr['isDraft'] and not nested_incomplete and supported_requests:
                    rereview, stale = changed_review_evidence(pr)
                    if decision == 'CHANGES_REQUESTED':
                        proposals.append('review: re-review-required' if rereview else 'review-attention: awaiting-author')
                    elif decision == 'REVIEW_REQUIRED':
                        proposals.append('review-attention: required-review-missing')
                        if request['totalCount']:
                            proposals.extend(('review: pending', 'review-attention: awaiting-reviewer'))
                    if stale:
                        proposals.append('review-attention: stale-approval')
                rows.append({'number': number, 'draft': pr['isDraft'], 'requests': request['totalCount'],
                             'unresolvedThreadsObserved': unresolved, 'nestedIncomplete': nested_incomplete})
                if proposals:
                    label_proposals.append({'number': number, 'labels': proposals})
                if nested_incomplete:
                    problems.append('nested-pagination-incomplete')
            pages += 1
            if not page_info['hasNextPage']:
                terminal = True
                break
            following = page_info['endCursor']
            if not isinstance(following, str) or not following or following == cursor or following in seen_cursors:
                raise ValueError('invalid cursor')
            cursor = following
            if remaining < 100:
                problems.append('rate-budget-low')
                break
        except (KeyError, TypeError, ValueError, RuntimeError, OSError, subprocess.SubprocessError):
            problems.append('api-or-response-error')
            break
    if not terminal and pages >= max_pages:
        problems.append('page-budget-reached')
    if not terminal:
        problems.append('outer-pagination-incomplete')
    if len(totals) != 1 or (totals and next(iter(totals)) != len(seen_numbers)):
        problems.append('reported-count-mismatch')
    affected = [row for row in rows if row['requests'] or row['unresolvedThreadsObserved'] or row['nestedIncomplete']]
    return {
        'repository': repository,
        'observedAtUtc': datetime.now(timezone.utc).isoformat(),
        'coverage': 'partial' if problems else 'observed',
        'problems': sorted(set(problems)),
        'pages': pages,
        'reportedTotals': sorted(totals),
        'openPullRequestsObserved': len(rows),
        'draftPullRequestsObserved': sum(row['draft'] for row in rows),
        'pullRequestsWithRequestsObserved': sum(row['requests'] > 0 for row in rows),
        'reviewRequestsObserved': sum(row['requests'] for row in rows),
        'pullRequestsWithUnresolvedThreadsObserved': sum(row['unresolvedThreadsObserved'] > 0 for row in rows),
        'unresolvedThreadsObserved': sum(row['unresolvedThreadsObserved'] for row in rows),
        'affectedPullRequests': sorted(affected, key=lambda row: row['number']),
        'reviewLabelProposals': [] if problems else sorted(label_proposals, key=lambda row: row['number']),
        'limitations': ['Non-atomic read; concurrent activity may change results.',
                        'No reviewer eligibility, policy requirements, deadlines or approval validity are inferred.',
                        'Label proposals reflect native observations only and do not establish write eligibility.',
                        'No labels, review requests, comments or repository settings are changed.'],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, help='owner/name')
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--max-pages', type=int, default=50)
    args = parser.parse_args()
    try:
        report = collect(args.repo, max_pages=args.max_pages)
        args.output.write_text(json.dumps(report, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    except (ValueError, OSError) as error:
        print(f'cannot write report: {error}', file=sys.stderr)
        return 1
    print(f"Review report: {report['coverage']}; {report['openPullRequestsObserved']} open PRs observed")
    return 0 if report['coverage'] == 'observed' else 2


if __name__ == '__main__':
    sys.exit(main())
