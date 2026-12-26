import io
import os
import sys
import unittest
from contextlib import redirect_stderr
from unittest.mock import patch

import native_review_lifecycle_executor as executor
from test_native_review_decision import snapshot

LABEL = 'review: changes-requested'


def registry():
    return {'status': 'active', 'labels': [{'name': LABEL, 'namespace': 'review', 'lifecycle': 'active',
            'automationOwner': executor.OWNER, 'description': 'Changes requested'}],
            'namespacePolicies': {'review': {'protected': False, 'autoAssignable': True,
              'appliesTo': ['pull-request'], 'color': 'AABBCC'}}}


class API:
    def __init__(self, state=None, labels=None):
        self.state = state or snapshot(reviewDecision='CHANGES_REQUESTED')
        self.current = list(labels or [])
        self.writes = 0
        self.fail = False
    def snapshot(self, number): return dict(self.state)
    def labels(self, number): return [{'name': label} for label in self.current]
    def definition(self, label): return {'name': label, 'description': 'Changes requested', 'color': 'aabbcc'}
    def add(self, number, label):
        self.writes += 1
        if self.fail: raise RuntimeError('unknown POST outcome')
        self.current.append(label)


class Ledger:
    def __init__(self): self.events = []
    def prepare(self, intent):
        self.events.append('prepared')
        return {'status': 'durable-fenced', 'intentSha256': executor.registry_digest(intent), 'number': intent['number']}
    def complete(self, intent, after):
        self.events.append('complete')
        return {'status': 'durable-complete', 'intentSha256': executor.registry_digest(intent),
                'afterSha256': executor.registry_digest(after), 'number': intent['number']}
    def uncertain(self, intent): self.events.append('uncertain')


class ExecutorTests(unittest.TestCase):
    def test_qualification_checks_exact_registry_and_never_writes(self):
        api = API(labels=['type: bug'])
        selected_registry = registry()
        guard_calls = []
        main = 'a' * 40
        digest = executor.registry_digest(selected_registry)
        result = executor.qualify(42, selected_registry, api, main, lambda *args: guard_calls.append(args))
        self.assertEqual(result, {'status': 'eligible-at-read', 'label': LABEL,
                                  'mainSha': main, 'registrySha256': digest})
        self.assertEqual(guard_calls, [(main, digest), (main, digest)])
        self.assertEqual(api.writes, 0)

    def test_qualification_rejects_unowned_label_and_metadata_drift(self):
        api = API()
        unowned = registry()
        unowned['labels'][0]['automationOwner'] = 'initial-issue-triage'
        with self.assertRaisesRegex(ValueError, 'ownership is not active'):
            executor.qualify(42, unowned, api, 'a' * 40, lambda *args: None)
        api.definition = lambda label: {'name': label, 'description': 'Changed', 'color': 'aabbcc'}
        with self.assertRaisesRegex(ValueError, 'metadata differs'):
            executor.qualify(42, registry(), api, 'a' * 40, lambda *args: None)
        self.assertEqual(api.writes, 0)

    def test_cli_rejects_missing_token_and_apply_before_github_calls(self):
        args = ['lifecycle', '42', '--expected-main', 'a' * 40]
        for argv, environment in ((args, {}), (args + ['--apply'], {'GH_TOKEN': 'test'})):
            with self.subTest(argv=argv), patch.object(sys, 'argv', argv), \
                 patch.dict(os.environ, environment, clear=True), redirect_stderr(io.StringIO()), \
                 patch.object(executor, 'trusted_revision') as guard, \
                 patch.object(executor, 'ReadOnlyAPI') as api:
                with self.assertRaises(SystemExit):
                    executor.main()
                guard.assert_not_called()
                api.assert_not_called()

    def test_disabled_by_default(self):
        api, log = API(), Ledger()
        self.assertEqual(executor.execute(42, registry(), api, log)['status'], 'disabled')
        self.assertEqual((api.writes, log.events), (0, []))
    def test_write_is_journaled_and_postchecked(self):
        api, log = API(labels=['type: bug']), Ledger()
        self.assertEqual(executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)['status'], 'write-observed')
        self.assertEqual(log.events, ['prepared', 'complete'])
        self.assertEqual(api.current, ['type: bug', LABEL])
    def test_prior_review_label_blocks_transition(self):
        for old in ('review: approved', ' Review: required', 'REVIEW: REQUIRED', ' review : required'):
            api, log = API(labels=[old]), Ledger()
            self.assertEqual(executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)['status'], 'manual-conflict')
            self.assertEqual(api.writes, 0)
    def test_null_closed_and_existing_label_do_not_write(self):
        for state in (snapshot(reviewDecision=None), snapshot(state='CLOSED')):
            api, log = API(state), Ledger()
            executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)
            self.assertEqual(api.writes, 0)
        api, log = API(labels=[LABEL]), Ledger()
        self.assertEqual(executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)['status'], 'unchanged')
    def test_uncertain_write_stays_fenced(self):
        api, log = API(), Ledger()
        api.fail = True
        with self.assertRaises(RuntimeError): executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)
        self.assertEqual(log.events, ['prepared', 'uncertain'])
        self.assertEqual(api.writes, 1)
    def test_missing_or_mismatched_completion_stays_uncertain(self):
        for change in ('missing', 'intent', 'after', 'number', 'exception'):
            class BadCompletion(Ledger):
                def complete(self, intent, after):
                    receipt = super().complete(intent, after)
                    if change == 'exception': raise OSError('storage failed')
                    if change == 'missing': return None
                    if change == 'intent': receipt['intentSha256'] = '0' * 64
                    if change == 'after': receipt['afterSha256'] = '0' * 64
                    if change == 'number': receipt['number'] += 1
                    return receipt
            api, log = API(), BadCompletion()
            with self.subTest(change=change), self.assertRaises((RuntimeError, OSError)):
                executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)
            self.assertEqual(api.writes, 1)
            self.assertEqual(log.events, ['prepared', 'complete', 'uncertain'])

    def test_mutating_completion_arguments_cannot_forge_receipt(self):
        for target in ('intent', 'after'):
            class MutatingLedger(Ledger):
                def complete(self, intent, after):
                    if target == 'intent': intent['add'] = 'review: approved'
                    else: after.append('review: approved')
                    return super().complete(intent, after)
            api, log = API(), MutatingLedger()
            with self.subTest(target=target), self.assertRaises(RuntimeError):
                executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)
            self.assertEqual(api.current, [LABEL])
            self.assertEqual(log.events, ['prepared', 'complete', 'uncertain'])

    def test_mutating_prepare_argument_cannot_forge_receipt_or_write(self):
        class MutatingLedger(Ledger):
            def prepare(self, intent):
                intent['add'] = 'review: approved'
                return super().prepare(intent)
        api, log = API(), MutatingLedger()
        with self.assertRaises(RuntimeError):
            executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)
        self.assertEqual(api.writes, 0)
    def test_missing_or_changed_revision_denies_write(self):
        api, log = API(), Ledger()
        with self.assertRaises(ValueError): executor.execute(42, registry(), api, log, True)
        def drift(*args): raise ValueError('main changed')
        with self.assertRaises(ValueError): executor.execute(42, registry(), api, log, True, 'a' * 40, drift)
        self.assertEqual((api.writes, log.events), (0, []))

    def test_post_intent_revision_drift_keeps_fence(self):
        api, log = API(), Ledger()
        calls = []
        def guard(*args):
            calls.append(args)
            if len(calls) == 2: raise ValueError('main changed')
        with self.assertRaises(ValueError): executor.execute(42, registry(), api, log, True, 'a' * 40, guard)
        self.assertEqual((api.writes, log.events), (0, ['prepared', 'uncertain']))

    def test_unacknowledged_intent_cannot_write(self):
        class Unacknowledged(Ledger):
            def prepare(self, intent): return None
        api = API()
        with self.assertRaises(RuntimeError): executor.execute(42, registry(), api, Unacknowledged(), True, 'a' * 40, lambda *args: None)
        self.assertEqual(api.writes, 0)
    def test_durable_intent_failure_prevents_write(self):
        class BrokenLedger(Ledger):
            def prepare(self, intent):
                self.events.append('prepared')  # The fence may already have persisted.
                raise OSError('storage failed')
        api, log = API(), BrokenLedger()
        with self.assertRaises(OSError): executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)
        self.assertEqual(api.writes, 0)
        self.assertEqual(log.events, ['prepared', 'uncertain'])

    def test_shared_api_baselines_cannot_hide_drift_during_prepare(self):
        for target in ('snapshot', 'definition'):
            class SharedAPI(API):
                def __init__(self):
                    super().__init__()
                    self.metadata = super().definition(LABEL)
                def snapshot(self, number): return self.state
                def definition(self, label): return self.metadata
            api = SharedAPI()
            class MutatingLedger(Ledger):
                def prepare(self, intent):
                    receipt = super().prepare(intent)
                    if target == 'snapshot': api.state['headRefOid'] = 'b' * 40
                    else: api.metadata['description'] = 'changed'
                    return receipt
            log = MutatingLedger()
            with self.subTest(target=target), self.assertRaises(RuntimeError):
                executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)
            self.assertEqual((api.writes, log.events), (0, ['prepared', 'uncertain']))

    def test_changed_evidence_after_intent_retains_fence(self):
        api = API()
        class ChangingLedger(Ledger):
            def prepare(self, intent):
                receipt = super().prepare(intent)
                api.state['reviewDecision'] = 'APPROVED'
                return receipt
        log = ChangingLedger()
        with self.assertRaises(RuntimeError): executor.execute(42, registry(), api, log, True, 'a' * 40, lambda *args: None)
        self.assertEqual((api.writes, log.events), (0, ['prepared', 'uncertain']))
    def test_inactive_ownership_denies_write(self):
        api, log, policy = API(), Ledger(), registry()
        policy['labels'][0]['automationOwner'] = 'someone-else'
        with self.assertRaises(ValueError): executor.execute(42, policy, api, log, True, 'a' * 40, lambda *args: None)
        self.assertEqual((api.writes, log.events), (0, []))


if __name__ == '__main__': unittest.main()
