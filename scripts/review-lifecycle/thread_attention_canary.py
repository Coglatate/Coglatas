#!/usr/bin/env python3
"""Bounded, opt-in unresolved-thread attention canary for one open PR."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote

REPO = 'Coglatate/Coglatas'
REPO_ID = 1261244608
LABEL = 'review-attention: unresolved-conversations'
ROOT = Path(__file__).resolve().parents[2]
QUERY = '''query($number:Int!, $cursor:String) {
  rateLimit { remaining }
  repository(owner:"Coglatate",name:"Coglatas") {
    databaseId nameWithOwner
    pullRequest(number:$number) {
      id number state headRefOid updatedAt
      reviewThreads(first:100,after:$cursor) {
        totalCount pageInfo { hasNextPage endCursor } nodes { id isResolved }
      }
    }
  }
}'''


class GitHub:
    def request(self, arguments, payload=None, attempts=3):
        category = 'unknown'
        for attempt in range(attempts):
            try:
                result = subprocess.run(['gh', 'api', *arguments], input=payload, text=True, encoding='utf-8',
                                        capture_output=True, timeout=60, check=False)
                if result.returncode == 0:
                    return json.loads(result.stdout)
                match = re.search(r'HTTP (4[0-9]{2}|5[0-9]{2})\b', result.stderr)
                category = ('http-' + match.group(1)) if match else 'process-failure'
            except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
                category = 'timeout' if isinstance(error, subprocess.TimeoutExpired) else 'transport-or-response'
                pass
            if attempt + 1 < attempts:
                time.sleep(2 ** attempt)
        raise RuntimeError('GitHub API request failed or outcome is uncertain (' + category + ')')

    def threads(self, number, cursor):
        args = ['graphql', '-f', f'query={QUERY}', '-F', f'number={number}']
        if cursor is not None:
            args += ['-f', f'cursor={cursor}']
        return self.request(args)

    def labels(self, number):
        pages = self.request(['--paginate', '--slurp', f'repos/{REPO}/issues/{number}/labels?per_page=100'])
        if not isinstance(pages, list) or any(not isinstance(page, list) for page in pages):
            raise ValueError('invalid label pagination')
        return [entry for page in pages for entry in page]

    def definition(self):
        return self.request([f'repos/{REPO}/labels/{quote(LABEL, safe="")}'])

    def add(self, number):
        self.request(['--method', 'POST', f'repos/{REPO}/issues/{number}/labels', '--input', '-'],
                     payload=json.dumps({'labels': [LABEL]}), attempts=1)


def snapshot(api, number, max_pages=20):
    if type(number) is not int or number < 1 or type(max_pages) is not int or max_pages < 1:
        raise ValueError('invalid PR number or page budget')
    cursor, seen_cursors, seen_threads, identity, total = None, set(), {}, None, None
    for _ in range(max_pages):
        if cursor in seen_cursors:
            raise ValueError('repeated review-thread cursor')
        seen_cursors.add(cursor)
        response = api.threads(number, cursor)
        if not isinstance(response, dict) or response.get('errors'):
            raise ValueError('partial GraphQL response')
        try:
            data = response['data']
            repo, rate = data['repository'], data['rateLimit']['remaining']
            pr = repo['pullRequest']
            connection = pr['reviewThreads']
            current = (pr['id'], pr['number'], pr['state'], pr['headRefOid'], pr['updatedAt'])
            if (repo['databaseId'] != REPO_ID or repo['nameWithOwner'] != REPO
                    or current[1] != number or current[2] != 'OPEN'
                    or not all(isinstance(current[i], str) and current[i] for i in (0, 3, 4))
                    or type(rate) is not int or rate < 20):
                raise ValueError('repository, PR, or rate evidence unavailable')
            if identity is not None and identity != current:
                raise ValueError('PR changed during pagination')
            identity = current
            page_total, nodes, page = connection['totalCount'], connection['nodes'], connection['pageInfo']
            if (type(page_total) is not int or page_total < 0 or not isinstance(nodes, list)
                    or type(page['hasNextPage']) is not bool or (total is not None and total != page_total)):
                raise ValueError('incomplete review-thread evidence')
            total = page_total
            for node in nodes:
                if (not isinstance(node, dict) or not isinstance(node.get('id'), str) or not node['id']
                        or type(node.get('isResolved')) is not bool or node['id'] in seen_threads):
                    raise ValueError('invalid or duplicated review thread')
                seen_threads[node['id']] = node['isResolved']
            if not page['hasNextPage']:
                if len(seen_threads) != total:
                    raise ValueError('review-thread total mismatch')
                return {'number': number, 'id': identity[0], 'head': identity[3], 'updatedAt': identity[4],
                        'threads': sorted(seen_threads.items())}
            cursor = page['endCursor']
            if not isinstance(cursor, str) or not cursor:
                raise ValueError('missing review-thread cursor')
        except (KeyError, TypeError) as error:
            raise ValueError('missing review-thread evidence') from error
    raise ValueError('review-thread page budget exhausted')


def names(labels):
    if not isinstance(labels, list):
        raise ValueError('invalid label evidence')
    values = []
    for label in labels:
        if not isinstance(label, dict) or not isinstance(label.get('name'), str) or not label['name']:
            raise ValueError('invalid label name')
        values.append(label['name'])
    if len({name.casefold() for name in values}) != len(values):
        raise ValueError('duplicate label names')
    return sorted(values)


def run(api, number, registry, apply, emit):
    first = snapshot(api, number)
    before = names(api.labels(number))
    unresolved = sum(not resolved for _, resolved in first['threads'])
    if not unresolved:
        return {'status': 'manual-removal-review' if LABEL in before else 'unchanged',
                'number': number, 'unresolvedThreads': 0}
    if LABEL in before:
        return {'status': 'unchanged', 'number': number, 'unresolvedThreads': unresolved}
    if any(name.casefold() == LABEL.casefold() for name in before):
        raise ValueError('case-variant label conflict')
    if not apply:
        return {'status': 'planned', 'number': number, 'unresolvedThreads': unresolved, 'add': [LABEL]}
    entries = [entry for entry in registry['labels'] if entry['name'] == LABEL]
    if (registry.get('status') != 'active' or len(entries) != 1 or entries[0].get('lifecycle') != 'active'
            or entries[0].get('automationOwner') != 'review-thread-attention'):
        raise ValueError('review-thread label ownership and activation are not approved')
    desired = entries[0]
    namespace_policy = registry['namespacePolicies'][desired['namespace']]
    if namespace_policy.get('protected') is not False or 'pull-request' not in namespace_policy.get('appliesTo', []):
        raise ValueError('label namespace is protected or does not apply to pull requests')
    definition = api.definition()
    expected_color = namespace_policy['color']
    if (not isinstance(definition, dict) or definition.get('name') != LABEL
            or not isinstance(definition.get('color'), str) or definition['color'].upper() != expected_color.upper()
            or definition.get('description') != desired['description']):
        raise ValueError('live label metadata differs from approved registry')
    if snapshot(api, number) != first or names(api.labels(number)) != before:
        raise ValueError('PR or labels changed before write')
    registry_digest = hashlib.sha256(json.dumps(registry, sort_keys=True, separators=(',', ':'),
                                                ensure_ascii=False).encode('utf-8')).hexdigest()
    emit({'event': 'before-write', 'number': number, 'nodeId': first['id'], 'head': first['head'], 'beforeLabels': before,
          'unresolvedThreads': unresolved, 'intendedAdditions': [LABEL], 'registrySha256': registry_digest,
          'reason': 'Complete current native review-thread evidence contains unresolved threads.',
          'runId': os.environ.get('GITHUB_RUN_ID')})
    phase = 'post'
    try:
        api.add(number)
        phase = 'post-write-read'
        after, after_labels = snapshot(api, number), names(api.labels(number))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        emit({'event': 'write-outcome-uncertain', 'number': number, 'phase': phase})
        raise
    if (any(after[field] != first[field] for field in ('number', 'id', 'head', 'threads'))
            or set(after_labels) != set(before) | {LABEL}):
        emit({'event': 'postcondition-drift', 'number': number, 'afterLabels': after_labels})
        raise RuntimeError('concurrent change requires manual reconciliation')
    return {'event': 'after-write', 'status': 'write-accepted-and-observed', 'number': number, 'nodeId': first['id'],
            'head': first['head'], 'unresolvedThreads': unresolved, 'beforeLabels': before,
            'afterLabels': after_labels, 'registrySha256': registry_digest, 'runId': os.environ.get('GITHUB_RUN_ID'),
            'limitations': ['No atomic compare-and-swap exists; another actor may have added the same label.',
                            'No review approval, reviewer eligibility, or merge policy is inferred.']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--number', required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        if os.environ.get('GITHUB_REPOSITORY') != REPO or not re.fullmatch(r'[1-9][0-9]{0,8}', args.number):
            raise ValueError('invalid repository or PR number')
        registry = json.loads((ROOT / '.github/labels/registry.json').read_text(encoding='utf-8'))
        result = run(GitHub(), int(args.number), registry, args.apply,
                     lambda value: print(json.dumps(value, sort_keys=True), flush=True))
        print(json.dumps(result, sort_keys=True), flush=True)
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'review-thread canary stopped: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())



