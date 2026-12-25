#!/usr/bin/env python3
"""Resolve one review signal run to an authorized current pull request."""
import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone

from thread_attention_canary import GitHub, REPO, REPO_ID

SIGNAL = 'review-attention-signal.yml'
EVENTS = frozenset(('pull_request', 'pull_request_review', 'pull_request_review_comment'))


def resolve(api, run_id, now):
    if type(run_id) is not int or run_id < 1 or now.tzinfo is None:
        raise ValueError('invalid run or clock')
    workflow = api.request([f'repos/{REPO}/actions/workflows/{SIGNAL}'])
    run = api.request([f'repos/{REPO}/actions/runs/{run_id}'])
    if (not isinstance(workflow, dict) or type(workflow.get('id')) is not int
            or workflow.get('path') != f'.github/workflows/{SIGNAL}'
            or not isinstance(run, dict) or run.get('id') != run_id
            or run.get('workflow_id') != workflow['id'] or run.get('event') not in EVENTS
            or run.get('status') != 'completed' or run.get('conclusion') != 'success'
            or (run.get('repository') or {}).get('id') != REPO_ID
            or (run.get('repository') or {}).get('full_name') != REPO):
        raise ValueError('run identity or execution is not trusted')
    try:
        created = datetime.fromisoformat(run['created_at'].replace('Z', '+00:00'))
        if created.tzinfo is None or not timedelta(0) <= now - created <= timedelta(hours=6):
            raise ValueError('run is stale or has a future timestamp')
        prs = run['pull_requests']
        if not isinstance(prs, list) or len(prs) != 1 or type(prs[0]['number']) is not int or prs[0]['number'] < 1:
            raise ValueError('run does not identify exactly one PR')
        number = prs[0]['number']
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError('incomplete run evidence') from error
    pr = api.request([f'repos/{REPO}/pulls/{number}'])
    if (not isinstance(pr, dict) or pr.get('number') != number or pr.get('state') != 'open'
            or ((pr.get('base') or {}).get('repo') or {}).get('id') != REPO_ID
            or not isinstance((pr.get('head') or {}).get('sha'), str)
            or not re.fullmatch(r'[0-9a-f]{40}', pr['head']['sha'])):
        raise ValueError('current PR identity or lifecycle is invalid')
    return number


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-id', required=True)
    args = parser.parse_args()
    try:
        if not re.fullmatch(r'[1-9][0-9]{0,19}', args.run_id):
            raise ValueError('invalid run identifier')
        print(resolve(GitHub(), int(args.run_id), datetime.now(timezone.utc)))
        return 0
    except (ValueError, RuntimeError, KeyError, TypeError) as error:
        print(f'review event resolution stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
