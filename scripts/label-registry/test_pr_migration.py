import unittest
from copy import deepcopy

from issue_migration import TRUSTED_REVISION_PAUSE, execute, resume_cursor
from preflight_item import prestate
from pr_migration import ALLOWED, build_plan, matches, policy, pr_evidence, verify_plan
from provision_minimum import fingerprint
from test_issue_migration import DISPOSITIONS, REGISTRY, FakeGitHub, item, receipt


def pr(number):
    value = item(number)
    value['pull_request'] = {}
    value['_pr_migration_evidence'] = {'number': number, 'node_id': value['node_id'], 'state': 'open',
                                       'draft': False, 'head': {'sha': 'a' * 40}}
    return value


def registry_with_pr_owner():
    result = deepcopy(REGISTRY)
    entry = next(x for x in result['labels'] if x['name'] == 'review: required')
    entry['automationOwner'] = 'initial-issue-triage'
    entry['automationOwners'] = ['initial-issue-triage', 'initial-pr-triage']
    result['namespacePolicies']['review']['appliesTo'] = ['issue', 'pull-request']
    return result


def source(registry, items):
    report = {'mode': 'proposal-only', 'executable': False,
              'capture': {'repository': 'Coglatate/Coglatas', 'repositoryId': 1059352319, 'issuesAndPullRequests': len(items)},
              'inputDigests': {'registrySha256': fingerprint(registry), 'dispositionsSha256': fingerprint(DISPOSITIONS)},
              'itemProposal': {'itemsProcessed': len(items), 'items': [
                  {'number': x['number'], 'kind': 'pull-request', 'state': 'open', 'preState': prestate(x),
                   'investigationReasons': [], 'cardinalityConflicts': []} for x in items]}}
    from provision_minimum import REPOSITORY_ID
    report['capture']['repositoryId'] = REPOSITORY_ID
    report['proposalSha256'] = fingerprint(report)
    return report


class PullMigrationTests(unittest.TestCase):
    def setUp(self):
        self.registry = registry_with_pr_owner()
        self.items = [pr(1), pr(2)]
        self.report = source(self.registry, self.items)
        self.plan = build_plan(self.report, [{'number': x['number'], 'headSha': 'a' * 40} for x in self.items], self.registry, DISPOSITIONS)
        self.api = FakeGitHub(self.items)
        self.events = []

    def run_batch(self, after=0):
        return execute(self.plan, self.registry, DISPOSITIONS, self.api, self.plan['planSha256'], after, 10,
                       self.events.append, verifier=verify_plan, allowed_labels=ALLOWED, kind='pull-request',
                       item_matches=matches, post_matches=pr_evidence)

    def test_current_policy_rejects_pr_migration(self):
        original = deepcopy(REGISTRY)
        next(x for x in original['labels'] if x['name'] == 'review: required').pop('automationOwners', None)
        with self.assertRaises(ValueError):
            policy(original)
        with self.assertRaises(ValueError):
            execute(self.plan, original, DISPOSITIONS, self.api, self.plan['planSha256'], 0, 1,
                    self.events.append, verifier=verify_plan, allowed_labels=ALLOWED, kind='pull-request',
                    item_matches=matches, post_matches=pr_evidence)
        self.assertEqual(self.api.writes, [])

    def test_incomplete_or_forged_owner_pair_is_rejected(self):
        for owners, primary in ((['initial-pr-triage'], 'initial-issue-triage'),
                                (['initial-pr-triage', 'initial-issue-triage'], 'initial-pr-triage'),
                                (['initial-pr-triage', 'other'], 'initial-issue-triage')):
            registry = registry_with_pr_owner()
            entry = next(x for x in registry['labels'] if x['name'] == 'review: required')
            entry['automationOwner'], entry['automationOwners'] = primary, owners
            with self.subTest(owners=owners, primary=primary), self.assertRaises(ValueError):
                policy(registry)

    def test_completed_partial_receipt_can_resume(self):
        result = execute(self.plan, self.registry, DISPOSITIONS, self.api, self.plan['planSha256'], 0, 1,
                         self.events.append, verifier=verify_plan, allowed_labels=ALLOWED, kind='pull-request',
                         item_matches=matches, post_matches=pr_evidence)
        self.assertEqual(result['status'], 'partial')
        records = [{'executionId': '00000000-0000-4000-8000-000000000001', **event} for event in self.events]
        cursor = resume_cursor(records, self.plan, self.plan['planSha256'])
        result = execute(self.plan, self.registry, DISPOSITIONS, self.api, self.plan['planSha256'], cursor, 1,
                         self.events.append, verifier=verify_plan, allowed_labels=ALLOWED, kind='pull-request',
                         item_matches=matches, post_matches=pr_evidence)
        self.assertEqual(result['status'], 'complete')
        self.assertEqual(self.api.writes, [1, 2])

    def test_revision_pause_preserves_prior_write_and_rechecks_pending_pr_head(self):
        revisions = iter(['a' * 40, 'a' * 40, 'b' * 40])
        self.api.revision = lambda: next(revisions)
        result = self.run_batch()
        self.assertEqual(result['stopReason'], TRUSTED_REVISION_PAUSE)
        cursor = resume_cursor(receipt(self.events), self.plan, self.plan['planSha256'])
        self.assertEqual(cursor, 1)
        self.api.revision = lambda: 'b' * 40
        self.api.items[2]['_pr_migration_evidence']['head']['sha'] = 'c' * 40
        self.events = []
        self.assertEqual(self.run_batch(after=cursor)['status'], 'complete-with-skips')
        self.assertEqual(self.api.writes, [1])
        self.assertEqual(self.events[1], {'event': 'skipped-drift', 'number': 2})

    def test_bounded_addition_preserves_existing_labels(self):
        self.assertEqual(self.run_batch()['status'], 'complete')
        self.assertEqual(self.api.writes, [1, 2])
        self.assertIn('manual', [x['name'] for x in self.api.items[1]['labels']])

    def test_draft_or_new_head_is_skipped(self):
        self.api.items[1]['_pr_migration_evidence']['draft'] = True
        self.api.items[2]['_pr_migration_evidence']['head']['sha'] = 'b' * 40
        result = self.run_batch()
        self.assertEqual(result['skipped'], 2)
        self.assertEqual(self.api.writes, [])

    def test_new_head_during_intent_prevents_write(self):
        def emit(entry):
            self.events.append(entry)
            if entry['event'] == 'write-started':
                self.api.items[1]['_pr_migration_evidence']['head']['sha'] = 'b' * 40
        result = execute(self.plan, self.registry, DISPOSITIONS, self.api, self.plan['planSha256'], 0, 10,
                         emit, verifier=verify_plan, allowed_labels=ALLOWED, kind='pull-request',
                         item_matches=matches, post_matches=pr_evidence)
        self.assertEqual(result['status'], 'interrupted')
        self.assertEqual(self.api.writes, [])
        self.assertEqual(self.events[-1]['event'], 'write-not-attempted')

    def test_conflicting_review_state_and_wrong_approval_fail(self):
        self.items[0]['labels'].append({'name': 'review: approved'})
        report = source(self.registry, self.items)
        with self.assertRaises(ValueError):
            build_plan(report, [{'number': 1, 'headSha': 'a' * 40}], self.registry, DISPOSITIONS)
        with self.assertRaises(ValueError):
            verify_plan(self.plan, self.registry, DISPOSITIONS, '0' * 64)

    def test_manual_review_namespace_variants_reject_plan_and_execution(self):
        for label in ('review : approved', ' Review: approved ', 'REVIEW\t: approved'):
            with self.subTest(label=label):
                candidate = pr(3)
                candidate['labels'].append({'name': label})
                report = source(self.registry, [candidate])
                with self.assertRaises(ValueError):
                    build_plan(report, [{'number': 3, 'headSha': 'a' * 40}], self.registry, DISPOSITIONS)
                forged = deepcopy(self.plan)
                forged['items'][0]['preState'] = prestate(candidate)
                forged['items'][0]['number'] = 3
                forged['items'] = forged['items'][:1]
                forged['planSha256'] = fingerprint({k: v for k, v in forged.items() if k != 'planSha256'})
                api = FakeGitHub([candidate])
                with self.assertRaises(ValueError):
                    execute(forged, self.registry, DISPOSITIONS, api, forged['planSha256'], 0, 1,
                            self.events.append, verifier=verify_plan, allowed_labels=ALLOWED,
                            kind='pull-request', item_matches=matches, post_matches=pr_evidence)
                self.assertEqual(api.writes, [])

    def test_post_write_head_change_interrupts_following_writes(self):
        original = self.api.add
        def add(number, additions):
            original(number, additions)
            self.api.items[number]['_pr_migration_evidence']['head']['sha'] = 'b' * 40
        self.api.add = add
        self.assertEqual(self.run_batch()['status'], 'interrupted')
        self.assertEqual(self.api.writes, [1])
        self.assertEqual(self.events[-1]['event'], 'postcondition-drift')


if __name__ == '__main__':
    unittest.main()
