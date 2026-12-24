#!/usr/bin/env python3
"""Plan or explicitly apply an add-only, bounded initial label subset."""
import argparse
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

REPOSITORY = 'Coglatate/Coglatas'
INITIAL = ('review: required', 'review: deferred', 'review-type: triage',
           'status: needs-triage', 'review-attention: unassigned')
ROOT = Path(__file__).resolve().parents[2]


def digest(value):
    data = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


def desired_labels(registry):
    entries = {entry['name']: entry for entry in registry['labels']}
    result = []
    for name in INITIAL:
        entry = entries[name]
        policy = registry['namespacePolicies'][entry['namespace']]
        if policy['protected'] or entry['lifecycle'] != 'proposed':
            raise ValueError('initial subset is not the expected unprotected proposed registry')
        result.append({'name': name, 'color': policy['color'].lower(), 'description': entry['description']})
    return result


def index_labels(labels):
    if not isinstance(labels, list):
        raise ValueError('invalid label inventory')
    result = {}
    for label in labels:
        if not isinstance(label, dict) or not isinstance(label.get('name'), str) or not label['name']:
            raise ValueError('invalid label record')
        key = label['name'].casefold()
        if key in result:
            raise ValueError('duplicate case-insensitive label name')
        result[key] = label
    return result


def label_status(desired, labels):
    current = index_labels(labels).get(desired['name'].casefold())
    if current is None:
        return 'missing'
    if (current['name'] == desired['name'] and isinstance(current.get('color'), str)
            and current['color'].lower() == desired['color']
            and (current.get('description') or '') == desired['description']):
        return 'matching'
    return 'conflict'


def make_plan(registry, repository_id, labels):
    if type(repository_id) is not int or repository_id <= 0:
        raise ValueError('invalid repository identity')
    definitions = desired_labels(registry)
    actions = [{'label': label, 'status': label_status(label, labels)} for label in definitions]
    result = {'repository': REPOSITORY, 'repositoryId': repository_id,
              'registrySha256': digest(registry), 'registryStatus': registry['status'],
              'mode': 'initial-label-provisioning', 'actions': actions,
              'limitations': ['Approval must be granted separately for the exact plan fingerprint.',
                              'No labels are updated or deleted; no item labels are assigned.',
                              'GitHub label operations are not atomic with the preceding inventory read.']}
    result['planSha256'] = digest(result)
    return result


class GitHub:
    def _request(self, args, payload=None, attempts=3):
        for attempt in range(attempts):
            try:
                response = subprocess.run(['gh', 'api', *args], input=payload, text=True, encoding='utf-8',
                                          capture_output=True, timeout=60, check=False)
                if response.returncode == 0:
                    return json.loads(response.stdout)
            except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
                pass
            if attempt + 1 < attempts:
                time.sleep(2 ** attempt)
        raise RuntimeError('GitHub request failed or returned invalid JSON')

    def repository_id(self):
        repo = self._request([f'repos/{REPOSITORY}'])
        if not isinstance(repo, dict) or repo.get('full_name') != REPOSITORY:
            raise ValueError('unexpected repository identity')
        return repo.get('id')

    def labels(self):
        pages = self._request(['--paginate', '--slurp', f'repos/{REPOSITORY}/labels?per_page=100'])
        if not isinstance(pages, list) or any(not isinstance(page, list) for page in pages):
            raise ValueError('invalid paginated label response')
        return [label for page in pages for label in page]

    def create(self, label):
        # A failed write is not blindly retried: the server may have committed it.
        return self._request(['--method', 'POST', f'repos/{REPOSITORY}/labels', '--input', '-'],
                             payload=json.dumps(label), attempts=1)


def apply(plan, registry, api, approved_hash, max_create, emit):
    if type(max_create) is not int or not 1 <= max_create <= len(INITIAL):
        raise ValueError('invalid creation budget')
    current = make_plan(registry, api.repository_id(), api.labels())
    if current['planSha256'] != approved_hash or plan != current:
        raise ValueError('approved plan does not match fresh repository evidence')
    if any(action['status'] == 'conflict' for action in current['actions']):
        raise ValueError('label metadata or name conflict requires investigation')
    missing = [action['label'] for action in current['actions'] if action['status'] == 'missing']
    emit({'event': 'start', 'planSha256': approved_hash, 'repositoryId': current['repositoryId']})
    for label in missing[:max_create]:
        status = label_status(label, api.labels())
        if status == 'conflict':
            emit({'event': 'conflict', 'name': label['name']})
            raise RuntimeError('label changed before creation')
        if status == 'matching':
            emit({'event': 'already-present', 'name': label['name']})
            continue
        try:
            api.create(label)
        except (RuntimeError, ValueError):
            # Preserve uncertainty: an observed label does not establish who created it.
            try:
                observed = label_status(label, api.labels())
            except (RuntimeError, ValueError):
                observed = 'unknown'
            emit({'event': 'write-outcome-uncertain', 'name': label['name'], 'observed': observed})
            raise RuntimeError('creation outcome uncertain; reconcile before resuming')
        if label_status(label, api.labels()) != 'matching':
            emit({'event': 'verification-failed', 'name': label['name']})
            raise RuntimeError('created label did not verify')
        emit({'event': 'created-and-verified', 'name': label['name']})
    final = make_plan(registry, api.repository_id(), api.labels())
    if any(action['status'] == 'conflict' for action in final['actions']):
        emit({'event': 'final-verification-failed'})
        raise RuntimeError('initial subset contains a conflict')
    remaining = sum(action['status'] == 'missing' for action in final['actions'])
    emit({'event': 'partial' if remaining else 'complete', 'planSha256': approved_hash,
          'verifiedLabels': len(INITIAL) - remaining, 'remaining': remaining})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--plan-file', type=Path, help='exact previously reviewed JSON plan')
    parser.add_argument('--approve-plan', help='fingerprint explicitly approved by the operator')
    parser.add_argument('--max-create', type=int, default=1)
    args = parser.parse_args()
    try:
        from validate import LABEL_DIR, read_json, validate
        registry = read_json(LABEL_DIR / 'registry.json')
        errors = validate(registry, read_json(LABEL_DIR / 'legacy-dispositions.json'),
                          read_json(LABEL_DIR / 'registry.schema.json'),
                          read_json(LABEL_DIR / 'legacy-dispositions.schema.json'))
        if errors:
            raise ValueError('registry validation failed')
        api = GitHub()
        if args.apply:
            if not args.plan_file or not args.approve_plan:
                raise ValueError('apply requires an approved plan file and its fingerprint')
            plan = json.loads(args.plan_file.read_text(encoding='utf-8'))
            apply(plan, registry, api, args.approve_plan, args.max_create,
                  lambda entry: print(json.dumps(entry, sort_keys=True), flush=True))
        else:
            if args.plan_file or args.approve_plan:
                raise ValueError('approval arguments require --apply')
            print(json.dumps(make_plan(registry, api.repository_id(), api.labels()), indent=2, sort_keys=True))
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError) as error:
        print(f'initial provisioning stopped: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
