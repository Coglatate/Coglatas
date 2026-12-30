import unittest
from copy import deepcopy

from pr_webhook_adapter import project_pr_event, reconcile_pr_event
from provision_minimum import fingerprint
from test_apply_initial_pr import FakeAPI, NOW, active_policy, fixture


class PRWebhookAdapterTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeAPI()
        self.registry = active_policy()
        self.event = fixture()
        self.records = []
        self.paused = False
        self.current = True

    def invoke(self, *, apply=True, record=None, payload=None, **kwargs):
        return reconcile_pr_event(
            self.api, self.registry, self.event if payload is None else payload,
            expected_main='a' * 40, expected_registry=fingerprint(self.registry),
            revision_is_current=lambda sha: self.current and sha == 'a' * 40,
            paused=lambda: self.paused, record_intent=record or self.records.append,
            apply=apply, now=NOW, **kwargs)

    def test_projection_discards_contributor_content(self):
        payload = deepcopy(self.event)
        payload['pull_request']['body'] = 'untrusted body'
        payload['pull_request']['title'] = 'untrusted title'
        payload['sender'] = {'login': 'untrusted'}
        projected = project_pr_event(payload, now=NOW)
        self.assertEqual(projected, self.event)
        self.assertNotIn('body', repr(projected))

    def test_fork_content_is_never_evaluated_or_persisted(self):
        payload = deepcopy(self.event)
        payload['pull_request']['head']['repo'] = {'id': 999, 'full_name': 'untrusted/fork'}
        payload['pull_request']['title'] = '$(echo not-executed)'
        self.assertEqual(self.invoke(payload=payload)['status'], 'applied-and-verified')
        self.assertNotIn('not-executed', repr(self.records))
        self.assertNotIn('untrusted/fork', repr(self.records))

    def test_authorized_event_writes_only_after_durable_intent(self):
        def record(entry):
            self.assertEqual(self.api.writes, 0)
            self.assertEqual(entry['mainSha'], 'a' * 40)
            self.assertEqual(entry['registrySha256'], fingerprint(self.registry))
            self.assertEqual(entry['eventSha256'], fingerprint(self.event))
            self.assertEqual(entry['headSha'], 'a' * 40)
            self.records.append(entry)
        self.assertEqual(self.invoke(record=record)['status'], 'applied-and-verified')
        self.assertEqual(self.api.writes, 1)

    def test_planning_does_not_record_or_write(self):
        self.assertEqual(self.invoke(apply=False)['status'], 'planned')
        self.assertEqual(self.records, [])
        self.assertEqual(self.api.writes, 0)

    def test_whitespace_prefixed_manual_review_remains_untouched(self):
        for label in (' review: approved', 'Review : approved'):
            with self.subTest(label=label):
                self.api = FakeAPI()
                self.api.labels.append(label)
                self.assertEqual(self.invoke()['status'], 'skipped-existing-review')
                self.assertEqual(self.api.writes, 0)

    def test_missing_controls_stale_event_or_bad_revision_fail_closed(self):
        with self.assertRaises(ValueError):
            reconcile_pr_event(self.api, self.registry, self.event, expected_main='bad',
                               expected_registry=fingerprint(self.registry), revision_is_current=lambda _: True,
                               paused=lambda: False, record_intent=self.records.append, apply=True, now=NOW)
        self.current = False
        with self.assertRaises(ValueError):
            self.invoke()
        self.current = True
        self.event['pull_request']['updated_at'] = '2026-12-25T11:00:00Z'
        with self.assertRaises(ValueError):
            self.invoke()
        self.assertEqual(self.api.writes, 0)

    def test_drift_during_intent_persistence_stops_before_write(self):
        def human_classification(_):
            self.api.labels.append('review: approved')
        with self.assertRaises(ValueError):
            self.invoke(record=human_classification)
        self.assertEqual(self.api.writes, 0)

    def test_head_change_during_intent_stops_before_write(self):
        def pushed_commit(_):
            self.api.pr['head']['sha'] = 'b' * 40
        with self.assertRaises(ValueError):
            self.invoke(record=pushed_commit)
        self.assertEqual(self.api.writes, 0)

    def test_pause_or_revision_change_during_intent_stops_before_write(self):
        for change in ('pause', 'revision'):
            self.api = FakeAPI()
            self.paused, self.current = False, True
            def record(_):
                if change == 'pause':
                    self.paused = True
                else:
                    self.current = False
            with self.assertRaises(ValueError):
                self.invoke(record=record)
            self.assertEqual(self.api.writes, 0)

    def test_persistence_failure_stops_before_write(self):
        def record(_):
            raise OSError('storage unavailable')
        with self.assertRaises(OSError):
            self.invoke(record=record)
        self.assertEqual(self.api.writes, 0)


if __name__ == '__main__':
    unittest.main()
