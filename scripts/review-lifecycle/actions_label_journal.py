"""Protected GitHub branch admission primitive for a trusted Actions writer."""
import base64
from copy import deepcopy
import json
import re
import subprocess

REPO = 'Coglatate/Coglatas'
REF = 'label-governance-journal'
PATH = 'governance/label-admission.json'
WINDOWS = (900, 3600, 86400)
MAX_RECORDS = 512
MAX_BYTES = 512 * 1024


def _oid(value, length):
    return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{' + str(length) + '}', value) is not None


def _parse(raw):
    if len(raw) > MAX_BYTES:
        raise ValueError('journal byte limit exceeded')
    document = json.loads(raw)
    if not isinstance(document, dict) or set(document) != {'version', 'records'} or type(document['version']) is not int:
        raise ValueError('invalid journal schema')
    records = document['records']
    if document['version'] != 1 or not isinstance(records, list) or len(records) > MAX_RECORDS:
        raise ValueError('invalid journal version or size')
    seen = set()
    pending = 0
    last = 0
    for row in records:
        if (not isinstance(row, dict) or set(row) != {'operationSha256', 'policySha256', 'number', 'at', 'outcome'}
                or not _oid(row['operationSha256'], 64) or not _oid(row['policySha256'], 64)
                or type(row['number']) is not int or row['number'] < 1
                or type(row['at']) is not int or row['at'] < last
                or row['outcome'] not in ('pending', 'verified', 'cancelled-before-post')
                or row['operationSha256'] in seen):
            raise ValueError('invalid journal record')
        last = row['at']
        seen.add(row['operationSha256'])
        pending += row['outcome'] == 'pending'
    if pending > 1 or (pending and records[-1]['outcome'] != 'pending'):
        raise ValueError('invalid unresolved intent order')
    return document


def _encode(document):
    raw = (json.dumps(document, sort_keys=True, separators=(',', ':')) + '\n').encode()
    _parse(raw)
    return raw


class GitHubJournal:
    """Use a single protected ref. The caller supplies a separately scoped credential."""

    def __init__(self, request=None):
        self.request = request or self._gh

    @staticmethod
    def _gh(args, payload=None):
        response = subprocess.run(['gh', 'api', *args], input=payload, encoding='utf-8',
                                  capture_output=True, timeout=30, check=False)
        if response.returncode:
            raise RuntimeError('journal request failed; independently inspect branch before recovery')
        return json.loads(response.stdout)

    def read(self):
        ref = self.request([f'repos/{REPO}/git/ref/heads/{REF}'])
        head = ref['object']['sha']
        if ref['ref'] != f'refs/heads/{REF}' or ref['object']['type'] != 'commit' or not _oid(head, 40):
            raise ValueError('unexpected journal branch identity')
        file = self.request([f'repos/{REPO}/contents/{PATH}?ref={head}'])
        if file.get('path') != PATH or file.get('type') != 'file' or file.get('encoding') != 'base64':
            raise ValueError('unexpected journal file')
        content = ''.join(file['content'].splitlines())
        if len(content) > (MAX_BYTES + 2) // 3 * 4:
            raise ValueError('journal byte limit exceeded')
        return head, _parse(base64.b64decode(content, validate=True))

    def compare_and_swap(self, head, document):
        encoded = base64.b64encode(_encode(document)).decode('ascii')
        request = {'query': 'mutation($input: CreateCommitOnBranchInput!) {'
                            ' createCommitOnBranch(input: $input) { commit { oid } } }',
                   'variables': {'input': {'branch': {'repositoryNameWithOwner': REPO, 'branchName': REF},
                                           'expectedHeadOid': head,
                                           'message': {'headline': 'Record label governance admission'},
                                           'fileChanges': {'additions': [{'path': PATH, 'contents': encoded}]}}}}
        result = self.request(['graphql', '--input', '-'], json.dumps(request))
        if result.get('errors'):
            raise RuntimeError('journal reservation rejected or uncertain')
        oid = result['data']['createCommitOnBranch']['commit']['oid']
        if not _oid(oid, 40) or oid == head or self.read() != (oid, document):
            raise RuntimeError('journal reservation could not be independently confirmed')
        return oid


def reserve(store, operation_sha, policy_sha, number, now, limits):
    """Reserve one POST. A lost response or unresolved intent requires recovery."""
    if (not isinstance(limits, dict) or set(limits) != set(WINDOWS)
            or any(type(limit) is not int or limit < 1 for limit in limits.values())
            or type(now) is not int or now < 0):
        raise ValueError('invalid journal admission limits')
    head, current = store.read()
    document = deepcopy(current)
    records = document['records']
    if records and (records[-1]['outcome'] == 'pending' or records[-1]['at'] > now):
        raise ValueError('journal has unresolved intent or clock regression')
    if any(row['operationSha256'] == operation_sha for row in records):
        raise ValueError('operation already has a reservation')
    if any(sum(row['at'] > now - window for row in records) >= limits[window] for window in WINDOWS):
        raise ValueError('rolling quota exhausted')
    records.append({'operationSha256': operation_sha, 'policySha256': policy_sha,
                    'number': number, 'at': now, 'outcome': 'pending'})
    _encode(document)
    return store.compare_and_swap(head, document)


def finish(store, admitted_head, operation_sha, outcome):
    """Finalize the same reservation after independent verification or proven pre-POST cancellation."""
    head, document = store.read()
    records = deepcopy(document['records'])
    if (head != admitted_head or not records or records[-1]['operationSha256'] != operation_sha
            or records[-1]['outcome'] != 'pending' or outcome not in ('verified', 'cancelled-before-post')):
        raise ValueError('result is not bound to a retained pending admission')
    records[-1]['outcome'] = outcome
    return store.compare_and_swap(head, {'version': 1, 'records': records})
