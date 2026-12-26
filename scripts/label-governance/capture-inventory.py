#!/usr/bin/env python3
"""Capture paginated GitHub REST issue and label lists with local checkpoints.

This tool makes GET requests only. Its results are not a transactional snapshot
and do not include review history, Projects, or branch protection.
"""
import argparse
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse


def now():
    return datetime.now(timezone.utc).isoformat()


def atomic_json(path, value):
    temporary = path.with_name(path.name + '.partial')
    with temporary.open('w', encoding='utf-8') as stream:
        json.dump(value, stream, ensure_ascii=False, sort_keys=True)
        stream.write('\n')
    os.replace(temporary, path)


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_url(url, repository, repo_id, category):
    parsed = urlparse(url)
    expected = {f'/repos/{repository}/{category}', f'/repositories/{repo_id}/{category}'}
    if (parsed.scheme != 'https' or parsed.netloc != 'api.github.com' or parsed.path not in expected
            or parsed.username is not None or parsed.password is not None or parsed.fragment):
        raise ValueError('pagination link leaves the selected GitHub repository endpoint')


def request(endpoint, attempts=3):
    for attempt in range(attempts):
        try:
            result = subprocess.run(['gh', 'api', '--include', endpoint], capture_output=True, text=True, timeout=45)
        except subprocess.TimeoutExpired:
            result = None
        if result is not None and result.returncode == 0:
            return result.stdout
        if attempt + 1 < attempts:
            time.sleep(2 ** attempt)
    raise RuntimeError('GitHub request failed after bounded retries; verify authentication, permissions and rate limits')


def response_parts(raw):
    try:
        header, body = raw.split('\n\n', 1)
        lines = header.splitlines()
        if not re.match(r'^HTTP/\S+ 200\b', lines[0]):
            raise ValueError('non-success response')
        headers = {}
        for line in lines[1:]:
            if ':' in line:
                key, value = line.split(':', 1)
                headers[key.lower()] = value.strip()
        return headers, json.loads(body)
    except (IndexError, ValueError) as error:
        raise ValueError('invalid GitHub API response') from error


def next_link(headers):
    links = re.findall(r'<([^>]+)>\s*;\s*rel="([^"]+)"', headers.get('link', ''))
    matches = [url for url, rel in links if rel == 'next']
    if len(matches) > 1:
        raise ValueError('multiple next links in response')
    return matches[0] if matches else None


def capture(directory, repository, repo_id, category, fetch=request, max_pages=200):
    if category not in ('issues', 'labels'):
        raise ValueError('unsupported category')
    if type(max_pages) is not int or max_pages < 1:
        raise ValueError('page budget must be a positive integer')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if directory.is_symlink() or stat.S_IMODE(directory.stat().st_mode) & 0o077:
        raise ValueError('checkpoint directory must not be a symlink or accessible by group or others')
    manifest_path = directory / f'{category}-manifest.json'
    initial = f'https://api.github.com/repos/{repository}/{category}?per_page=100'
    if category == 'issues':
        initial += '&state=all'
    if manifest_path.exists():
        manifest = read_json(manifest_path)
        if manifest.get('repository') != repository or manifest.get('repositoryId') != repo_id or manifest.get('category') != category:
            raise ValueError('checkpoint belongs to another repository or category')
        for index, page in enumerate(manifest['pages'], 1):
            expected_name = f'{category}-{index:05d}.json'
            if page['file'] != expected_name or digest(directory / expected_name) != page['sha256']:
                raise ValueError('checkpoint page is missing, out of sequence, or modified')
            data = read_json(directory / expected_name)
            if not isinstance(data, list) or len(data) != page['count']:
                raise ValueError('checkpoint page count does not match its manifest')
            check_url(page['url'], repository, repo_id, category)
    else:
        manifest = {'schemaVersion': 1, 'repository': repository, 'repositoryId': repo_id,
                    'category': category, 'startedAt': now(), 'pages': [], 'next': initial, 'complete': False}
        atomic_json(manifest_path, manifest)
    seen_urls = {page['url'] for page in manifest['pages']}
    pages_this_run = 0
    while manifest['next']:
        if pages_this_run >= max_pages:
            raise RuntimeError('page budget reached; checkpoint saved for resumption')
        url = manifest['next']
        check_url(url, repository, repo_id, category)
        if url in seen_urls:
            raise ValueError('pagination cursor repeated')
        headers, data = response_parts(fetch(url))
        if not isinstance(data, list):
            raise ValueError('expected an array response')
        following = next_link(headers)
        if following:
            check_url(following, repository, repo_id, category)
            if following == url or following in seen_urls:
                raise ValueError('pagination cursor repeated')
        filename = f'{category}-{len(manifest["pages"]) + 1:05d}.json'
        page_path = directory / filename
        atomic_json(page_path, data)
        manifest['pages'].append({'file': filename, 'url': url, 'count': len(data), 'sha256': digest(page_path), 'capturedAt': now()})
        manifest['next'] = following
        manifest['complete'] = following is None
        if manifest['complete']:
            manifest['finishedAt'] = now()
        atomic_json(manifest_path, manifest)
        seen_urls.add(url)
        pages_this_run += 1
        if following and headers.get('x-ratelimit-remaining') == '0':
            raise RuntimeError('API rate limit exhausted; checkpoint saved for resumption')
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, help='owner/name')
    parser.add_argument('--output', required=True, type=Path, help='private checkpoint directory')
    parser.add_argument('--max-pages', type=int, default=200, help='maximum pages per category per invocation')
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', args.repo):
        parser.error('invalid repository name')
    try:
        _, repository = response_parts(request(f'https://api.github.com/repos/{args.repo}'))
        if not isinstance(repository, dict) or type(repository.get('id')) is not int:
            raise ValueError('repository identity could not be verified')
        if not isinstance(repository.get('full_name'), str) or repository['full_name'].casefold() != args.repo.casefold():
            raise ValueError('repository identity does not match the requested repository')
        repo_id = repository['id']
        for category in ('labels', 'issues'):
            manifest = capture(args.output, args.repo, repo_id, category, max_pages=args.max_pages)
            pages = manifest['pages']
            items = []
            for page in pages:
                items.extend(read_json(args.output / page['file']))
            atomic_json(args.output / f'{category}.json', items)
            print(f'{category}: {len(items)} records in {len(pages)} pages; terminal page observed')
        print('Concurrent changes can affect pagination; additional cross-checks are required.')
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, KeyError) as error:
        print(f'capture incomplete: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
