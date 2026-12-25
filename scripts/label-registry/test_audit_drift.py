import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from audit_drift import audit


class DriftAuditTests(unittest.TestCase):
    def setUp(self):
        self.registry = {'status': 'proposed', 'namespacePolicies': {'area': {'color': 'ABCDEF', 'protected': False}},
                         'labels': [{'name': 'area: example', 'namespace': 'area', 'description': 'Example'}]}
        self.dispositions = {'entries': [{'name': 'old'}, {'name': 'missing'}]}

    def test_unexpected_and_missing_are_reported_without_deletion(self):
        observed = [{'name': 'old', 'color': '123456', 'description': ''},
                    {'name': 'unexpected', 'color': '123456', 'description': None}]
        result = audit(self.registry, self.dispositions, observed)
        self.assertEqual(result['unexpectedLabels'], ['unexpected'])
        self.assertEqual(result['expectedLegacyMissing'], ['missing'])
        self.assertEqual(result['proposal']['legacyRetained'], ['old'])
        self.assertEqual(result['proposal']['delete'], [])
        self.assertFalse(result['proposal']['executable'])
        self.assertTrue(result['attentionRequired'])

    def test_existing_canonical_and_case_insensitive_legacy(self):
        observed = [{'name': 'OLD', 'color': '123456', 'description': ''},
                    {'name': 'area: example', 'color': 'abcdef', 'description': 'Example'}]
        result = audit(self.registry, self.dispositions, observed)
        self.assertEqual(result['unexpectedLabels'], [])
        self.assertEqual(result['proposal']['unchanged'], ['area: example'])
        self.assertEqual(result['proposal']['legacyRetained'], ['OLD'])

    def test_duplicate_names_do_not_produce_a_report(self):
        observed = [{'name': 'old', 'color': '123456', 'description': ''},
                    {'name': 'OLD', 'color': '123456', 'description': ''}]
        with self.assertRaises(ValueError):
            audit(self.registry, self.dispositions, observed)

    def test_cli_retains_report_and_fails_when_attention_is_required(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as directory:
            root = Path(directory)
            observed = root / 'labels.json'
            output = root / 'report.json'
            observed.write_text(json.dumps([{'name': 'unexpected', 'color': '123456', 'description': ''}]))
            result = subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('audit_drift.py')),
                                     str(observed), '--output', str(output)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertTrue(json.loads(output.read_text())['attentionRequired'])


if __name__ == '__main__':
    unittest.main()
