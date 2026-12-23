#!/usr/bin/env python3
"""Capture bounded pages of PR review metadata without mutating GitHub.

Nested pagination is reported, not silently treated as complete. This is not a
transactional snapshot or a determination of review validity.
"""
import argparse
import importlib.util
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

spec = importlib.util.spec_from_file_location('inventory_capture', Path(__file__).with_name('capture-inventory.py'))
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)

QUERY = '''query($owner:String!, $name:String!, $cursor:String) {
  rateLimit { cost remaining resetAt }
  repository(owner:$owner, name:$name) {
    id nameWithOwner
    pullRequests(first:25, after:$cursor, states:[OPEN,CLOSED,MERGED]) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes {
        number state isDraft createdAt updatedAt mergedAt headRefOid
        author { login }
        reviews(first:100) { totalCount pageInfo { hasNextPage } nodes { id state submittedAt author { login } commit { oid } } }
        reviewRequests(first:100) { totalCount pageInfo { hasNextPage } nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } } } }
        reviewThreads(first:100) { totalCount pageInfo { hasNextPage } nodes { isResolved } }
        timelineItems(first:100, itemTypes:[REVIEW_REQUESTED_EVENT,REVIEW_REQUEST_REMOVED_EVENT,REVIEW_DISMISSED_EVENT]) {
          totalCount pageInfo { hasNextPage } nodes {
            __typename
            ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { __typename ... on User { login } ... on Team { slug } } }
            ... on ReviewRequestRemovedEvent { createdAt actor { login } requestedReviewer { __typename ... on User { login } ... on Team { slug } } }
            ... on ReviewDismissedEvent { createdAt previousReviewState actor { login } review { id } }
          }
        }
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
                response = json.loads(result.stdout)
            except ValueError as error:
                raise ValueError('invalid GraphQL JSON') from error
            if response.get('errors'):
                raise RuntimeError('GraphQL returned errors; results were not treated as complete')
            return response
        if attempt < 2:
            common.time.sleep(2 ** attempt)
    raise RuntimeError('GraphQL request failed after bounded retries; checkpoint retained')


def capture(directory, repository, fetch=fetch_page, max_pages=200):
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
        raise ValueError('invalid repository')
    if type(max_pages) is not int or max_pages < 1:
        raise ValueError('page budget must be positive')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if directory.is_symlink() or common.stat.S_IMODE(directory.stat().st_mode) & 0o077:
        raise ValueError('checkpoint directory must be private and not a symlink')
    path = directory / 'pr-reviews-manifest.json'
    fingerprint = common.hashlib.sha256(QUERY.encode('utf-8')).hexdigest()
    if path.exists():
        manifest = common.read_json(path)
        if manifest.get('repository') != repository or manifest.get('queryFingerprint') != fingerprint:
            raise ValueError('checkpoint repository or query does not match this collector')
        for index, page in enumerate(manifest['pages'], 1):
            filename = f'pr-reviews-{index:05d}.json'
            if page['file'] != filename or common.digest(directory / filename) != page['sha256']:
                raise ValueError('checkpoint page is missing, out of sequence, or modified')
    else:
        manifest = {'schemaVersion': 1, 'repository': repository, 'queryFingerprint': fingerprint, 'startedAt': common.now(),
                    'pages': [], 'cursor': None, 'complete': False}
        common.atomic_json(path, manifest)
    owner, name = repository.split('/')
    seen = {page['cursor'] for page in manifest['pages']}
    pages_this_run = 0
    while not manifest['complete']:
        if pages_this_run >= max_pages:
            raise RuntimeError('page budget reached; checkpoint retained')
        cursor = manifest['cursor']
        if cursor in seen:
            raise ValueError('pagination cursor repeated')
        response = fetch(owner, name, cursor)
        data = response.get('data') if isinstance(response, dict) else None
        repo = data.get('repository') if isinstance(data, dict) else None
        if not isinstance(repo, dict) or repo.get('nameWithOwner', '').casefold() != repository.casefold():
            raise ValueError('repository identity could not be verified')
        connection = repo.get('pullRequests')
        rate = data.get('rateLimit')
        if not isinstance(connection, dict) or not isinstance(connection.get('nodes'), list) or not isinstance(rate, dict):
            raise ValueError('incomplete pull request connection')
        page_info = connection.get('pageInfo')
        if not isinstance(page_info, dict) or type(page_info.get('hasNextPage')) is not bool:
            raise ValueError('invalid pagination metadata')
        following = page_info.get('endCursor') if page_info['hasNextPage'] else None
        if page_info['hasNextPage'] and (not isinstance(following, str) or not following or following == cursor or following in seen):
            raise ValueError('missing or repeated pagination cursor')
        filename = f'pr-reviews-{len(manifest["pages"]) + 1:05d}.json'
        page_path = directory / filename
        common.atomic_json(page_path, response)
        manifest['pages'].append({'file': filename, 'sha256': common.digest(page_path), 'cursor': cursor,
                                  'count': len(connection['nodes']), 'totalCount': connection.get('totalCount'),
                                  'capturedAt': common.now()})
        manifest['cursor'] = following
        manifest['complete'] = not page_info['hasNextPage']
        if manifest['complete']:
            manifest['finishedAt'] = common.now()
        common.atomic_json(path, manifest)
        seen.add(cursor)
        pages_this_run += 1
        if not manifest['complete'] and isinstance(rate.get('remaining'), int) and rate['remaining'] < 100:
            raise RuntimeError('GraphQL rate budget low; checkpoint retained')
    return manifest


def summarize(directory, manifest):
    prs, numbers = [], set()
    for page in manifest['pages']:
        response = common.read_json(directory / page['file'])
        for pr in response['data']['repository']['pullRequests']['nodes']:
            if type(pr.get('number')) is not int or pr['number'] in numbers:
                raise ValueError('missing or duplicate PR number; snapshot requires investigation')
            numbers.add(pr['number'])
            prs.append(pr)
    incomplete = []
    for pr in prs:
        for field in ('reviews', 'reviewRequests', 'reviewThreads', 'timelineItems'):
            connection = pr.get(field)
            if not isinstance(connection, dict) or not isinstance(connection.get('nodes'), list) or not isinstance(connection.get('pageInfo'), dict):
                raise ValueError(f'missing {field} for PR {pr["number"]}')
            total = connection.get('totalCount')
            if type(total) is not int or type(connection['pageInfo'].get('hasNextPage')) is not bool:
                raise ValueError(f'invalid {field} coverage for PR {pr["number"]}')
            # GitHub's filtered timeline totalCount can count events outside
            # itemTypes; only its pageInfo applies to filtered coverage.
            if connection['pageInfo']['hasNextPage'] or (field != 'timelineItems' and total != len(connection['nodes'])):
                incomplete.append({'number': pr['number'], 'connection': field, 'observed': len(connection['nodes']), 'total': total})
    totals = sorted({p['totalCount'] for p in manifest['pages'] if type(p['totalCount']) is int})
    count_match = len(totals) == 1 and totals[0] == len(prs)
    connection_status = 'complete' if manifest['complete'] and count_match and not incomplete else 'partial'
    review_states = Counter(node.get('state', 'unknown') for pr in prs for node in pr['reviews']['nodes'] if isinstance(node, dict))
    pr_states = Counter(pr.get('state', 'unknown') for pr in prs)
    timeline_types = Counter(node.get('__typename', 'unknown') for pr in prs for node in pr['timelineItems']['nodes'] if isinstance(node, dict))
    return {'repository': manifest['repository'], 'outerPaginationComplete': manifest['complete'],
            'pages': len(manifest['pages']), 'observedPullRequests': len(prs), 'reportedTotals': totals,
            'reportedCountMatches': count_match, 'queriedConnectionsStatus': connection_status,
            'nestedConnectionsIncomplete': incomplete,
            'pullRequestStates': dict(sorted(pr_states.items())),
            'reviewRecords': sum(len(pr['reviews']['nodes']) for pr in prs),
            'reviewStates': dict(sorted(review_states.items())),
            'reviewTimelineEvents': dict(sorted(timeline_types.items())),
            'limitations': ['Not a transactional snapshot.', 'Timeline events are collected but not reconstructed into current or historical decisions.',
                            'Review eligibility, approvals, policy, and historical resolution are not evaluated.',
                            'Nested connections listed as incomplete require additional pagination.']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, help='owner/name')
    parser.add_argument('--output', type=Path, required=True, help='private checkpoint directory')
    parser.add_argument('--max-pages', type=int, default=200)
    args = parser.parse_args()
    try:
        manifest = capture(args.output, args.repo, max_pages=args.max_pages)
        summary = summarize(args.output, manifest)
        common.atomic_json(args.output / 'pr-review-summary.json', summary)
        print(json.dumps(summary, indent=2))
        if summary['queriedConnectionsStatus'] != 'complete':
            return 2
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, KeyError, TypeError) as error:
        print(f'capture incomplete: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
