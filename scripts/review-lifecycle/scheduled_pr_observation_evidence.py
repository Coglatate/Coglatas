"""Verify a retained scheduled PR observation against GitHub API metadata.

Supply run and artifact metadata fetched through an authenticated GitHub API
connection. This command reads local evidence and emits eligible plans. It
does not authorize a write or replace fresh native and policy checks.
"""
import argparse
import hashlib
import io
import json
import re
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from actions_initial_pr import WINDOW_SECONDS
from apply_initial_pr import LABEL, REPOSITORY, REPOSITORY_ID
from lifecycle_additive_ledger import digest

WORKFLOW_ID = 468099840
WORKFLOW_PATH = '.github/workflows/initial-pr-triage-observation.yml'
MAX_BYTES = 128 * 1024


def verify(run, artifact, archive_bytes):
    revision = run.get('head_sha', '')
    run_id = run.get('id')
    if (type(run_id) is not int or run_id <= 0 or run.get('workflow_id') != WORKFLOW_ID
            or run.get('path') != WORKFLOW_PATH or run.get('event') != 'schedule'
            or run.get('head_branch') != 'main' or run.get('run_attempt') != 1
            or run.get('status') != 'completed' or run.get('conclusion') != 'success'
            or not re.fullmatch('[0-9a-f]{40}', revision)
            or run['repository']['id'] != REPOSITORY_ID
            or run['head_repository']['id'] != REPOSITORY_ID
            or run['repository']['full_name'] != REPOSITORY):
        raise ValueError('not an eligible scheduled observation run')

    origin = artifact['workflow_run']
    artifact_id = artifact.get('id')
    if (type(artifact_id) is not int or artifact_id <= 0 or len(archive_bytes) > MAX_BYTES
            or artifact.get('name') != f'initial-pr-observation-{run_id}-1'
            or artifact.get('expired') is not False or origin['id'] != run_id
            or origin['repository_id'] != REPOSITORY_ID or origin['head_sha'] != revision
            or origin['head_repository_id'] != REPOSITORY_ID or origin['head_branch'] != 'main'
            or artifact.get('digest') != 'sha256:' + hashlib.sha256(archive_bytes).hexdigest()):
        raise ValueError('artifact does not match the successful run')

    with ZipFile(io.BytesIO(archive_bytes)) as archive:
        entries = archive.infolist()
        if (len(entries) != 1 or entries[0].filename != 'initial-pr-observation.json'
                or entries[0].file_size > MAX_BYTES):
            raise ValueError('unexpected observation archive')
        document = json.loads(archive.read(entries[0]))
    result = document['result']
    window = result.get('window')
    if document.get('mainSha') != revision or type(window) is not int or window < 0:
        raise ValueError('observation revision or scheduled window is invalid')

    candidates = []
    if result['status'] == 'observed':
        numbers = result['numbers']
        observations = result['observations']
        if (any(type(n) is not int or n <= 0 for n in numbers) or len(numbers) != len(set(numbers))
                or [entry['number'] for entry in observations] != numbers):
            raise ValueError('observation target list is inconsistent')
        for entry in observations:
            intent = entry['result']
            if intent['status'] != 'planned':
                continue
            unsigned = {key: value for key, value in intent.items() if key != 'planSha256'}
            if (intent['number'] != entry['number'] or intent['repositoryId'] != REPOSITORY_ID
                    or intent['mainSha'] != revision or intent['add'] != [LABEL]
                    or intent['planSha256'] != digest(unsigned)):
                raise ValueError('observation plan does not match its scheduled target')
            candidates.append(intent)
    elif result['status'] not in {'deferred-api-budget', 'deferred-observation-deadline'}:
        raise ValueError('unexpected scheduled observation status')

    return {'runId': run_id, 'attempt': 1, 'artifactId': artifact_id, 'mainSha': revision,
            'window': window, 'windowSeconds': WINDOW_SECONDS, 'candidates': candidates}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run_metadata', type=Path)
    parser.add_argument('artifact_metadata', type=Path)
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    try:
        with args.archive.open('rb') as archive:
            data = archive.read(MAX_BYTES + 1)
        report = verify(json.loads(args.run_metadata.read_text()), json.loads(args.artifact_metadata.read_text()), data)
    except (BadZipFile, KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(1, f'cannot verify scheduled observation: {error}\n')
    print(json.dumps(report, sort_keys=True))


if __name__ == '__main__':
    main()
