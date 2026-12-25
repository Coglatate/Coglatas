import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import review_webhook_worker as worker


class API:
    def __init__(self, numbers):
        self.numbers = list(numbers)
        self.changed = False
        self.count_calls = 0
        self.variables = [{'name': 'REVIEW_RECONCILIATION_ENABLED', 'value': 'false'},
                          {'name': 'REVIEW_THREAD_CANARY_ENABLED', 'value': 'false'}]
        self.active = 0

    def request(self, args):
        endpoint = args[0]
        if endpoint == 'graphql':
            self.count_calls += 1
            count = len(self.numbers) + (1 if self.changed and self.count_calls > 1 else 0)
            return {'data': {'rateLimit': {'remaining': 500}, 'repository': {'databaseId': worker.REPO_ID,
                    'nameWithOwner': worker.REPO, 'pullRequests': {'totalCount': count}}}}
        if '/actions/variables?' in endpoint:
            return {'total_count': len(self.variables), 'variables': self.variables}
        if '/actions/workflows/' in endpoint:
            return {'total_count': self.active, 'workflow_runs': []}
        if '/pulls?' in endpoint:
            return [{'number': n, 'state': 'open'} for n in self.numbers]
        raise AssertionError(endpoint)


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name).resolve()
        path = root / 'ledger.sqlite'
        worker.Ledger.initialize(path)
        self.ledger, self.pause = worker.Ledger(path), root / 'pause'

    def schedule(self, api, window, gate=lambda: None):
        return worker.schedule_once(self.ledger, api, self.pause, gate, window * 21600 + 100,
                                    revision=lambda: 'a' * 40)

    def test_rotation_covers_stable_set_and_replay_is_idempotent(self):
        api = API(range(1, 41))
        for window in range(8):
            result = self.schedule(api, window)
            self.assertLessEqual(len(result['numbers']), 5)
        self.assertEqual(self.schedule(api, 7)['inserted'], 0)
        with self.ledger.connect() as db:
            self.assertEqual({r[0] for r in db.execute('SELECT number FROM deliveries')}, set(range(1, 41)))

    def test_uncertain_pr_remains_fenced_while_other_pr_is_claimed(self):
        now = 21600 + 100
        self.ledger.enqueue('a' * 64, 'event-1', 1, now, now)
        self.assertEqual(self.ledger.claim(now)[1], 1)
        self.ledger.interrupt_running()
        self.schedule(API([1, 5]), 1)
        self.assertEqual(self.ledger.claim(now)[1], 5)
        self.assertIsNone(self.ledger.claim(now))

    def test_churn_pause_and_gate_failure_do_not_enqueue(self):
        api = API([1, 5])
        api.changed = True
        with self.assertRaises(ValueError):
            self.schedule(api, 1)
        self.pause.touch()
        with self.assertRaises(ValueError):
            self.schedule(API([1]), 1)
        self.pause.unlink()
        calls = []
        def gate():
            calls.append(1)
            if len(calls) == 2:
                raise ValueError('writer became active')
        with self.assertRaises(ValueError):
            self.schedule(API([1]), 1, gate)
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM deliveries').fetchone()[0], 0)

    def test_pause_mid_batch_can_resume_without_duplicate_or_loss(self):
        api = API([1, 5, 9])
        enqueue = self.ledger.enqueue
        def pause_after_first(*args):
            result = enqueue(*args)
            self.pause.touch()
            return result
        with patch.object(self.ledger, 'enqueue', side_effect=pause_after_first):
            with self.assertRaises(worker.PauseActive):
                self.schedule(api, 1)
        self.pause.unlink()
        result = self.schedule(api, 1)
        self.assertEqual(result['inserted'], 2)
        with self.ledger.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM deliveries').fetchone()[0], 3)

    def test_external_writer_gate_requires_explicit_disabled_vars_and_no_runs(self):
        api = API([1])
        with patch.dict(worker.os.environ, {'REVIEW_EXTERNAL_WRITERS_DISABLED': 'true'}):
            worker.external_writer_gate(api)
            api.variables[0]['value'] = 'true'
            with self.assertRaises(ValueError):
                worker.external_writer_gate(api)
            api.variables[0]['value'] = 'false'
            api.variables.pop()
            with self.assertRaises(ValueError):
                worker.external_writer_gate(api)
            api.variables.append({'name': 'REVIEW_THREAD_CANARY_ENABLED', 'value': 'false'})
            api.active = 1
            with self.assertRaises(ValueError):
                worker.external_writer_gate(api)

    def test_write_requires_gate_even_if_token_is_supplied(self):
        with self.assertRaises(ValueError):
            worker.process_one(self.ledger, self.pause, True, token_provider=object())

    def test_missing_pause_directory_fails_instead_of_silent_pause(self):
        missing = self.pause.parent / 'missing' / 'pause'
        with self.assertRaises(ValueError):
            worker.process_one(self.ledger, missing, False)


if __name__ == '__main__':
    unittest.main()
