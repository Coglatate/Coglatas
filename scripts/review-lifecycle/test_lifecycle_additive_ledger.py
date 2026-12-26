import os
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

from lifecycle_additive_ledger import AdditiveLedger, digest
import native_review_lifecycle_executor as executor
from test_native_review_lifecycle_executor import API, LABEL, registry


def intent(number=17):
    return {'number': number, 'head': 'a' * 40, 'decision': 'REVIEW_REQUIRED',
            'beforeLabels': ['component: api'], 'add': 'review: required',
            'registrySha256': 'b' * 64, 'mainSha': 'c' * 40}


class DurableAdditiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.path = os.path.join(self.tmp.name, 'ledger.sqlite')
        self.ledger = AdditiveLedger(self.path)

    def tearDown(self):
        self.tmp.cleanup()

    def test_retained_fence_and_completion_across_restart(self):
        item = intent()
        self.assertEqual(self.ledger.prepare(item)['intentSha256'], digest(item))
        restarted = AdditiveLedger(self.path)
        self.assertTrue(restarted.has_unresolved(17))
        after = ['component: api', 'review: required']
        self.assertEqual(restarted.complete(item, after)['afterSha256'], digest(after))
        self.assertTrue(AdditiveLedger(self.path).has_unresolved(17))
        with self.assertRaises(Exception):
            restarted.prepare(item)

    def test_relative_path_stays_bound_when_working_directory_changes(self):
        original = Path.cwd()
        other = Path(self.tmp.name) / 'other'
        other.mkdir()
        AdditiveLedger(other / 'ledger.sqlite')
        try:
            os.chdir(self.tmp.name)
            ledger = AdditiveLedger('ledger.sqlite')
            ledger.prepare(intent())
            os.chdir(other)
            self.assertTrue(ledger.has_unresolved(17))
            with self.assertRaises(sqlite3.IntegrityError):
                ledger.prepare(intent())
        finally:
            os.chdir(original)

    def test_missing_database_is_not_recreated_during_operation(self):
        self.ledger.prepare(intent())
        Path(self.path).rename(self.path + '.offline')
        with self.assertRaises(sqlite3.OperationalError):
            self.ledger.has_unresolved(17)
        self.assertFalse(Path(self.path).exists())

    def test_uncertain_cannot_be_completed_or_retried(self):
        item = intent()
        self.ledger.prepare(item)
        self.ledger.uncertain(item)
        restarted = AdditiveLedger(self.path)
        self.assertTrue(restarted.has_unresolved(17))
        with self.assertRaises(ValueError):
            restarted.complete(item, ['component: api', 'review: required'])
        with self.assertRaises(Exception):
            restarted.prepare(dict(item, head='d' * 40))

    def test_wrong_postcondition_does_not_release_fence(self):
        item = intent()
        self.ledger.prepare(item)
        with self.assertRaises(ValueError):
            self.ledger.complete(item, ['review: required'])
        self.assertTrue(self.ledger.has_unresolved(17))

    def test_competing_process_admission_is_exclusive(self):
        item = intent()
        barrier = threading.Barrier(2)
        outcomes = []
        def claim(head):
            other = AdditiveLedger(self.path)
            barrier.wait()
            try:
                other.prepare(dict(item, head=head * 40))
                outcomes.append('claimed')
            except Exception:
                outcomes.append('rejected')
        threads = [threading.Thread(target=claim, args=(head,)) for head in ('d', 'e')]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertCountEqual(outcomes, ['claimed', 'rejected'])
        self.assertTrue(self.ledger.has_unresolved(17))

    def test_executor_records_success_and_post_failure_fences(self):
        api = API(labels=['type: bug'])
        result = executor.execute(42, registry(), api, self.ledger, True, 'a' * 40, lambda *args: None)
        self.assertEqual(result['status'], 'write-observed')
        self.assertEqual(api.current, ['type: bug', LABEL])
        self.assertTrue(AdditiveLedger(self.path).has_unresolved(42))

        failed = API()
        failed.fail = True
        failed_ledger = AdditiveLedger(os.path.join(self.tmp.name, 'failed.sqlite'))
        with self.assertRaises(RuntimeError):
            executor.execute(42, registry(), failed, failed_ledger, True, 'a' * 40, lambda *args: None)
        self.assertTrue(failed_ledger.has_unresolved(42))
        with self.assertRaises(Exception):
            executor.execute(42, registry(), API(), failed_ledger, True, 'a' * 40, lambda *args: None)


if __name__ == '__main__':
    unittest.main()
