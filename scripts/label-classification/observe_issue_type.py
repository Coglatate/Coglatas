#!/usr/bin/env python3
"""Read a single issue's native type, closure reason, and labels for review."""
import argparse
import json
import re
import subprocess
import sys

from classify_issue_type import classify_issue_type

QUERY = '''query($owner:String!, $repo:String!, $number:Int!) {
  repository(owner:$owner,name:$repo) { issue(number:$number) {
    number updatedAt state stateReason issueType { name }
    labels(first:100) { totalCount nodes { name } pageInfo { hasNextPage } }
  } }
}'''


def project_resolution(state, reason, labels_complete, names):
    if not labels_complete:
        return {'candidate': None, 'attention': True, 'reason': 'current labels incomplete'}
    if state != 'CLOSED' or reason != 'DUPLICATE':
        return {'candidate': None, 'attention': False, 'reason': 'no mapped native closure reason'}
    candidate = 'resolution: duplicate'
    existing = {name.strip().casefold() for name in names
                if re.match(r'^resolution\s*:', name.strip(), re.IGNORECASE)
                or name.strip().casefold() in {'duplicate', 'invalid', 'wontfix', 'superseded'}}
    if existing - {candidate}:
        return {'candidate': None, 'attention': True, 'reason': 'existing resolution requires review'}
    if candidate in existing:
        return {'candidate': None, 'attention': False, 'reason': 'resolution already present'}
    return {'candidate': candidate, 'attention': False, 'reason': 'native duplicate closure'}


def project(response, number):
    if not isinstance(response, dict) or response.get('errors'):
        raise ValueError('GraphQL response is incomplete or contains errors')
    try:
        issue = response['data']['repository']['issue']
        labels = issue['labels']
        nodes = labels['nodes']
        page = labels['pageInfo']
        native = issue['issueType']
        if issue['number'] != number or not isinstance(issue['updatedAt'], str):
            raise ValueError('unexpected issue identity or timestamp')
        if not isinstance(nodes, list) or type(labels['totalCount']) is not int or type(page['hasNextPage']) is not bool:
            raise ValueError('invalid label connection')
        names = [node['name'] for node in nodes]
        if any(not isinstance(name, str) or not name for name in names):
            raise ValueError('invalid label name')
        if native is not None and (not isinstance(native, dict) or not isinstance(native.get('name'), str)):
            raise ValueError('invalid issue type')
        native_name = native['name'] if native else None
        complete = not page['hasNextPage'] and len(names) == labels['totalCount']
        state, state_reason = issue['state'], issue['stateReason']
        if state not in ('OPEN', 'CLOSED') or (state_reason is not None and not isinstance(state_reason, str)):
            raise ValueError('invalid native issue state')
        proposal = classify_issue_type(native_name, verified=native_name is not None,
                                       labels_complete=complete, current_labels=names)
        return {'issue': number, 'issueUpdatedAt': issue['updatedAt'],
                'nativeType': native_name, 'labelsComplete': complete,
                'proposal': proposal, 'resolutionProposal': project_resolution(state, state_reason, complete, names),
                'issueState': state, 'issueStateReason': state_reason,
                'mode': 'observation-only', 'executable': False,
                'limitations': ['A null type is unknown or unset; it does not establish organization visibility.',
                                'The observation can become stale and does not authorize mutations.']}
    except (KeyError, TypeError, AttributeError) as exc:
        raise ValueError('missing or malformed issue evidence') from exc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, help='owner/repository')
    parser.add_argument('--issue', required=True, type=int)
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', args.repo) or args.issue <= 0:
        parser.error('invalid repository or issue number')
    owner, repo = args.repo.split('/')
    result = subprocess.run(['gh', 'api', 'graphql', '-f', 'query='+QUERY, '-f', 'owner='+owner,
                             '-f', 'repo='+repo, '-F', 'number='+str(args.issue)],
                            text=True, capture_output=True, timeout=60, check=False)
    if result.returncode:
        print('GitHub read failed; no proposal produced', file=sys.stderr)
        return 1
    try:
        evidence = project(json.loads(result.stdout), args.issue)
    except (ValueError, json.JSONDecodeError):
        print('GitHub returned incomplete or invalid evidence; no proposal produced', file=sys.stderr)
        return 1
    print(json.dumps(evidence, indent=2, sort_keys=True))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, subprocess.TimeoutExpired):
        print('GitHub read unavailable or timed out; no proposal produced', file=sys.stderr)
        sys.exit(1)
