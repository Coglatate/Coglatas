"""Validate the reviewed canary and the native evidence needed for promotion."""
import json
import re
from datetime import datetime, timezone
from urllib.request import Request, urlopen

from apply_pr_classification import REPO, REPO_ID, _pages, digest
from tier1_qualification import rule_map

WORKFLOW = 'ordinary-pr-labels.yml'
APPLY_STEP = 'Revalidate and apply reviewed additions'
OBSERVE_STEP = 'Dry Run the exact reviewed Canary'
BOT_ID = 41898282
CANARY_FIELDS = {'number', 'head', 'label', 'runNumber'}
RECEIPT_FIELDS = CANARY_FIELDS | {'runId', 'mainSha', 'nativeEventId', 'configSha256'}


def public_actions(endpoint):
    request = Request(f'https://api.github.com/repos/{REPO}/actions/{endpoint}',
                      headers={'Accept': 'application/vnd.github+json', 'Cache-Control': 'no-cache',
                               'User-Agent': 'Coglatas-labels'})
    with urlopen(request, timeout=12) as response:
        return json.load(response)


def public_read(endpoint):
    return public_actions(f'workflows/{WORKFLOW}{endpoint}')


def positive_integer(value):
    return type(value) is int and value > 0


def is_sha(value, length):
    return isinstance(value, str) and re.fullmatch(f'[0-9a-f]{{{length}}}', value) is not None


def reviewed_canary(canary, allowed, *, run_number=None):
    if (not isinstance(canary, dict) or set(canary) != CANARY_FIELDS
            or not positive_integer(canary['number']) or canary['number'] > 999999999
            or not is_sha(canary['head'], 40)
            or not isinstance(canary['label'], str) or canary['label'] not in allowed
            or not positive_integer(canary['runNumber'])
            or (run_number is not None and canary['runNumber'] != run_number)):
        raise ValueError('canary requires one reviewed PR, exact head, admitted label and run number')
    return canary


def configuration_sha(registry, rules, policy):
    # Active path-backed peers can corroborate an existing label in an admitted namespace.
    admissions = policy['admissions']
    namespaces = {row['namespace'] for row in registry['labels'] if row['name'] in admissions}
    selectors = rule_map(rules)
    peer_rules = {row['name']: selectors[row['name']] for row in registry['labels']
                  if row['namespace'] in namespaces and row['lifecycle'] == 'active'
                  and row['name'] in selectors}
    return digest({'schemaVersion': policy['schemaVersion'], 'admissions': admissions,
                   'canary': policy['canary'], 'peerRules': peer_rules})


def event_snapshot(api, number):
    rows = _pages(api, f'repos/{REPO}/issues/{number}/events', max_pages=8)
    events = {}
    for row in rows:
        event_id = row['id']
        if not positive_integer(event_id) or event_id in events:
            raise ValueError('invalid or duplicate native event identity')
        if not isinstance(row.get('event'), str) or not row['event']:
            raise ValueError('invalid native event kind')
        events[event_id] = row
    return events


def utc_timestamp(value):
    return datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)


def new_label_events(events, prior_ids):
    return {identifier: event for identifier, event in events.items()
            if identifier not in prior_ids and event.get('event') in ('labeled', 'unlabeled')}


def verified_events(events, prior_ids, additions, started, *, completed=None):
    found = {}
    for identifier, event in new_label_events(events, prior_ids).items():
        name = (event.get('label') or {}).get('name')
        if event['event'] != 'labeled' or name not in additions:
            raise ValueError('concurrent native label activity found during write verification')
        actor = event.get('actor') or {}
        at = utc_timestamp(event['created_at'])
        if (name in found or actor.get('id') != BOT_ID or actor.get('login') != 'github-actions[bot]'
                or at < started or (completed is not None and at > completed)):
            raise ValueError('native label event has ambiguous actor, identity or timestamp')
        found[name] = identifier
    if set(found) != set(additions):
        raise ValueError('native label event missing for a requested addition')
    return found


def successful_step(job, name):
    steps = [step for step in job['steps'] if step.get('name') == name]
    if len(steps) != 1 or steps[0].get('status') != 'completed' or steps[0].get('conclusion') != 'success':
        raise ValueError(f'canary step has no successful execution evidence: {name}')
    started = utc_timestamp(steps[0]['started_at'])
    completed = utc_timestamp(steps[0]['completed_at'])
    if started > completed:
        raise ValueError('invalid native canary step time interval')
    return started, completed


def verify_receipt(api, read_actions, read_workflow, *, policy, allowed, run_number, config_sha):
    """Confirm an exact reviewed receipt against public Actions and native label evidence."""
    receipt = policy.get('canaryEvidence')
    if (not isinstance(receipt, dict) or set(receipt) != RECEIPT_FIELDS
            or not positive_integer(receipt['runId']) or not positive_integer(receipt['nativeEventId'])
            or not is_sha(receipt['mainSha'], 40) or receipt['configSha256'] != config_sha):
        raise ValueError('normal mode requires a reviewed native canary receipt for this configuration')
    canary = reviewed_canary({key: receipt[key] for key in CANARY_FIELDS}, allowed)
    if canary != policy['canary'] or canary['runNumber'] >= run_number:
        raise ValueError('canary receipt does not match the current reviewed target or prior run number')

    run_id = receipt['runId']
    workflow_id = read_workflow('')['id']
    run = read_actions(f'runs/{run_id}')
    if (not positive_integer(workflow_id) or run.get('id') != run_id or run.get('workflow_id') != workflow_id
            or run.get('path') != f'.github/workflows/{WORKFLOW}'
            or run.get('event') != 'workflow_dispatch' or run.get('run_attempt') != 1
            or run.get('run_number') != receipt['runNumber'] or run.get('head_branch') != 'main'
            or run.get('head_sha') != receipt['mainSha'] or run.get('repository', {}).get('id') != REPO_ID
            or run.get('head_repository', {}).get('id') != REPO_ID
            or run.get('status') != 'completed' or run.get('conclusion') != 'success'):
        raise ValueError('canary receipt does not identify a successful first-attempt main workflow dispatch')

    response = read_actions(f'runs/{run_id}/attempts/1/jobs?per_page=100')
    jobs = response.get('jobs')
    if (not isinstance(jobs, list) or response.get('total_count') != len(jobs) or len(jobs) != 2
            or {job.get('name') for job in jobs} != {'observe', 'apply'}
            or any(job.get('run_id') != run_id or job.get('head_sha') != receipt['mainSha']
                   or job.get('status') != 'completed' or job.get('conclusion') != 'success' for job in jobs)):
        raise ValueError('canary must have successful observe and write jobs on the reviewed revision')
    by_name = {job['name']: job for job in jobs}
    _, observed = successful_step(by_name['observe'], OBSERVE_STEP)
    started, completed = successful_step(by_name['apply'], f'{APPLY_STEP} [{config_sha}]')
    if observed > started:
        raise ValueError('native canary preflight did not complete before apply')

    native_id, label = receipt['nativeEventId'], receipt['label']
    events = event_snapshot(api, receipt['number'])
    if native_id not in events:
        raise ValueError('reviewed canary native event is absent from the target PR')
    # Check only the native event recorded in the reviewed receipt; unrelated
    # earlier or later activity on this PR must not invalidate that history.
    verified_events({native_id: events[native_id]}, set(), [label], started, completed=completed)
    return receipt
