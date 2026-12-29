"""Apply one pre-reserved manual PR canary from a protected Actions job."""
import argparse
import json
import os
import re
from functools import partial
from pathlib import Path

from actions_initial_pr import apply_one
from apply_initial_issue import REGISTRY, gh
from apply_initial_pr import REPOSITORY
from initial_pr_canary_admission import unique_keys, verify
from review_webhook_worker import verify_revision
from thread_attention_canary import GitHub

ENVIRONMENT = 'initial-pr-triage-canary'
COMPETING_WORKFLOWS = ('review-attention-reconciliation.yml', 'review-thread-canary.yml')
ACTIVE_STATUSES = ('queued', 'in_progress', 'waiting', 'requested', 'pending')


def required_number(value):
    if not isinstance(value, str) or not re.fullmatch(r'[1-9][0-9]{0,19}', value):
        raise ValueError('required positive decimal identity is missing')
    return int(value)


def require_review(api, run_id, environment_id, owner_id):
    approvals = api([f'repos/{REPOSITORY}/actions/runs/{run_id}/approvals'])
    if not isinstance(approvals, list) or len(approvals) > 10:
        raise ValueError('owner environment approval unavailable')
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
            or not isinstance(matching[0].get('user'), dict) or matching[0]['user'].get('id') != owner_id):
        raise ValueError('exact owner environment approval unavailable')


def require_competing_workflows_off(api):
    """Confirm the known Actions writers are explicitly disabled and drained."""
    endpoint = f'repos/{REPOSITORY}/actions/workflows'
    for workflow in COMPETING_WORKFLOWS:
        route = f'{endpoint}/{workflow}'
        state = api([route])
        if (not isinstance(state, dict) or state.get('path') != f'.github/workflows/{workflow}'
                or state.get('state') != 'disabled_manually'
                or type(state.get('id')) is not int or state['id'] <= 0):
            raise ValueError('competing Actions workflow is not explicitly disabled')
        for status in ACTIVE_STATUSES:
            runs = api([f'{endpoint}/{state["id"]}/runs?status={status}&per_page=1'])
            if (not isinstance(runs, dict) or type(runs.get('total_count')) is not int
                    or runs['total_count'] != 0 or runs.get('workflow_runs') != []):
                raise ValueError('competing Actions workflow has active or unknown runs')
        after = api([route])
        if (not isinstance(after, dict) or after.get('id') != state['id']
                or after.get('path') != state['path'] or after.get('state') != 'disabled_manually'):
            raise ValueError('competing Actions workflow changed during drain check')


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
    register_sha = os.environ.get('PR_CANARY_PR_WRITE_REGISTER_SHA')
    run_id = required_number(os.environ.get('GITHUB_RUN_ID'))
    attempt = required_number(os.environ.get('GITHUB_RUN_ATTEMPT'))
    approval = partial(require_review, gh, run_id, required_number(os.environ.get('PR_CANARY_ENVIRONMENT_ID')),
                       required_number(os.environ.get('PR_CANARY_OWNER_ID')))
    registry = json.loads(REGISTRY.read_text(encoding='utf-8'))

    def guard():
        approval()
        verify(gh, retained, register_sha=register_sha, run_id=run_id, attempt=attempt, main_sha=main_sha,
               event_name=os.environ.get('GITHUB_EVENT_NAME'), ref=os.environ.get('GITHUB_REF'))
        if verify_revision() != main_sha:
            raise ValueError('trusted main changed')
        require_competing_workflows_off(gh)

    result = apply_one(gh, registry, retained, main_sha, revision_guard=guard,
                       post_label=GitHub().post_label)
    print(json.dumps(result, sort_keys=True))
    return 0 if result['status'] == 'applied-and-verified' else 1


if __name__ == '__main__':
    raise SystemExit(main())
