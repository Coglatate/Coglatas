"""Apply one pre-reserved manual PR canary from a protected Actions job."""
import argparse
import json
import os
import re
import subprocess
from functools import partial
from pathlib import Path

from actions_initial_pr import apply_one
from apply_initial_issue import REGISTRY, gh
from apply_initial_pr import REPOSITORY
from initial_pr_canary_admission import unique_keys, verify
from review_webhook_worker import external_writer_gate, verify_revision
from select_review_batch import COUNT_QUERY

ENVIRONMENT = 'initial-pr-triage-canary'


def required_number(value):
    if not isinstance(value, str) or not re.fullmatch(r'[1-9][0-9]{0,19}', value):
        raise ValueError('required positive decimal identity is missing')
    return int(value)


def require_review(api, run_id, environment_id, reviewer_id, actor_id):
    approvals = api([f'repos/{REPOSITORY}/actions/runs/{run_id}/approvals'])
    if not isinstance(approvals, list) or len(approvals) > 10 or reviewer_id == actor_id:
        raise ValueError('independent environment approval unavailable')
    matching = []
    for entry in approvals:
        if not isinstance(entry, dict) or not isinstance(entry.get('environments'), list):
            raise ValueError('invalid environment approval history')
        for environment in entry['environments']:
            if not isinstance(environment, dict):
                raise ValueError('invalid approval environment')
            if environment.get('id') == environment_id:
                if environment.get('name') != ENVIRONMENT:
                    raise ValueError('approval environment identity mismatch')
                matching.append(entry)
    if (len(matching) != 1 or matching[0].get('state') != 'approved'
            or not isinstance(matching[0].get('user'), dict) or matching[0]['user'].get('id') != reviewer_id):
        raise ValueError('exact independent environment approval unavailable')


class GateAPI:
    """Use only the separately supplied operator read credential for exclusion checks."""
    def __init__(self, token):
        if not token or token == os.environ.get('GH_TOKEN'):
            raise ValueError('a separate external-writer gate read credential is required')
        self.environment = dict(os.environ, GH_TOKEN=token, GH_HOST='github.com', GH_PROMPT_DISABLED='1')

    def request(self, args):
        if args != ['graphql', '-f', f'query={COUNT_QUERY}'] and (
                len(args) != 1 or args[0].startswith('-')):
            raise ValueError('writer gate supplies only read endpoints')
        result = subprocess.run(['gh', 'api', args[0]], env=self.environment,
                                capture_output=True, text=True, timeout=30, check=False)
        if result.returncode:
            raise ValueError('external-writer gate read failed')
        return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('intent', type=Path)
    args = parser.parse_args()
    if (os.environ.get('PR_CANARY_APPLY_ENABLED') != 'true' or os.environ.get('REVIEW_EXTERNAL_WRITERS_DISABLED') != 'true'
            or not os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_REPOSITORY') != REPOSITORY):
        raise ValueError('canary apply or exclusive control not configured')
    if args.intent.stat().st_size > 16_384:
        raise ValueError('retained plan size exceeds cap')
    envelope = json.loads(args.intent.read_bytes(), object_pairs_hook=unique_keys)
    main_sha = os.environ['GITHUB_SHA']
    retained = envelope['result']
    if (envelope.get('mainSha') != main_sha or not isinstance(retained, dict)
            or retained.get('number') != required_number(os.environ.get('TARGET_PR'))):
        raise ValueError('retained artifact does not match dispatch')
    register_sha = os.environ.get('PR_CANARY_REGISTER_SHA')
    run_id = required_number(os.environ.get('GITHUB_RUN_ID'))
    attempt = required_number(os.environ.get('GITHUB_RUN_ATTEMPT'))
    approval = partial(require_review, gh, run_id, required_number(os.environ.get('PR_CANARY_ENVIRONMENT_ID')),
                       required_number(os.environ.get('PR_CANARY_REVIEWER_ID')),
                       required_number(os.environ.get('GITHUB_ACTOR_ID')))
    gate_api = GateAPI(os.environ.get('PR_CANARY_GATE_TOKEN'))
    registry = json.loads(REGISTRY.read_text(encoding='utf-8'))

    def guard():
        approval()
        external_writer_gate(gate_api)
        verify(gh, retained, register_sha=register_sha, run_id=run_id, attempt=attempt, main_sha=main_sha,
               event_name=os.environ.get('GITHUB_EVENT_NAME'), ref=os.environ.get('GITHUB_REF'))
        if verify_revision() != main_sha:
            raise ValueError('trusted main changed')

    result = apply_one(gh, registry, retained, main_sha, revision_guard=guard)
    print(json.dumps(result, sort_keys=True))
    return 0 if result['status'] == 'applied-and-verified' else 1


if __name__ == '__main__':
    raise SystemExit(main())
