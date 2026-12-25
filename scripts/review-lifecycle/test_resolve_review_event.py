import copy
import unittest
from datetime import datetime, timedelta, timezone

from resolve_review_event import REPO, REPO_ID, SIGNAL, resolve

NOW = datetime(2026, 12, 25, tzinfo=timezone.utc)


class API:
    def __init__(self):
        self.workflow = {'id': 4, 'path': f'.github/workflows/{SIGNAL}'}
        self.run = {'id': 5, 'workflow_id': 4, 'event': 'pull_request_review', 'status': 'completed',
                    'conclusion': 'success', 'repository': {'id': REPO_ID, 'full_name': REPO},
                    'created_at': NOW.isoformat(), 'pull_requests': [{'number': 12}]}
        self.pr = {'number': 12, 'state': 'open', 'base': {'repo': {'id': REPO_ID}},
                   'head': {'sha': 'a' * 40}}

    def request(self, arguments):
        path = arguments[0]
        return copy.deepcopy(self.workflow if '/workflows/' in path else self.run if '/runs/' in path else self.pr)


class ReviewEventTests(unittest.TestCase):
    def test_valid_current_signal(self):
        self.assertEqual(resolve(API(), 5, NOW), 12)

    def test_rejects_forged_stale_or_ambiguous_signal(self):
        for field, value in [('workflow_id', 99), ('id', 99), ('event', 'workflow_dispatch'),
                             ('conclusion', 'failure'), ('repository', {'id': 1, 'full_name': REPO}),
                             ('pull_requests', []), ('pull_requests', [{'number': 12}, {'number': 13}]),
                             ('created_at', (NOW - timedelta(hours=7)).isoformat()),
                             ('created_at', (NOW + timedelta(seconds=1)).isoformat())]:
            with self.subTest(field=field, value=value):
                api = API()
                api.run[field] = value
                with self.assertRaises(ValueError):
                    resolve(api, 5, NOW)

    def test_rejects_changed_repository_closed_pr_and_invalid_head(self):
        for key, value in [('base', {'repo': {'id': 2}}), ('number', 13), ('state', 'closed'),
                           ('head', {'sha': 'untrusted'})]:
            api = API()
            api.pr[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                resolve(api, 5, NOW)


if __name__ == '__main__':
    unittest.main()
