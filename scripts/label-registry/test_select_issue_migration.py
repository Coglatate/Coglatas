import unittest

from issue_migration import MAX_ITEMS, build_plan
from provision_minimum import fingerprint
from select_issue_migration import select
from test_issue_migration import DISPOSITIONS, REGISTRY, item, source


FLAGS = ['no-existing-labels', 'work-type-not-established']


def resign(report):
    report['proposalSha256'] = fingerprint({key: value for key, value in report.items() if key != 'proposalSha256'})
    return report


def proposal(*numbers):
    report = source([{**item(number), 'labels': []} for number in numbers])
    for row in report['itemProposal']['items']:
        row['investigationReasons'] = FLAGS.copy()
    return resign(report)


class SelectionTests(unittest.TestCase):
    def test_unlabeled_candidates_are_bounded_sorted_and_preserve_source_flags(self):
        report = proposal(3, 1, 2)
        choices = select(report, DISPOSITIONS, REGISTRY, limit=2)
        self.assertEqual(choices, [{'number': n, 'add': ['status: needs-triage']} for n in (1, 2)])
        plan = build_plan(report, choices, REGISTRY, DISPOSITIONS)
        self.assertEqual([row['investigationReasons'] for row in plan['items']], [FLAGS, FLAGS])
        self.assertEqual(len(select(proposal(*range(1, MAX_ITEMS + 3)), DISPOSITIONS, REGISTRY)), MAX_ITEMS)

    def test_excludes_other_item_kinds_states_labels_flags_conflicts_and_incomplete_evidence(self):
        for change in (
            lambda row: row.update(kind='pull-request'),
            lambda row: row.update(state='closed'),
            lambda row: row['preState'].update(labels=['existing']),
            lambda row: row['preState'].update(evidenceComplete=False),
            lambda row: row['preState'].update(number=2),
            lambda row: row['preState'].update(updatedAt='not a timestamp'),
            lambda row: row['investigationReasons'].append('manual-investigation-required'),
            lambda row: row.pop('investigationReasons'),
            lambda row: row.update(cardinalityConflicts=[{'namespace': 'status'}]),
            lambda row: row.pop('cardinalityConflicts'),
        ):
            with self.subTest(change=change):
                report = proposal(1)
                change(report['itemProposal']['items'][0])
                self.assertEqual(select(resign(report), DISPOSITIONS, REGISTRY), [])

    def test_invalid_provenance_is_rejected_even_for_empty_selection(self):
        for field, value in [('repositoryId', 0), ('issuesAndPullRequests', 2)]:
            report = proposal(1)
            report['capture'][field] = value
            with self.assertRaises(ValueError):
                select(resign(report), DISPOSITIONS, REGISTRY)
        report = proposal(1)
        report['itemProposal']['items'][0]['investigationReasons'] = []
        with self.assertRaises(ValueError):
            select(report, DISPOSITIONS, REGISTRY)
        self.assertEqual(select(resign(report), DISPOSITIONS, REGISTRY), [{'number': 1, 'add': ['status: needs-triage']}])
        with self.assertRaises(ValueError):
            select(proposal(1, 1), DISPOSITIONS, REGISTRY)
        with self.assertRaises(ValueError):
            select(proposal(1), DISPOSITIONS, REGISTRY, limit=MAX_ITEMS + 1)
