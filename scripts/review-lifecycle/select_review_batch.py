#!/usr/bin/env python3
"""Select a bounded fair batch of open PRs using fresh read-only evidence."""
import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from thread_attention_canary import GitHub, REPO, REPO_ID

COUNT_QUERY = '''query { rateLimit { remaining } repository(owner:"Coglatate",name:"Coglatas") {
  databaseId nameWithOwner pullRequests(states:OPEN) { totalCount }
} }'''
MAX_PAGES = 20
MAX_BATCH = 30
SHARDS = 4


def count(api):
    response = api.request(['graphql', '-f', f'query={COUNT_QUERY}'])
    if not isinstance(response, dict) or response.get('errors'):
        raise ValueError('partial open-PR count evidence')
    try:
        data, repo = response['data'], response['data']['repository']
        total, rate = repo['pullRequests']['totalCount'], data['rateLimit']['remaining']
        if (repo['databaseId'] != REPO_ID or repo['nameWithOwner'] != REPO
                or type(total) is not int or total < 0 or type(rate) is not int or rate < 100):
            raise ValueError('repository, count or rate evidence unavailable')
        return total
    except (KeyError, TypeError) as error:
        raise ValueError('incomplete open-PR count evidence') from error


def collect(api):
    before = count(api)
    numbers = []
    for page in range(1, MAX_PAGES + 1):
        rows = api.request([f'repos/{REPO}/pulls?state=open&per_page=100&page={page}'])
        if not isinstance(rows, list) or len(rows) > 100:
            raise ValueError('invalid open-PR page')
        for row in rows:
            if not isinstance(row, dict) or type(row.get('number')) is not int or row['number'] <= 0 or row.get('state') != 'open':
                raise ValueError('invalid open-PR identity or state')
            numbers.append(row['number'])
        if len(rows) < 100:
            break
    else:
        raise ValueError('open-PR page budget exhausted')
    after = count(api)
    if before != after or before != len(numbers) or len(numbers) != len(set(numbers)):
        raise ValueError('open-PR inventory changed or pagination was incomplete')
    return sorted(numbers)


def select(numbers, *, scheduled, window, after, limit):
    if (not isinstance(numbers, list) or any(type(number) is not int or number <= 0 for number in numbers)
            or len(set(numbers)) != len(numbers)):
        raise ValueError('invalid PR list')
    if type(scheduled) is not bool or type(window) is not int or window < 0 or type(after) is not int or after < 0:
        raise ValueError('invalid selection arguments')
    if type(limit) is not int or not 1 <= limit <= MAX_BATCH:
        raise ValueError('invalid batch budget')
    ordered = sorted(numbers)
    if scheduled:
        if after:
            raise ValueError('scheduled selection cannot use a manual cursor')
        eligible = [number for number in ordered if number % SHARDS == window % SHARDS]
        pages = max(1, (len(eligible) + limit - 1) // limit)
        page = (window // SHARDS) % pages
        selected = eligible[page * limit:(page + 1) * limit]
        return {'numbers': selected, 'eligible': len(eligible), 'shard': window % SHARDS,
                'rotationPage': page, 'rotationPages': pages, 'nextAfter': None}
    eligible = [number for number in ordered if number > after]
    selected = eligible[:limit]
    return {'numbers': selected, 'eligible': len(eligible), 'shard': None,
            'rotationPage': None, 'rotationPages': None,
            'nextAfter': selected[-1] if len(eligible) > len(selected) and selected else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=('scheduled', 'manual'), required=True)
    parser.add_argument('--after', default='0')
    parser.add_argument('--limit', default='30')
    args = parser.parse_args()
    try:
        if os.environ.get('GITHUB_REPOSITORY') != REPO:
            raise ValueError('repository is not allowlisted')
        if not re.fullmatch(r'(0|[1-9][0-9]{0,8})', args.after) or not re.fullmatch(r'[1-9][0-9]?', args.limit):
            raise ValueError('invalid numeric selection input')
        now = datetime.now(timezone.utc)
        window = int(now.timestamp()) // 21600
        numbers = collect(GitHub())
        result = select(numbers, scheduled=args.mode == 'scheduled', window=window,
                        after=int(args.after), limit=int(args.limit))
        # Do not issue a write token when no attention label has approved ownership.
        from review_batch_item import OWNERS, active
        registry_path = Path(__file__).resolve().parents[2] / '.github/labels/registry.json'
        registry = json.loads(registry_path.read_text(encoding='utf-8'))
        active_labels = sorted(label for label in OWNERS if active(registry, label))
        result.update({'repository': REPO, 'openPRsObserved': len(numbers), 'window': window,
                       'activeLabels': active_labels,
                       'limitations': ['Pagination is non-atomic; equal counts cannot prove no transient changes.',
                                       'Selection is not review-policy evidence or authorization to mutate.']})
        print(json.dumps(result, sort_keys=True))
    except (OSError, ValueError, RuntimeError, TypeError) as error:
        print(f'review batch selection stopped: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
