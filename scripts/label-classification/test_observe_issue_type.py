import unittest
from observe_issue_type import project


def response():
    return {'data': {'repository': {'issue': {'number': 3, 'updatedAt': '2026-01-01T00:00:00Z',
        'issueType': {'name': 'Bug'}, 'labels': {'totalCount': 1, 'nodes': [{'name': 'area: api'}],
        'pageInfo': {'hasNextPage': False}}}}}}


class IssueObservationTests(unittest.TestCase):
    def test_complete_observation_is_a_non_executable_proposal(self):
        result = project(response(), 3)
        self.assertEqual(result['proposal']['candidate'], 'type: bug')
        self.assertFalse(result['executable'])

    def test_partial_and_count_mismatch_do_not_classify(self):
        for field, value in [('page', True), ('total', 2)]:
            r = response()
            labels = r['data']['repository']['issue']['labels']
            if field == 'page': labels['pageInfo']['hasNextPage'] = value
            else: labels['totalCount'] = value
            self.assertIsNone(project(r, 3)['proposal']['candidate'])
            self.assertTrue(project(r, 3)['proposal']['attention'])

    def test_null_type_or_conflicting_labels_need_attention(self):
        r = response()
        r['data']['repository']['issue']['issueType'] = None
        self.assertTrue(project(r, 3)['proposal']['attention'])
        r = response()
        r['data']['repository']['issue']['labels']['nodes'][0]['name'] = 'bug'
        self.assertTrue(project(r, 3)['proposal']['attention'])

    def test_partial_errors_and_wrong_identity_are_rejected(self):
        r = response()
        r['errors'] = [{'message': 'forbidden'}]
        for bad, number in [(r, 3), (response(), 4), ({'data': None}, 3)]:
            with self.assertRaises(ValueError): project(bad, number)


if __name__ == '__main__':
    unittest.main()
