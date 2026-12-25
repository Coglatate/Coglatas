import unittest
from unittest.mock import patch

import request_attention_canary as requests
import thread_attention_canary as threads
from review_batch_item import active, process
from review_batch_observe import observe
from select_review_batch import MAX_BATCH, REPO, REPO_ID, collect, select


def registry():
    return {'status': 'active', 'namespacePolicies': {'review-attention': {
        'protected': False, 'appliesTo': ['pull-request']}}, 'labels': [
            {'name': threads.LABEL, 'namespace': 'review-attention', 'lifecycle': 'active',
             'automationOwner': 'review-thread-attention'},
            {'name': requests.LABEL, 'namespace': 'review-attention', 'lifecycle': 'active',
             'automationOwner': 'review-request-attention'}]}


class FakeInventory:
    def __init__(self, numbers):
        self.numbers = numbers
        self.counts = [len(numbers), len(numbers)]

    def request(self, args):
        if args[0] == 'graphql':
            count = self.counts.pop(0)
            return {'data': {'rateLimit': {'remaining': 500}, 'repository': {
                'databaseId': REPO_ID, 'nameWithOwner': REPO, 'pullRequests': {'totalCount': count}}}}
        page = int(args[0].split('page=')[-1])
        return [{'number': number, 'state': 'open'} for number in self.numbers[(page - 1) * 100:page * 100]]


class ReviewBatchTests(unittest.TestCase):
    def test_paginated_inventory_and_count_mismatch(self):
        numbers = list(range(1, 132))
        self.assertEqual(collect(FakeInventory(numbers)), numbers)
        api = FakeInventory(numbers)
        api.counts[-1] += 1
        with self.assertRaises(ValueError):
            collect(api)
        with self.assertRaises(ValueError):
            collect(FakeInventory([1, 1]))

    def test_scheduled_rotation_covers_overloaded_shard(self):
        numbers = list(range(4, 4 * 71 + 1, 4))
        observed = set()
        for window in (0, 4, 8):
            batch = select(numbers, scheduled=True, window=window, after=0, limit=MAX_BATCH)
            self.assertLessEqual(len(batch['numbers']), MAX_BATCH)
            observed.update(batch['numbers'])
        self.assertEqual(observed, set(numbers))

    def test_manual_cursor_and_invalid_budgets(self):
        result = select([3, 1, 2, 4], scheduled=False, window=1, after=1, limit=2)
        self.assertEqual(result['numbers'], [2, 3])
        self.assertEqual(result['nextAfter'], 3)
        with self.assertRaises(ValueError):
            select([1], scheduled=False, window=0, after=0, limit=31)
        with self.assertRaises(ValueError):
            select([1], scheduled=True, window=0, after=1, limit=1)

    def test_quarantined_attention_targets_allow_observation_only(self):
        for number in (1399, 2596, 3647):
            with self.subTest(number=number), \
                 patch.object(threads, 'run', return_value={'status': 'planned'}) as thread, \
                 patch.object(requests, 'run', return_value={'status': 'planned'}) as request:
                with self.assertRaisesRegex(ValueError, 'write quarantined'):
                    process(number, registry(), True, list().append, object(), object())
                thread.assert_not_called()
                request.assert_not_called()
                self.assertEqual(process(number, registry(), False, list().append, object(), object()), 0)
                thread.assert_called_once()
                request.assert_called_once()

    def test_inactive_registry_blocks_apply_but_not_observation(self):
        reg = registry()
        reg['labels'][0]['lifecycle'] = 'proposed'
        events = []
        with patch.object(threads, 'run', return_value={'status': 'planned'}) as t, \
             patch.object(requests, 'run', return_value={'status': 'planned'}) as r:
            self.assertEqual(process(7, reg, True, events.append, object(), object()), 0)
            t.assert_not_called()
            r.assert_called_once()
            self.assertEqual(events[0]['status'], 'skipped-inactive-registry')

    def test_partial_failure_is_reported_and_other_kind_continues(self):
        events = []
        with patch.object(threads, 'run', side_effect=RuntimeError('unavailable')), \
             patch.object(requests, 'run', return_value={'status': 'unchanged'}) as r:
            self.assertEqual(process(7, registry(), True, events.append, object(), object()), 1)
            r.assert_called_once()
        self.assertEqual(events[0]['status'], 'failed-requires-investigation')
        self.assertEqual(events[1]['status'], 'unchanged')

    def test_uncertain_first_write_stops_before_second_kind(self):
        events = []
        def uncertain(_api, _number, _registry, _apply, emit):
            emit({'event': 'before-write', 'number': 7})
            emit({'event': 'write-outcome-uncertain', 'number': 7})
            raise RuntimeError('unknown outcome')
        with patch.object(threads, 'run', side_effect=uncertain), \
             patch.object(requests, 'run', return_value={'status': 'unchanged'}) as second:
            self.assertEqual(process(7, registry(), True, events.append, object(), object()), 1)
            second.assert_not_called()
        self.assertEqual(events[-1]['status'], 'stopped-uncertain-write')

    def test_postcondition_drift_stops_before_second_kind(self):
        events = []
        def drift(_api, _number, _registry, _apply, emit):
            emit({'event': 'before-write', 'number': 7})
            emit({'event': 'postcondition-drift', 'number': 7})
            raise RuntimeError('drift')
        with patch.object(threads, 'run', side_effect=drift), \
             patch.object(requests, 'run') as second:
            self.assertEqual(process(7, registry(), True, events.append, object(), object()), 1)
            second.assert_not_called()
        self.assertEqual(events[-1]['status'], 'stopped-uncertain-write')

    def test_protected_namespace_fails_activation(self):
        reg = registry()
        reg['namespacePolicies']['review-attention']['protected'] = True
        self.assertFalse(active(reg, threads.LABEL))

    def test_observation_continues_after_item_failure_and_reports_it(self):
        events = []
        calls = []
        def fake_item(number, reg, apply, emit):
            calls.append((number, apply))
            return 1 if number == 1 else 0
        self.assertEqual(observe([1, 2], registry(), events.append, fake_item), 1)
        self.assertEqual(calls, [(1, False), (2, False)])
        self.assertEqual(events[-1], {'event': 'observation-complete', 'items': 2, 'failures': 1,
                                      'planned': 0, 'manualRemovalReview': 0})
        with self.assertRaises(ValueError):
            observe([1, 1], registry(), events.append, fake_item)


if __name__ == '__main__':
    unittest.main()
