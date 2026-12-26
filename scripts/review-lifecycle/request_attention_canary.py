#!/usr/bin/env python3
"""Bounded, opt-in outstanding-review-request canary for one open PR."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

from thread_attention_canary import GitHub, LabelPostFailure, REPO, REPO_ID, names, remove_obsolete

ROOT = Path(__file__).resolve().parents[2]
LABEL = 'review-attention: outstanding-request'
QUERY = '''query($number:Int!, $cursor:String) {
  rateLimit { remaining }
  repository(owner:"Coglatate",name:"Coglatas") {
    databaseId nameWithOwner
    pullRequest(number:$number) {
      id number state headRefOid updatedAt
      reviewRequests(first:100,after:$cursor) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { id requestedReviewer { __typename ... on Node { id } } }
      }
    }
  }
}'''


class RequestAPI(GitHub):
    def requests(self, number, cursor):
        args = ['graphql', '-f', f'query={QUERY}', '-F', f'number={number}']
        if cursor is not None:
            args += ['-f', f'cursor={cursor}']
        return self.request(args)

    def request_definition(self):
        return self.request([f'repos/{REPO}/labels/{quote(LABEL, safe="")}'])

    def add_request_attention(self, number):
        self.post_label(number, LABEL)


def snapshot(api, number, max_pages=20):
    if type(number) is not int or number < 1 or type(max_pages) is not int or max_pages < 1:
        raise ValueError('invalid PR number or page budget')
    cursor, seen_cursors, requests, identity, total = None, set(), {}, None, None
    for _ in range(max_pages):
        if cursor in seen_cursors:
            raise ValueError('repeated review-request cursor')
        seen_cursors.add(cursor)
        response = api.requests(number, cursor)
        if not isinstance(response, dict) or response.get('errors'):
            raise ValueError('partial GraphQL response')
        try:
            data, repo = response['data'], response['data']['repository']
            rate, pr = data['rateLimit']['remaining'], repo['pullRequest']
            conn = pr['reviewRequests']
            current = (pr['id'], pr['number'], pr['state'], pr['headRefOid'], pr['updatedAt'])
            if (repo['databaseId'] != REPO_ID or repo['nameWithOwner'] != REPO or current[1] != number
                    or current[2] != 'OPEN' or not all(isinstance(current[i], str) and current[i] for i in (0, 3, 4))
                    or type(rate) is not int or rate < 20):
                raise ValueError('repository, PR, or rate evidence unavailable')
            if identity is not None and current != identity:
                raise ValueError('PR changed during request pagination')
            identity = current
            count, nodes, page = conn['totalCount'], conn['nodes'], conn['pageInfo']
            if (type(count) is not int or count < 0 or not isinstance(nodes, list)
                    or type(page['hasNextPage']) is not bool or (total is not None and total != count)):
                raise ValueError('incomplete review-request evidence')
            total = count
            for node in nodes:
                reviewer = node.get('requestedReviewer') if isinstance(node, dict) else None
                if (not isinstance(node, dict) or not isinstance(node.get('id'), str) or not node['id']
                        or node['id'] in requests or not isinstance(reviewer, dict)
                        or not isinstance(reviewer.get('id'), str) or not reviewer['id']
                        or reviewer.get('__typename') not in ('User', 'Team', 'Bot', 'EnterpriseTeam', 'Mannequin')):
                    raise ValueError('invalid or unavailable review-request identity')
                requests[node['id']] = (reviewer['__typename'], reviewer['id'])
            if not page['hasNextPage']:
                if len(requests) != total:
                    raise ValueError('review-request total mismatch')
                return {'number': number, 'id': identity[0], 'head': identity[3], 'updatedAt': identity[4],
                        'requests': sorted(requests.items())}
            cursor = page['endCursor']
            if not isinstance(cursor, str) or not cursor:
                raise ValueError('missing review-request cursor')
        except (KeyError, TypeError) as error:
            raise ValueError('missing review-request evidence') from error
    raise ValueError('review-request page budget exhausted')


def run(api, number, registry, apply, emit):
    first = snapshot(api, number)
    before = names(api.labels(number))
    count = len(first['requests'])
    if not count:
        result = remove_obsolete(api, number, registry, LABEL, 'review-request-attention', first, before,
                                 'requests', snapshot, api.request_definition, apply, emit)
        return {**result, 'requests': 0}
    if LABEL in before:
        return {'status': 'unchanged', 'number': number, 'requests': count}
    if any(name.casefold() == LABEL.casefold() for name in before):
        raise ValueError('case-variant label conflict')
    if not apply:
        return {'status': 'planned', 'number': number, 'requests': count, 'add': [LABEL]}
    entries = [entry for entry in registry['labels'] if entry['name'] == LABEL]
    if (registry.get('status') != 'active' or len(entries) != 1 or entries[0].get('lifecycle') != 'active'
            or entries[0].get('automationOwner') != 'review-request-attention'):
        raise ValueError('review-request label ownership and activation are not approved')
    desired = entries[0]
    namespace_policy = registry['namespacePolicies'][desired['namespace']]
    if namespace_policy.get('protected') is not False or 'pull-request' not in namespace_policy.get('appliesTo', []):
        raise ValueError('label namespace is protected or does not apply to pull requests')
    definition = api.request_definition()
    color = namespace_policy['color']
    if (not isinstance(definition, dict) or definition.get('name') != LABEL
            or not isinstance(definition.get('color'), str) or definition['color'].upper() != color.upper()
            or definition.get('description') != desired['description']):
        raise ValueError('live label metadata differs from approved registry')
    if snapshot(api, number) != first or names(api.labels(number)) != before:
        raise ValueError('PR or labels changed before write')
    registry_sha = hashlib.sha256(json.dumps(registry, sort_keys=True, separators=(',', ':'),
                                             ensure_ascii=False).encode('utf-8')).hexdigest()
    emit({'event': 'before-write', 'number': number, 'nodeId': first['id'], 'head': first['head'],
          'beforeLabels': before, 'requests': count, 'intendedAdditions': [LABEL],
          'registrySha256': registry_sha, 'runId': os.environ.get('GITHUB_RUN_ID'),
          'reason': 'Current native review requests remain outstanding.'})
    phase = 'post'
    try:
        api.add_request_attention(number)
        phase = 'post-write-read'
        after, after_labels = snapshot(api, number), names(api.labels(number))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        receipt = {'event': 'write-outcome-uncertain', 'number': number, 'phase': phase}
        if phase == 'post' and isinstance(error, LabelPostFailure):
            receipt['postDiagnostics'] = error.diagnostics
        emit(receipt)
        raise
    if (any(after[field] != first[field] for field in ('number', 'id', 'head', 'requests'))
            or set(after_labels) != set(before) | {LABEL}):
        emit({'event': 'postcondition-drift', 'number': number, 'afterLabels': after_labels})
        raise RuntimeError('concurrent change requires manual reconciliation')
    return {'event': 'after-write', 'status': 'write-accepted-and-observed', 'number': number,
            'nodeId': first['id'], 'head': first['head'], 'requests': count, 'beforeLabels': before,
            'afterLabels': after_labels, 'registrySha256': registry_sha, 'runId': os.environ.get('GITHUB_RUN_ID'),
            'limitations': ['Another actor may have added the label concurrently.',
                            'A request does not establish approval, reviewer eligibility, request age, or merge policy.']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--number', required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        if os.environ.get('GITHUB_REPOSITORY') != REPO or not re.fullmatch(r'[1-9][0-9]{0,8}', args.number):
            raise ValueError('invalid repository or PR number')
        registry = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
        result = run(RequestAPI(), int(args.number), registry, args.apply,
                     lambda value: print(json.dumps(value, sort_keys=True), flush=True))
        print(json.dumps(result, sort_keys=True), flush=True)
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'review-request canary stopped: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())


