"""Exact operator plans for owned component additions on open PRs."""
import re
import sys
from pathlib import Path

from issue_migration import GitHub
from initial_pr_canary_admission import QUARANTINED_PR_NUMBERS
from plan_sync import plan_sync
from preflight_item import prestate
from provision_minimum import REPOSITORY, REPOSITORY_ID, fingerprint

CLASSIFIER_DIR = Path(__file__).resolve().parents[1] / 'label-classification'
sys.path.insert(0, str(CLASSIFIER_DIR))
from apply_pr_classification import MAX_FILE_PAGES, GitHub as ClassificationGitHub, snapshot
from classify import classify

MODE = 'human-selected-pr-component-additions'
ALLOWED = frozenset({'component: export', 'component: realtime'})
HELD = QUARANTINED_PR_NUMBERS | {3639}
NATIVE_FIELDS = {'number', 'id', 'state', 'draft', 'updatedAt', 'head', 'base',
                 'authorId', 'authorLogin', 'authorType', 'fileCount', 'paths', 'labels'}


def full_sha(value):
    return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{40}', value) is not None


def as_pr(native):
    return {'number': native['number'], 'node_id': native['id'], 'state': native['state'],
            'updated_at': native['updatedAt'], 'labels': [{'name': name} for name in native['labels']],
            'pull_request': {}, '_component_native': native}


class ComponentPullRequestGitHub(GitHub):
    def __init__(self, *, writer_gate=None):
        self.writer_gate = writer_gate

    def revision(self):
        if self.writer_gate is not None:
            self.writer_gate()
        return super().revision()

    def issue(self, number):
        return as_pr(snapshot(ClassificationGitHub(), number))


def validate_choice(number, label):
    if type(number) is not int or not 1 <= number <= 999999999 or number in HELD:
        raise ValueError('invalid, quarantined, or reserved PR')
    if not isinstance(label, str) or label not in ALLOWED:
        raise ValueError('component is outside the operator migration allowlist')


def validate_policy(registry, labels):
    if registry.get('status') != 'active':
        raise ValueError('component registry is not active')
    scope = registry['namespacePolicies']['component']
    if (scope.get('protected') is not False or scope.get('autoAssignable') is not True
            or 'pull-request' not in scope.get('appliesTo', [])):
        raise ValueError('component ownership or PR applicability is not approved')
    entries = [entry for entry in registry['labels'] if entry.get('name') in labels]
    if len(entries) != len(labels) or {entry['name'] for entry in entries} != labels or any(
            entry.get('namespace') != 'component' or entry.get('lifecycle') != 'active'
            or entry.get('automationOwner') != 'pr-path-classifier' for entry in entries):
        raise ValueError('exact component owner is not active')


def plan_item(number, label, native, rules):
    validate_choice(number, label)
    if (not isinstance(native, dict) or set(native) != NATIVE_FIELDS
            or type(native['number']) is not int or native['number'] != number
            or native['state'] != 'open' or type(native['draft']) is not bool
            or not all(full_sha(native[key]) for key in ('head', 'base'))
            or type(native['authorId']) is not int or native['authorId'] <= 0
            or not isinstance(native['authorLogin'], str) or not native['authorLogin']
            or native['authorType'] not in ('User', 'Bot')
            or type(native['fileCount']) is not int or not 1 <= native['fileCount'] < MAX_FILE_PAGES * 100
            or not isinstance(native['paths'], list)
            or not native['fileCount'] <= len(native['paths']) <= 2 * native['fileCount']
            or not isinstance(native['labels'], list)
            or any(not isinstance(name, str) or not name for name in native['labels'])
            or any(re.match(r'^component\s*:', name.strip(), re.IGNORECASE) for name in native['labels'])):
        raise ValueError('incomplete PR evidence or conflicting component label')
    before = prestate(as_pr(native))
    if not before['evidenceComplete']:
        raise ValueError('incomplete PR identity or timestamp evidence')
    proposal = classify(native['paths'], True, {'metadata_verified': False}, rules)
    paths = next((item['evidencePaths'] for item in proposal['candidates'] if item['name'] == label), [])
    if not paths:
        raise ValueError('component is not supported by complete native paths')
    return {'number': number, 'preState': before, 'add': [label], 'native': native, 'evidencePaths': paths}


def build_plan(selections, registry, dispositions, rules, api):
    if not isinstance(selections, list) or not 1 <= len(selections) <= 5000:
        raise ValueError('invalid component selection count')
    choices = {}
    for row in selections:
        if not isinstance(row, dict) or set(row) != {'number', 'label'}:
            raise ValueError('select each PR by number and one component label')
        number, label = row['number'], row['label']
        validate_choice(number, label)
        if number in choices:
            raise ValueError('duplicate PR selection')
        choices[number] = label
    validate_policy(registry, set(choices.values()))
    api.repository()
    revision = api.revision()
    if not full_sha(revision):
        raise ValueError('trusted main revision unavailable')
    selected = {**registry, 'labels': [entry for entry in registry['labels'] if entry['name'] in choices.values()]}
    metadata = plan_sync(selected, dispositions, api.labels())
    if metadata['create'] or metadata['update'] or metadata['conflicts']:
        raise ValueError('selected component definitions are absent or drifted')
    items = [plan_item(number, label, api.issue(number)['_component_native'], rules)
             for number, label in sorted(choices.items())]
    if api.revision() != revision:
        raise ValueError('trusted main changed during component planning')
    body = {'mode': MODE, 'repository': REPOSITORY, 'repositoryId': REPOSITORY_ID,
            'sourceMainSha': revision, 'registrySha256': fingerprint(registry),
            'dispositionsSha256': fingerprint(dispositions), 'rulesSha256': fingerprint(rules),
            'items': items}
    return {**body, 'planSha256': fingerprint(body)}


def verify_plan(plan, registry, dispositions, approved_hash, *, rules):
    keys = {'mode', 'repository', 'repositoryId', 'sourceMainSha', 'registrySha256',
            'dispositionsSha256', 'rulesSha256', 'items', 'planSha256'}
    if (not isinstance(plan, dict) or set(plan) != keys or plan['mode'] != MODE
            or plan['repository'] != REPOSITORY or plan['repositoryId'] != REPOSITORY_ID
            or not full_sha(plan['sourceMainSha'])
            or plan['registrySha256'] != fingerprint(registry)
            or plan['dispositionsSha256'] != fingerprint(dispositions)
            or plan['rulesSha256'] != fingerprint(rules)
            or plan['planSha256'] != approved_hash
            or fingerprint({key: value for key, value in plan.items() if key != 'planSha256'}) != approved_hash
            or not isinstance(plan['items'], list) or not 1 <= len(plan['items']) <= 5000):
        raise ValueError('invalid PR component plan or exact approval')
    labels, last = set(), 0
    for item in plan['items']:
        if not isinstance(item, dict) or not isinstance(item.get('add'), list) or len(item['add']) != 1:
            raise ValueError('invalid PR component item')
        label = item['add'][0]
        expected = plan_item(item.get('number'), label, item.get('native'), rules)
        if fingerprint(expected) != fingerprint(item) or item['number'] <= last:
            raise ValueError('component evidence, order or item identity differs from approved plan')
        last = item['number']
        labels.add(label)
    validate_policy(registry, labels)


def matches(item, current):
    return current['_component_native'] == item['native']


def post_matches(item, current):
    after = current['_component_native']
    expected = {**item['native'], 'updatedAt': after['updatedAt'],
                'labels': sorted(set(item['preState']['labels']) | set(item['add']))}
    return after == expected
