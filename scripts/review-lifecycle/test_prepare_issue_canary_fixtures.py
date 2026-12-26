import unittest

from prepare_issue_canary_fixtures import API, BODY, FIXTURES, REPO, REPO_ID, prepare


SHA = 'a' * 40
ENV = {'GITHUB_REPOSITORY': REPO, 'GITHUB_REPOSITORY_ID': str(REPO_ID), 'GITHUB_SHA': SHA,
       'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REF': 'refs/heads/main',
       'GITHUB_RUN_ATTEMPT': '1', 'GH_TOKEN': 'fixture-test-token'}


class FakeApi:
    def __init__(self):
        self.created = []
        self.inventory = []
        self.main_sha = SHA
        self.mutate_second = False
        self.fail_first = False

    def __call__(self, method, endpoint, payload=None):
        if method == 'POST' and endpoint == f'{API}/issues':
            number = 101 + len(self.created)
            issue = {'number': number, **payload, 'state': 'open', 'labels': []}
            self.created.append(issue)
            if self.fail_first:
                raise TimeoutError
            return issue
        if method == 'GET' and endpoint == API:
            return {'id': REPO_ID, 'full_name': REPO, 'default_branch': 'main'}
        if method == 'GET' and endpoint == f'{API}/git/ref/heads/main':
            return {'object': {'sha': 'b' * 40 if self.mutate_second and self.created else self.main_sha}}
        if method == 'GET' and endpoint.startswith(f'{API}/issues?'):
            return self.inventory + self.created
        if method == 'GET' and endpoint.startswith(f'{API}/issues/'):
            return self.created[int(endpoint.rsplit('/', 1)[1]) - 101]
        raise AssertionError((method, endpoint))


class FixtureTests(unittest.TestCase):
    def test_verified_pair_uses_fixed_payloads_and_blocks_later_dispatch(self):
        api, logs = FakeApi(), []
        prepare(api, ENV, logs.append)
        self.assertEqual([row['title'] for row in api.created], list(FIXTURES.values()))
        self.assertTrue(all(row['body'] == BODY and row['labels'] == [] for row in api.created))
        self.assertEqual(logs[-1], 'fixture-create-verified edited #102')
        with self.assertRaisesRegex(ValueError, 'fixture already present'):
            prepare(api, ENV, logs.append)
        self.assertEqual(len(api.created), 2)

    def test_existing_closed_or_renamed_fixture_blocks_all_writes(self):
        api = FakeApi()
        api.inventory = [{'number': 42, 'title': 'renamed', 'body': BODY, 'state': 'closed'}]
        with self.assertRaisesRegex(ValueError, 'fixture already present'):
            prepare(api, ENV, lambda _: None)
        self.assertEqual(api.created, [])

    def test_uncertain_or_stale_first_write_is_not_repeated(self):
        for option, error in [('fail_first', TimeoutError), ('mutate_second', ValueError)]:
            api = FakeApi()
            setattr(api, option, True)
            with self.assertRaises(error):
                prepare(api, ENV, lambda _: None)
            self.assertEqual(len(api.created), 1)

    def test_denies_untrusted_entry_before_network(self):
        for key, value in [('GITHUB_RUN_ATTEMPT', '2'), ('GITHUB_REF', 'refs/heads/topic'),
                           ('GITHUB_REPOSITORY_ID', '1'), ('GITHUB_EVENT_NAME', 'push'), ('GH_TOKEN', '')]:
            with self.assertRaisesRegex(ValueError, 'trusted main dispatch'):
                prepare(None, {**ENV, key: value})
