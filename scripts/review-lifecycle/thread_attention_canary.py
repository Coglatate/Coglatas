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
from copy import deepcopy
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


class LabelPostFailure(RuntimeError):
    def __init__(self, category, **evidence):
        super().__init__(f'GitHub label POST failed or outcome is uncertain ({category})')
        self.diagnostics = {'category': category, **evidence}


def label_post_response(output):
    head, separator, body = output.replace('\r\n', '\n').partition('\n\n')
    lines = head.splitlines()
    status = re.fullmatch(r'HTTP/\d(?:\.\d)? ([1-5][0-9]{2})(?: .*)?', lines[0]) if lines else None
    if not separator or not status:
        return None, {}, output
    headers = {}
    for line in lines[1:]:
        name, colon, value = line.partition(':')
        if colon:
            headers.setdefault(name.lower(), []).append(value.strip())
    return int(status[1]), headers, body


def label_post_failure(status, headers, stderr):
    match = re.fullmatch(r'gh: ([^\r\n]+) \(HTTP ([45][0-9]{2})\)', stderr.strip())
    reported_status = int(match[2]) if match else None
    code = status if status is not None else reported_status
    evidence = {'response': 'uncertain'}
    if status in (400, 401, 403, 404, 405, 422, 429) and reported_status in (None, status):
        evidence['response'] = 'http-rejected'
    request_ids = headers.get('x-github-request-id', [])
    if len(request_ids) == 1 and re.fullmatch(r'[0-9A-Fa-f]{4,12}(?::[0-9A-Fa-f]{4,12}){3,4}', request_ids[0]):
        evidence['requestId'] = request_ids[0]
    permissions = {
        field.strip().lower()
        for value in headers.get('x-accepted-github-permissions', [])
        for field in re.split('[,;]', value)
    }
    for permission in ('issues', 'pull_requests'):
        if f'{permission}=write' in permissions:
            evidence.setdefault('acceptedWritePermissions', []).append(permission)
    if headers.get('x-ratelimit-remaining') == ['0']:
        evidence['rateLimitExhausted'] = True
    retry_after = headers.get('retry-after', [])
    if len(retry_after) == 1 and re.fullmatch(r'[1-9][0-9]{0,9}', retry_after[0]):
        evidence['retryAfterPresent'] = True
    if match and code == reported_status and code in (403, 429):
        message = match[1].lower()
        if message.startswith('resource not accessible by integration'):
            evidence['githubError'] = 'resource-not-accessible-by-integration'
        elif 'secondary rate limit' in message:
            evidence['githubError'] = 'secondary-rate-limit'
        elif 'api rate limit exceeded' in message:
            evidence['githubError'] = 'primary-rate-limit'
        elif message == 'forbidden':
            evidence['githubError'] = 'forbidden'
    category = f'http-{code}' if code is not None and 400 <= code < 600 else 'process-failure'
    return LabelPostFailure(category, **evidence)


class GitHub:
    def post_label(self, number, label):
        try:
            result = subprocess.run(
                ['gh', 'api', '--include', '--method', 'POST', f'repos/{REPO}/issues/{number}/labels',
                 '--input', '-'],
                input=json.dumps({'labels': [label]}), text=True, encoding='utf-8',
                capture_output=True, timeout=60, check=False,
            )
            status, headers, body = label_post_response(result.stdout)
            if result.returncode == 0 and (status is None or 200 <= status < 300):
                return json.loads(body)
            failure = label_post_failure(status, headers, result.stderr)
        except subprocess.TimeoutExpired:
            failure = LabelPostFailure('timeout', response='uncertain')
        except (OSError, ValueError):
            failure = LabelPostFailure('transport-or-response', response='uncertain')
        raise failure

    def request(self, arguments, payload=None, attempts=3, allow_empty=False):
        category = 'unknown'
        for attempt in range(attempts):
            try:
                result = subprocess.run(['gh', 'api', *arguments], input=payload, text=True, encoding='utf-8',
                                        capture_output=True, timeout=60, check=False)
                if result.returncode == 0:
                    if allow_empty and not result.stdout.strip():
                        return None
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
        self.post_label(number, LABEL)

    def remove_label(self, number, label):
        self.request(['--method', 'DELETE', f'repos/{REPO}/issues/{number}/labels/{quote(label, safe="")}'],
                     attempts=1, allow_empty=True)

    def assert_current_revision(self):
        expected = os.environ.get('GITHUB_SHA', '')
        if not re.fullmatch(r'[0-9a-f]{40}', expected):
            raise ValueError('trusted workflow revision is unavailable')
        try:
            local = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], capture_output=True,
                                   text=True, check=True, timeout=30).stdout.strip()
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError('checked-out revision is unavailable') from error
        remote = self.request([f'repos/{REPO}/commits/main'])
        if local != expected or not isinstance(remote, dict) or remote.get('sha') != expected:
            raise ValueError('policy revision is not the current trusted main')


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


def remove_obsolete(api, number, registry, label, owner, first, before, evidence_key, observe, definition, apply, emit):
    """Remove one obsolete derived label only under an explicit exclusive-ownership policy."""
    registry, first, before = deepcopy(registry), deepcopy(first), list(before)
    evidence = first.get(evidence_key)
    if (evidence_key == 'threads' and (not isinstance(evidence, list)
            or any(not isinstance(thread, (list, tuple)) or len(thread) != 2 or thread[1] is not True
                   for thread in evidence))
            or evidence_key == 'requests' and evidence != []
            or evidence_key not in ('threads', 'requests')):
        raise ValueError('complete evidence does not establish obsolete attention')
    if label not in before:
        return {'status': 'unchanged', 'number': number}
    entries = [entry for entry in registry['labels'] if entry.get('name') == label]
    if not apply or len(entries) != 1 or entries[0].get('removalPolicy') != 'exclusive-automation':
        return {'status': 'manual-removal-review', 'number': number}
    entry = entries[0]
    policy = registry['namespacePolicies'][entry['namespace']]
    if (registry.get('status') != 'active' or entry.get('lifecycle') != 'active'
            or entry.get('automationOwner') != owner or policy.get('protected') is not False
            or policy.get('derived') is not True or policy.get('manualAssignable') is not False
            or 'pull-request' not in policy.get('appliesTo', [])):
        raise ValueError('exclusive automatic removal is not approved')
    actual = deepcopy(definition())
    if (not isinstance(actual, dict) or actual.get('name') != label
            or not isinstance(actual.get('color'), str) or actual['color'].upper() != policy['color'].upper()
            or actual.get('description') != entry['description']):
        raise ValueError('live label metadata differs from approved registry')
    if observe(api, number) != first or names(api.labels(number)) != before:
        raise ValueError('PR or labels changed before removal')
    api.assert_current_revision()
    registry_sha = hashlib.sha256(json.dumps(registry, sort_keys=True, separators=(',', ':'),
                                             ensure_ascii=False).encode('utf-8')).hexdigest()
    emit({'event': 'before-write', 'number': number, 'nodeId': first['id'], 'head': first['head'],
          'beforeLabels': list(before), 'intendedRemovals': [label], 'registrySha256': registry_sha,
          'runId': os.environ.get('GITHUB_RUN_ID'), 'reason': 'Complete native evidence no longer requires attention.'})
    if (observe(api, number) != first or names(api.labels(number)) != before
            or definition() != actual):
        raise ValueError('PR, labels or label metadata changed after removal intent')
    api.assert_current_revision()
    try:
        api.remove_label(number, label)
        after, after_labels = observe(api, number), names(api.labels(number))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        emit({'event': 'write-outcome-uncertain', 'number': number})
        raise
    if (any(after[field] != first[field] for field in ('number', 'id', 'head', evidence_key))
            or set(after_labels) != set(before) - {label}):
        emit({'event': 'postcondition-drift', 'number': number, 'afterLabels': after_labels})
        raise RuntimeError('concurrent change requires manual reconciliation')
    return {'event': 'after-write', 'status': 'removal-accepted-and-observed', 'number': number,
            'nodeId': first['id'], 'head': first['head'], 'beforeLabels': before,
            'afterLabels': after_labels, 'registrySha256': registry_sha, 'runId': os.environ.get('GITHUB_RUN_ID'),
            'limitations': ['GitHub label writes are not atomic compare-and-swap operations.']}


def run(api, number, registry, apply, emit):
    first = snapshot(api, number)
    before = names(api.labels(number))
    unresolved = sum(not resolved for _, resolved in first['threads'])
    if not unresolved:
        result = remove_obsolete(api, number, registry, LABEL, 'review-thread-attention', first, before,
                                 'threads', snapshot, api.definition, apply, emit)
        return {**result, 'unresolvedThreads': 0}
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
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        receipt = {'event': 'write-outcome-uncertain', 'number': number, 'phase': phase}
        if phase == 'post' and isinstance(error, LabelPostFailure):
            receipt['postDiagnostics'] = error.diagnostics
        emit(receipt)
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



