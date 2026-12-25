"""Read a pre-consumed one-shot PR canary reservation from a pinned register."""
import base64
import json
import re

from apply_initial_pr import REPOSITORY, REPOSITORY_ID, repository
from lifecycle_additive_ledger import digest

REGISTER_REF = 'refs/heads/initial-pr-canary-authorization'
REGISTER_PATH = 'governance/initial-pr-canary-authorizations.json'
MAX_REGISTER_BYTES = 32_768
MAX_RESERVATIONS = 100
RECORD_FIELDS = {'repositoryId', 'runId', 'attempt', 'number', 'headSha',
                 'mainSha', 'planSha256', 'state'}


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate authorization field')
        result[key] = value
    return result


def full_hash(value, length=40):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{' + str(length) + '}', value) is not None


def positive(value):
    return type(value) is int and value > 0


def parse_register(response):
    if (not isinstance(response, dict) or response.get('path') != REGISTER_PATH
            or response.get('type') != 'file' or response.get('encoding') != 'base64'
            or type(response.get('size')) is not int or not 0 < response['size'] <= MAX_REGISTER_BYTES):
        raise ValueError('invalid authorization register response')
    encoded = response.get('content')
    if not isinstance(encoded, str) or len(encoded) > MAX_REGISTER_BYTES * 2:
        raise ValueError('invalid encoded authorization register')
    raw = base64.b64decode(encoded.replace('\n', ''), validate=True)
    if len(raw) != response['size']:
        raise ValueError('authorization register length mismatch')
    value = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_keys)
    if (not isinstance(value, dict) or set(value) != {'schemaVersion', 'reservations'}
            or type(value['schemaVersion']) is not int or value['schemaVersion'] != 1
            or not isinstance(value['reservations'], list) or len(value['reservations']) > MAX_RESERVATIONS):
        raise ValueError('invalid authorization register schema')
    numbers, runs = set(), set()
    for entry in value['reservations']:
        if (not isinstance(entry, dict) or set(entry) != RECORD_FIELDS
                or type(entry['repositoryId']) is not int or entry['repositoryId'] != REPOSITORY_ID
                or type(entry['attempt']) is not int or entry['attempt'] != 1 or entry['state'] != 'consumed'
                or not positive(entry['number']) or not positive(entry['runId'])
                or not full_hash(entry['headSha']) or not full_hash(entry['mainSha'])
                or not full_hash(entry['planSha256'], 64)
                or entry['number'] in numbers or entry['runId'] in runs):
            raise ValueError('invalid or reused authorization reservation')
        numbers.add(entry['number'])
        runs.add(entry['runId'])
    return value['reservations']


def verify(api, retained, *, register_sha, run_id, attempt, main_sha, event_name, ref):
    """Match one pre-consumed entry; protection and writer exclusion are operator prerequisites."""
    if (event_name != 'workflow_dispatch' or ref != 'refs/heads/main'
            or not positive(run_id) or type(attempt) is not int or attempt != 1
            or not full_hash(register_sha) or not full_hash(main_sha)):
        raise ValueError('invalid canary runtime or authorization revision')
    if (not isinstance(retained, dict) or retained.get('status') != 'planned'
            or type(retained.get('repositoryId')) is not int or retained['repositoryId'] != REPOSITORY_ID
            or not positive(retained.get('number')) or not full_hash(retained.get('headSha'))
            or retained.get('mainSha') != main_sha
            or retained.get('planSha256') != digest({key: value for key, value in retained.items()
                                                     if key != 'planSha256'})):
        raise ValueError('invalid retained PR intent')
    repository(api)

    def check_ref():
        observed = api([f'repos/{REPOSITORY}/git/ref/{REGISTER_REF.removeprefix("refs/")}'])
        if (not isinstance(observed, dict) or observed.get('ref') != REGISTER_REF
                or not isinstance(observed.get('object'), dict)
                or observed['object'].get('type') != 'commit' or observed['object'].get('sha') != register_sha):
            raise ValueError('protected authorization ref changed')

    check_ref()
    entries = parse_register(api([f'repos/{REPOSITORY}/contents/{REGISTER_PATH}?ref={register_sha}']))
    expected = {'repositoryId': REPOSITORY_ID, 'runId': run_id, 'attempt': 1, 'number': retained['number'],
                'headSha': retained['headSha'], 'mainSha': main_sha, 'planSha256': retained['planSha256'],
                'state': 'consumed'}
    if expected not in entries:
        raise ValueError('no pre-consumed reservation matches this exact attempt')
    check_ref()
