"""Create the fixed synthetic issue pair from a reviewed main dispatch."""
import json
import os
import re
import subprocess
import sys


REPO = 'Coglatate/Coglatas'
REPO_ID = 1261244608
API = f'repos/{REPO}'
FIXTURES = {
    'reopened': '[Governance canary] Reopened triage fixture',
    'edited': '[Governance canary] Edited triage fixture',
}
MARKER = '<!-- governance-issue-event-canary-fixture-v1 -->'
BODY = f'{MARKER}\nSynthetic fixture for issue-event triage verification. No product work or sensitive data.'
PAGE_SIZE = 100
MAX_PAGES = 60


def call(method, endpoint, payload=None):
    args = ['gh', 'api', '--hostname', 'github.com', '--method', method, endpoint]
    if payload is not None:
        args.extend(['--input', '-'])
    result = subprocess.run(args, input=json.dumps(payload) if payload is not None else None,
                            text=True, capture_output=True, check=True, timeout=30)
    return json.loads(result.stdout)


def require_main(api, revision):
    if api('GET', f'{API}/git/ref/heads/main')['object']['sha'] != revision:
        raise ValueError('trusted main changed')


def ensure_no_fixtures(api):
    seen = set()
    for page in range(1, MAX_PAGES + 1):
        rows = api('GET', f'{API}/issues?state=all&sort=created&direction=desc&per_page={PAGE_SIZE}&page={page}')
        if not isinstance(rows, list) or len(rows) > PAGE_SIZE:
            raise ValueError('invalid issue inventory page')
        for row in rows:
            number = row['number']
            if type(number) is not int or number <= 0 or number in seen:
                raise ValueError('invalid or repeated inventory item')
            seen.add(number)
            if row.get('title') in FIXTURES.values() or MARKER in (row.get('body') or ''):
                raise ValueError('fixture already present; inspect without retrying')
        if len(rows) < PAGE_SIZE:
            return
    raise ValueError('issue inventory exceeded its page budget')


def prepare(api, env, record=print):
    revision = env.get('GITHUB_SHA', '')
    if (env.get('GITHUB_REPOSITORY') != REPO or env.get('GITHUB_REPOSITORY_ID') != str(REPO_ID)
            or env.get('GITHUB_EVENT_NAME') != 'workflow_dispatch' or env.get('GITHUB_REF') != 'refs/heads/main'
            or env.get('GITHUB_RUN_ATTEMPT') != '1' or not re.fullmatch(r'[a-f0-9]{40}', revision)
            or not env.get('GH_TOKEN')):
        raise ValueError('expected a first-attempt trusted main dispatch')
    repo = api('GET', API)
    if repo.get('id') != REPO_ID or repo.get('full_name') != REPO or repo.get('default_branch') != 'main':
        raise ValueError('repository identity or default branch changed')
    require_main(api, revision)
    ensure_no_fixtures(api)
    created = set()
    for action, title in FIXTURES.items():
        require_main(api, revision)
        record(f'fixture-create-started {action}')
        result = api('POST', f'{API}/issues', {'title': title, 'body': BODY})
        number = result.get('number')
        if type(number) is not int or number <= 0 or number in created:
            raise ValueError('issue creation did not return a valid distinct identity')
        record(f'fixture-create-returned {action} #{number}')
        observed = api('GET', f'{API}/issues/{number}')
        if (observed.get('number') != number or observed.get('title') != title or observed.get('body') != BODY
                or observed.get('state') != 'open' or observed.get('labels') != [] or 'pull_request' in observed):
            raise ValueError('fixture postcondition mismatch; inspect without retrying')
        created.add(number)
        record(f'fixture-create-verified {action} #{number}')


if __name__ == '__main__':
    try:
        prepare(call, os.environ, lambda line: print(line, flush=True))
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        print(f'fixture preparation stopped ({type(error).__name__}); inspect without retrying', file=sys.stderr)
        sys.exit(1)
