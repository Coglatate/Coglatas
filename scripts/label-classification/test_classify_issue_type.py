import unittest
from classify_issue_type import classify_issue_type


class IssueTypeClassificationTests(unittest.TestCase):
    def classify(self, name, labels=None, verified=True):
        return classify_issue_type(name, verified=verified, labels_complete=True, current_labels=labels or [])

    def test_known_types_are_proposals(self):
        self.assertEqual(self.classify('Bug')['candidate'], 'type: bug')
        self.assertEqual(self.classify('Feature')['candidate'], 'type: feature')

    def test_unknown_unverified_and_task_are_never_guessed(self):
        for name, verified in [('Task', True), ('Other', True), (None, True), ('Bug', False)]:
            result = self.classify(name, verified=verified)
            self.assertIsNone(result['candidate'])
            self.assertTrue(result['attention'])

    def test_existing_manual_type_is_not_overwritten(self):
        self.assertTrue(self.classify('Bug', ['type: feature'])['attention'])
        self.assertTrue(self.classify('Feature', ['bug'])['attention'])
        self.assertTrue(classify_issue_type('Bug', verified=True, labels_complete=False, current_labels=[])['attention'])
        self.assertIsNone(self.classify('Bug', ['TYPE: BUG'])['candidate'])
        self.assertTrue(self.classify('Bug', ['type: bug', 'type: feature'])['attention'])
        for label in ('type:feature', 'Type:feature', 'type:bug', 'type:  bug', ' type:feature ', 'Type : feature'):
            result = self.classify('Bug', [label])
            self.assertTrue(result['attention'])
            self.assertIsNone(result['candidate'])
        self.assertEqual(self.classify('Bug', ['needs-review'])['candidate'], 'type: bug')

    def test_malformed_input_rejected(self):
        with self.assertRaises(ValueError):
            classify_issue_type('Bug', verified='yes', labels_complete=True, current_labels=[])
        with self.assertRaises(ValueError):
            classify_issue_type('Bug', verified=True, labels_complete=True, current_labels=None)


if __name__ == '__main__':
    unittest.main()
