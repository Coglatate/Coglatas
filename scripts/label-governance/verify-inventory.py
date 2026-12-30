#!/usr/bin/env python3
"""Verify completed local inventory checkpoint pages without GitHub writes."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse


def verify_category(directory, manifest, category, repository, repository_id):
    if (not isinstance(manifest, dict) or manifest.get('schemaVersion') != 1
            or manifest.get('category') != category or manifest.get('repository') != repository
            or type(manifest.get('repositoryId')) is not int or manifest['repositoryId'] != repository_id
            or manifest.get('complete') is not True or manifest.get('next') is not None):
        raise ValueError(f'{category}: incomplete or mismatched manifest')
    pages = manifest.get('pages')
    if not isinstance(pages, list) or not pages:
        raise ValueError(f'{category}: no captured pages')
    records, seen_urls = [], set()
    for index, page in enumerate(pages, 1):
        filename = f'{category}-{index:05d}.json'
        if not isinstance(page, dict) or page.get('file') != filename:
            raise ValueError(f'{category}: invalid page sequence')
        url = page.get('url')
        if not isinstance(url, str):
            raise ValueError(f'{category}: missing page URL')
        parsed = urlparse(url)
        paths = {f'/repos/{repository}/{category}', f'/repositories/{repository_id}/{category}'}
        if (parsed.scheme != 'https' or parsed.netloc != 'api.github.com' or parsed.path not in paths
                or parsed.username is not None or parsed.password is not None or parsed.fragment or url in seen_urls):
            raise ValueError(f'{category}: invalid or repeated page URL')
        seen_urls.add(url)
        path = directory / filename
        if path.is_symlink() or not path.is_file():
            raise ValueError(f'{category}: missing or symlinked page')
        raw = path.read_bytes()
        expected = page.get('sha256')
        if not isinstance(expected, str) or not re.fullmatch(r'[0-9a-f]{64}', expected):
            raise ValueError(f'{category}: invalid page digest')
        if hashlib.sha256(raw).hexdigest() != expected:
            raise ValueError(f'{category}: page digest mismatch')
        content = json.loads(raw)
        if not isinstance(content, list) or type(page.get('count')) is not int or page['count'] != len(content):
            raise ValueError(f'{category}: page count mismatch')
        records.extend(content)
    return records


def read_verified(directory, repository, repository_id):
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository) or type(repository_id) is not int or repository_id <= 0:
        raise ValueError('invalid repository identity')
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError('invalid checkpoint directory')
    records = {}
    for category in ('labels', 'issues'):
        path = directory / f'{category}-manifest.json'
        if path.is_symlink() or not path.is_file():
            raise ValueError(f'{category}: missing or symlinked manifest')
        manifest = json.loads(path.read_bytes())
        records[category] = verify_category(directory, manifest, category, repository, repository_id)
    names = set()
    for label in records['labels']:
        if not isinstance(label, dict) or not isinstance(label.get('name'), str) or not label['name']:
            raise ValueError('invalid label record')
        name = label['name'].casefold()
        if name in names:
            raise ValueError('duplicate label name')
        names.add(name)
    numbers = set()
    for item in records['issues']:
        if not isinstance(item, dict) or type(item.get('number')) is not int or item['number'] <= 0:
            raise ValueError('invalid issue or pull request record')
        if item['number'] in numbers:
            raise ValueError('duplicate issue or pull request number')
        numbers.add(item['number'])
    summary = {'repository': repository, 'repositoryId': repository_id, 'labels': len(names),
            'issuesAndPullRequests': len(numbers), 'mode': 'local-read-only',
            'limitations': ['Manifest metadata and pagination links are not authenticated by this verification.',
                            'Concurrent changes can affect coverage; this is not an atomic snapshot.',
                            'This does not verify review, policy, project, external dependency, or migration readiness.']}
    return summary, records


def verify(directory, repository, repository_id):
    return read_verified(directory, repository, repository_id)[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--repo', required=True)
    parser.add_argument('--repo-id', type=int, required=True, help='independently verified GitHub repository ID')
    args = parser.parse_args()
    try:
        result = verify(args.directory, args.repo, args.repo_id)
    except (OSError, ValueError, TypeError) as error:
        print(f'checkpoint verification failed: {error}', file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, indent=2, sort_keys=True)
    print()
    return 0


if __name__ == '__main__':
    sys.exit(main())
