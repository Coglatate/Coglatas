import json
import unittest
from copy import deepcopy
from pathlib import Path
from urllib.parse import quote

from apply_pr_classification import DEPENDABOT_ID, REPO, REPO_ID, digest, reconcile, reconcile_batch, snapshot

RULES = json.loads(Path(__file__).with_name('rules.json').read_text(encoding='utf-8'))
MAIN = 'a' * 40
HEAD = 'b' * 40
BASE = 'c' * 40
SUBJECT = {'number': 17, 'id': 'PR_node', 'head': HEAD}


def registry():
    return {'status': 'active', 'namespacePolicies': {
        'layer': {'protected': False, 'autoAssignable': True, 'appliesTo': ['pull-request'], 'color': '006B75'},
        'automation': {'protected': False, 'autoAssignable': True, 'appliesTo': ['pull-request'], 'color': 'C2E0C6'}},
        'labels': [{'name': 'layer: frontend', 'namespace': 'layer', 'description': 'Frontend layer',
                    'lifecycle': 'active', 'automationOwner': 'pr-path-classifier'},
                   {'name': 'automation: dependabot', 'namespace': 'automation', 'description': 'Dependabot',
                    'lifecycle': 'active', 'automationOwner': 'verified-dependency-automation'}]}


class FakeGitHub:
    def __init__(self):
        self.pr = {'number': 17, 'node_id': 'PR_node', 'state': 'open', 'draft': False,
                   'updated_at': '2026-12-25T03:00:00Z', 'head': {'sha': HEAD},
                   'base': {'sha': BASE, 'repo': {'id': REPO_ID}},
                   'user': {'id': 123, 'login': 'human', 'type': 'User'}, 'changed_files': 1}
        self.files = [{'filename': 'frontend/src/app.ts', 'status': 'modified'}]
        self.labels = [{'name': 'manual'}]
        self.writes = []
        self.fail_write = False
        self.remaining = 500
        self.definitions = {}

    def read(self, endpoint):
        if endpoint == f'repos/{REPO}':
            return {'id': REPO_ID, 'full_name': REPO}
        if endpoint == 'rate_limit':
            return {'resources': {'core': {'remaining': self.remaining}}}
        if endpoint == f'repos/{REPO}/pulls/17':
            return deepcopy(self.pr)
        if endpoint.startswith(f'repos/{REPO}/pulls/17/files?'):
            return deepcopy(self.files)
        if endpoint.startswith(f'repos/{REPO}/issues/17/labels?'):
            return deepcopy(self.labels)
        if endpoint in self.definitions:
            return deepcopy(self.definitions[endpoint])
        if endpoint.endswith('layer%3A%20frontend'):
            return {'name': 'layer: frontend', 'color': '006B75', 'description': 'Frontend layer'}
        if endpoint.endswith('automation%3A%20dependabot'):
            return {'name': 'automation: dependabot', 'color': 'C2E0C6', 'description': 'Dependabot'}
        raise AssertionError(endpoint)

    def add(self, number, label):
        self.writes.append((number, label))
        if self.fail_write:
            raise RuntimeError('outcome unknown')
        self.labels.append({'name': label})
        self.pr['updated_at'] = '2026-12-25T03:00:01Z'


def multiple_classification_fixture(namespace):
    api, policy, rules = FakeGitHub(), registry(), deepcopy(RULES)
    if namespace == 'component':
        target, peer = 'component: realtime', 'component: export'
        paths = ['src/Coglatas.Web/Realtime/AppHub.cs', 'src/Coglatas.Application/TenantExports/ExportService.cs']
    else:
        target, peer = 'tech: dotnet', 'tech: typescript'
        paths = ['src/Coglatas.Web/Realtime/AppHub.cs', 'frontend/src/app.ts']
        rules['rules'] += [{'prefix': 'src/Coglatas.Web/', 'labels': [target]},
                           {'prefix': 'frontend/', 'labels': [peer]}]
    api.files = [{'filename': path, 'status': 'modified'} for path in paths]
    api.pr['changed_files'] = len(paths)
    api.labels.append({'name': peer})
    color = '5319E7' if namespace == 'component' else 'C5DEF5'
    policy['namespacePolicies'][namespace] = {'protected': False, 'autoAssignable': True,
        'appliesTo': ['pull-request'], 'cardinality': 'multiple', 'color': color}
    policy['labels'] += [{'name': target, 'namespace': namespace, 'description': target,
                          'lifecycle': 'active', 'automationOwner': 'pr-path-classifier'},
                         {'name': peer, 'namespace': namespace, 'description': peer, 'lifecycle': 'active'}]
    api.definitions[f'repos/{REPO}/labels/{quote(target, safe="")}'] = {
        'name': target, 'color': color, 'description': target}
    return api, policy, rules, target, peer


class PRClassificationTests(unittest.TestCase):
    def setUp(self):
        self.api, self.registry, self.intents, self.rules = FakeGitHub(), registry(), [], RULES

    def run_operation(self, label='layer: frontend', apply=False, intent=None, **kwargs):
        args = {'expected_main': MAIN, 'expected_registry': digest(self.registry), 'expected_rules': digest(self.rules),
                'revision_is_current': lambda value: value == MAIN, 'paused': lambda: False,
                'record_intent': intent or self.intents.append, 'apply': apply}
        args.update(kwargs)
        return reconcile(self.api, self.registry, self.rules, SUBJECT, label, **args)

    def batch_fixture(self):
        self.api, self.registry, self.rules, target, peer = multiple_classification_fixture('component')
        self.api.labels = [{'name': 'manual'}]
        self.api.files.append({'filename': 'frontend/src/app.ts', 'status': 'modified'})
        self.api.pr['changed_files'] = len(self.api.files)
        return (target, 'layer: frontend'), peer

    def run_batch(self, additions, admission, **overrides):
        controls = {'expected_main': MAIN, 'expected_registry': digest(self.registry),
                    'expected_rules': digest(self.rules), 'revision_is_current': lambda value: value == MAIN,
                    'paused': lambda: False, 'apply': True, 'max_labels': 2,
                    'permitted_labels': frozenset(additions), 'admit_operation': admission}
        return reconcile_batch(self.api, self.registry, self.rules, SUBJECT, additions,
                               **(controls | overrides))

    def test_batch_posts_once_and_preserves_manual_labels(self):
        additions, _ = self.batch_fixture()
        posts = []

        def post(number, labels):
            posts.append((number, labels.copy()))
            self.api.labels.extend({'name': label} for label in labels)

        def admit(entry):
            self.intents.append(deepcopy(entry))
            entry['additions'].clear()
            return True

        self.api.add_many = post
        result = self.run_batch(additions, admit)
        self.assertEqual(posts, [(17, list(additions))])
        self.assertEqual(self.intents[0]['additions'], list(additions))
        self.assertEqual(result['status'], 'applied-and-verified')
        self.assertEqual(set(result['afterLabels']), {'manual', *additions})
        self.assertEqual(self.run_batch(additions, admit)['status'], 'unchanged')
        self.assertEqual(len(self.intents), 1)

    def test_batch_rejects_unauthorized_or_unadmitted_set_before_post(self):
        additions, _ = self.batch_fixture()
        with self.assertRaisesRegex(ValueError, 'unauthorized'):
            self.run_batch(additions, self.fail, permitted_labels=frozenset(additions[:1]))
        with self.assertRaisesRegex(ValueError, 'admission denied'):
            self.run_batch(additions, lambda _: False)

    def test_batch_rejects_namespace_conflict_without_partial_write(self):
        additions, _ = self.batch_fixture()
        self.api.labels.append({'name': 'layer: backend'})
        result = self.run_batch(additions, self.fail)
        self.assertEqual(result['status'], 'skipped-existing-classification')

    def test_new_technical_owner_requires_explicit_batch_contract(self):
        additions, _ = self.batch_fixture()
        entry = next(label for label in self.registry['labels'] if label['name'] == 'layer: frontend')
        entry['automationOwner'] = 'pr-technical-classifier'
        with self.assertRaisesRegex(ValueError, 'ownership or scope'):
            self.run_operation('layer: frontend', apply=True)
        result = self.run_batch(additions, self.fail, apply=False)
        self.assertEqual(result['status'], 'planned')
        self.assertEqual(result['additions'], list(additions))
        only_technical = ('layer: frontend',)
        with self.assertRaisesRegex(ValueError, 'admission denied'):
            self.run_batch(only_technical, lambda _: False)
        single = self.run_batch(only_technical, self.fail, apply=False)
        self.assertEqual(single['additions'], list(only_technical))

    def test_scoped_batch_accepts_multiple_corroborated_layers(self):
        self.batch_fixture()
        self.registry['namespacePolicies']['layer']['cardinality'] = 'multiple'
        self.registry['labels'].append({
            'name': 'layer: backend', 'namespace': 'layer', 'description': 'Backend layer',
            'lifecycle': 'active', 'automationOwner': 'pr-technical-classifier',
        })
        self.api.definitions[f'repos/{REPO}/labels/layer%3A%20backend'] = {
            'name': 'layer: backend', 'color': '006B75', 'description': 'Backend layer',
        }
        additions = ('layer: backend', 'layer: frontend')
        result = self.run_batch(additions, self.fail, apply=False)
        self.assertEqual(result['status'], 'planned')
        self.api.labels.append({'name': 'layer: database'})
        result = self.run_batch(additions, self.fail, apply=True)
        self.assertEqual(result['status'], 'skipped-existing-classification')

    def test_batch_rechecks_every_definition_after_admission(self):
        additions, _ = self.batch_fixture()

        def admit(_):
            self.api.definitions[f'repos/{REPO}/labels/layer%3A%20frontend'] = {}
            return True

        with self.assertRaisesRegex(ValueError, 'live label definition'):
            self.run_batch(additions, admit)

    def test_batch_partial_post_is_drift_and_is_not_retried(self):
        additions, _ = self.batch_fixture()
        posts = []

        def post(number, labels):
            posts.append(number)
            self.api.labels.append({'name': labels[0]})

        self.api.add_many = post
        self.assertEqual(self.run_batch(additions, lambda _: True)['status'], 'postcondition-drift')
        self.assertEqual(self.run_batch(additions, self.fail)['status'], 'skipped-partially-present-batch')
        self.assertEqual(posts, [17])

    def test_additive_write_and_idempotency(self):
        self.assertEqual(self.run_operation()['status'], 'planned')
        result = self.run_operation(apply=True)
        self.assertEqual(result['status'], 'applied-and-verified')
        self.assertEqual(self.api.writes, [(17, 'layer: frontend')])
        self.assertEqual(self.intents[0]['event'], 'write-started')
        self.assertEqual(self.run_operation(apply=True)['status'], 'unchanged')

    def test_manual_namespace_and_unrelated_labels_preserved(self):
        self.api.labels += [{'name': 'layer: backend'}]
        self.assertEqual(self.run_operation(apply=True)['status'], 'skipped-existing-classification')
        self.assertEqual(self.api.writes, [])

    def test_manual_namespace_whitespace_and_case_variants_are_preserved(self):
        for manual in ('layer : backend', ' LAYER: backend ', 'LaYeR\t: frontend'):
            with self.subTest(manual=manual):
                self.api = FakeGitHub()
                self.api.labels.append({'name': manual})
                self.assertEqual(self.run_operation(apply=True)['status'], 'skipped-existing-classification')
                self.assertEqual(self.api.writes, [])

    def test_manual_namespace_added_after_intent_blocks_write(self):
        def classify_manually(_entry):
            self.api.labels.append({'name': ' layer : backend'})
        with self.assertRaises(ValueError):
            self.run_operation(apply=True, intent=classify_manually)
        self.assertEqual(self.api.writes, [])

    def test_multiple_component_and_technology_labels_preserve_supported_manual_peers(self):
        for namespace in ('component', 'tech'):
            with self.subTest(namespace=namespace):
                self.api, self.registry, self.rules, target, peer = multiple_classification_fixture(namespace)
                result = self.run_operation(target, apply=True)
                self.assertEqual(result['status'], 'applied-and-verified')
                self.assertEqual(set(result['afterLabels']), {'manual', target, peer})
                self.assertEqual(self.api.writes, [(17, target)])
                self.assertEqual(self.run_operation(target, apply=True)['status'], 'unchanged')

    def test_multiple_namespace_skips_when_any_peer_is_ambiguous_or_unsupported(self):
        for change in ('unsupported', 'unknown', 'case', 'spacing', 'inactive', 'single'):
            with self.subTest(change=change):
                self.api, self.registry, self.rules, target, peer = multiple_classification_fixture('component')
                if change == 'unsupported':
                    self.api.files.pop()
                    self.api.pr['changed_files'] = 1
                elif change == 'unknown':
                    self.api.labels.append({'name': 'component: unknown'})
                elif change == 'case':
                    self.api.labels[-1] = {'name': peer.upper()}
                elif change == 'spacing':
                    self.api.labels[-1] = {'name': peer.replace(':', ' :')}
                elif change == 'inactive':
                    self.registry['labels'][-1]['lifecycle'] = 'proposed'
                else:
                    self.registry['namespacePolicies']['component']['cardinality'] = 'one'
                self.assertEqual(self.run_operation(target, apply=True)['status'], 'skipped-existing-classification')
                self.assertEqual(self.api.writes, [])

    def test_multiple_namespace_rechecks_peer_support_after_intent(self):
        self.api, self.registry, self.rules, target, _ = multiple_classification_fixture('component')
        def remove_peer_evidence(entry):
            self.intents.append(entry)
            self.api.files[1]['filename'] = 'docs/guide.md'
        with self.assertRaisesRegex(ValueError, 'evidence changed'):
            self.run_operation(target, apply=True, intent=remove_peer_evidence)
        self.assertEqual(len(self.intents), 1)
        self.assertEqual(self.api.writes, [])

    def test_other_multiple_namespaces_still_skip_supported_manual_peers(self):
        self.registry['namespacePolicies']['layer']['cardinality'] = 'multiple'
        self.registry['labels'].append({'name': 'layer: backend', 'namespace': 'layer',
                                        'description': 'Backend layer', 'lifecycle': 'active'})
        self.api.files.append({'filename': 'src/Coglatas.Web/Program.cs', 'status': 'modified'})
        self.api.pr['changed_files'] = 2
        self.api.labels.append({'name': 'layer: backend'})
        self.assertEqual(self.run_operation(apply=True)['status'], 'skipped-existing-classification')
        self.assertEqual(self.api.writes, [])

    def test_unapproved_or_protected_policy_fails_closed(self):
        for field, value in [('lifecycle', 'proposed'), ('automationOwner', 'other')]:
            with self.subTest(field=field):
                self.registry = registry()
                self.registry['labels'][0][field] = value
                with self.assertRaises(ValueError):
                    self.run_operation(apply=True)
        self.registry = registry()
        self.registry['namespacePolicies']['layer']['protected'] = True
        with self.assertRaises(ValueError):
            self.run_operation(apply=True)
        self.assertFalse(self.api.writes)

    def test_checked_in_registry_prevents_writes(self):
        root = Path(__file__).resolve().parents[2]
        self.registry = json.loads((root / '.github/labels/registry.json').read_text(encoding='utf-8'))
        with self.assertRaises(ValueError):
            self.run_operation(apply=True)
        self.assertFalse(self.api.writes)

    def test_component_requires_reviewed_active_ownership_and_matching_metadata(self):
        self.api.files = [{'filename': 'src/Coglatas.Web/Realtime/AppHub.cs', 'status': 'modified'}]
        live_read = self.api.read
        def read(endpoint):
            if endpoint.endswith('component%3A%20realtime'):
                return {'name': 'component: realtime', 'color': '5319E7', 'description': 'Component: realtime'}
            return live_read(endpoint)
        self.api.read = read
        self.registry['namespacePolicies']['component'] = {'protected': False, 'autoAssignable': True,
            'appliesTo': ['pull-request'], 'color': '5319E7'}
        self.registry['labels'].append({'name': 'component: realtime', 'namespace': 'component',
            'description': 'Component: realtime', 'lifecycle': 'proposed', 'automationOwner': 'pr-path-classifier'})
        with self.assertRaises(ValueError):
            self.run_operation('component: realtime', apply=True)
        self.assertFalse(self.api.writes)
        self.registry['labels'][-1]['lifecycle'] = 'active'
        self.registry['labels'][-1]['automationOwner'] = 'other'
        with self.assertRaises(ValueError):
            self.run_operation('component: realtime', apply=True)
        self.assertFalse(self.api.writes)
        self.registry['labels'][-1]['automationOwner'] = 'pr-path-classifier'
        self.api.labels.append({'name': ' Component : audit-log'})
        self.assertEqual(self.run_operation('component: realtime', apply=True)['status'], 'skipped-existing-classification')
        self.assertFalse(self.api.writes)
        self.api.labels.pop()
        self.registry['namespacePolicies']['component']['autoAssignable'] = False
        with self.assertRaises(ValueError):
            self.run_operation('component: realtime', apply=True)
        self.registry['namespacePolicies']['component']['autoAssignable'] = True
        self.registry['labels'][-1]['description'] = 'Mismatched metadata'
        with self.assertRaises(ValueError):
            self.run_operation('component: realtime', apply=True)
        self.assertFalse(self.api.writes)
        self.registry['labels'][-1]['description'] = 'Component: realtime'
        self.assertEqual(self.run_operation('component: realtime', apply=True)['status'], 'applied-and-verified')
        self.assertEqual(self.api.writes, [(17, 'component: realtime')])

    def test_identity_pagination_and_budget_fail_closed(self):
        for field, value in [('node_id', 'other'), ('changed_files', 2), ('head', {'sha': 'd' * 40})]:
            with self.subTest(field=field):
                self.api = FakeGitHub()
                self.api.pr[field] = value
                with self.assertRaises(ValueError):
                    self.run_operation(apply=True)
                self.assertFalse(self.api.writes)
        self.api = FakeGitHub()
        self.api.remaining = 10
        with self.assertRaises(ValueError):
            snapshot(self.api, 17)

    def test_file_pagination_and_count_mismatch(self):
        self.api.pr['changed_files'] = 101
        original = self.api.read
        def paginated(endpoint):
            if '/pulls/17/files?' in endpoint:
                if endpoint.endswith('page=1'):
                    return [{'filename': f'frontend/src/{number}.ts', 'status': 'modified'} for number in range(100)]
                return [{'filename': 'frontend/src/100.ts', 'status': 'modified'}] if endpoint.endswith('page=2') else []
            return original(endpoint)
        self.api.read = paginated
        self.assertEqual(len(snapshot(self.api, 17)['paths']), 101)
        self.api.pr['changed_files'] = 102
        with self.assertRaises(ValueError):
            snapshot(self.api, 17)

    def test_head_change_during_pagination_fails_closed(self):
        original = self.api.read
        def changing(endpoint):
            if '/pulls/17/files?' in endpoint:
                self.api.pr['head']['sha'] = 'd' * 40
            return original(endpoint)
        self.api.read = changing
        with self.assertRaises(ValueError):
            self.run_operation(apply=True)
        self.assertFalse(self.api.writes)

    def test_rename_includes_both_paths_and_requires_previous_path(self):
        self.api.files = [{'filename': 'src/Coglatas.Application/Forms/New.cs', 'status': 'renamed',
                           'previous_filename': 'frontend/src/old.ts'}]
        self.assertEqual(set(snapshot(self.api, 17)['paths']),
                         {'src/Coglatas.Application/Forms/New.cs', 'frontend/src/old.ts'})
        self.assertEqual(self.run_operation(apply=True)['status'], 'applied-and-verified')
        self.api = FakeGitHub()
        self.api.files[0]['status'] = 'renamed'
        with self.assertRaises(ValueError):
            self.run_operation(apply=True)
        self.assertFalse(self.api.writes)

    def test_dependabot_requires_immutable_native_identity(self):
        self.api.pr['user'] = {'id': DEPENDABOT_ID, 'login': 'dependabot[bot]', 'type': 'Bot'}
        self.assertEqual(self.run_operation('automation: dependabot', apply=True)['status'], 'applied-and-verified')
        self.api = FakeGitHub()
        self.api.pr['user'] = {'id': 999, 'login': 'dependabot[bot]', 'type': 'Bot'}
        with self.assertRaises(ValueError):
            self.run_operation('automation: dependabot', apply=True)
        self.assertFalse(self.api.writes)

    def test_path_rule_cannot_impersonate_verified_bot_provenance(self):
        rules = deepcopy(RULES)
        rules['rules'].append({'prefix': 'frontend/', 'labels': ['automation: dependabot']})
        with self.assertRaises(ValueError):
            reconcile(self.api, self.registry, rules, SUBJECT, 'automation: dependabot',
                      expected_main=MAIN, expected_registry=digest(self.registry), expected_rules=digest(rules),
                      revision_is_current=lambda value: value == MAIN, paused=lambda: False,
                      record_intent=self.intents.append, apply=True)
        self.assertFalse(self.api.writes)

    def test_changed_evidence_or_pause_after_receipt_stops_before_write(self):
        def change(entry):
            self.intents.append(entry)
            self.api.files[0]['filename'] = 'frontend/src/changed.ts'
        with self.assertRaises(ValueError):
            self.run_operation(apply=True, intent=change)
        self.assertFalse(self.api.writes)
        self.api = FakeGitHub()
        state = {'paused': False}
        def pause(entry):
            state['paused'] = True
        with self.assertRaises(ValueError):
            self.run_operation(apply=True, intent=pause, paused=lambda: state['paused'])
        self.assertFalse(self.api.writes)

    def test_uncertain_write_is_not_retried(self):
        self.api.fail_write = True
        self.assertEqual(self.run_operation(apply=True)['status'], 'write-outcome-uncertain')
        self.assertEqual(len(self.api.writes), 1)

    def test_intent_failure_or_budget_loss_never_writes(self):
        def failed_intent(entry):
            raise OSError('cannot persist')
        with self.assertRaises(OSError):
            self.run_operation(apply=True, intent=failed_intent)
        self.assertFalse(self.api.writes)
        def exhaust(entry):
            self.api.remaining = 0
        with self.assertRaises(ValueError):
            self.run_operation(apply=True, intent=exhaust)
        self.assertFalse(self.api.writes)

    def test_label_metadata_mismatch_stops_before_write(self):
        self.registry['labels'][0]['description'] = 'Different definition'
        with self.assertRaises(ValueError):
            self.run_operation(apply=True)
        self.assertFalse(self.api.writes)

    def test_rules_and_registry_are_bound_and_intent_required(self):
        with self.assertRaises(ValueError):
            self.run_operation(expected_rules='d' * 64)
        with self.assertRaises(ValueError):
            self.run_operation(apply=True, record_intent=None)
        self.assertFalse(self.api.writes)


if __name__ == '__main__':
    unittest.main()
