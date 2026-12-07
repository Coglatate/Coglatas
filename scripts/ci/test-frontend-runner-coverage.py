#!/usr/bin/env python3
"""Runner native V8 / LCOV scope and actual lint-result refusal controls."""
import copy
from pathlib import Path
import tempfile
import unittest

from qualify_frontend_runner_coverage import native_ranges, validate_report, verify_lint_summary, SUBJECT

URL = "file:///synthetic/run.mjs"
GOOD = {"result": [{"url": URL, "functions": [{"ranges": [
    {"startOffset": 0, "endOffset": 10, "count": 1},
    {"startOffset": 2, "endOffset": 5, "count": 0}
]}]}]}
SUMMARY = {"mode": "enforce", "eslintFindings": 8, "stylelintFindings": 3,
           "eslintFatalErrors": 0, "stylelintFatalErrors": 0, "baselineRegressionRules": 2,
           "eslintFiles": 1, "stylelintFiles": 1}


class RunnerCoverageTests(unittest.TestCase):
    def test_native_utf16_ranges_include_unexecuted_span(self):
        self.assertEqual(native_ranges(GOOD, URL, 10), 2)

    def test_unrelated_script_does_not_count(self):
        self.assertEqual(native_ranges(GOOD, "file:///other.mjs", 10), 0)

    def test_wrong_root_length_refused(self):
        with self.assertRaisesRegex(ValueError, "root span"):
            native_ranges(GOOD, URL, 11)

    def test_transformed_source_refused(self):
        document = copy.deepcopy(GOOD)
        document["source-map-cache"] = {URL: {"data": {}}}
        with self.assertRaisesRegex(ValueError, "transformed"):
            native_ranges(document, URL, 10)

    def test_negative_or_boolean_native_count_refused(self):
        for value in (-1, True):
            document = copy.deepcopy(GOOD)
            document["result"][0]["functions"][0]["ranges"][1]["count"] = value
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "Invalid native"):
                native_ranges(document, URL, 10)

    def test_actual_failed_ratchet_is_valid_inventory(self):
        verify_lint_summary(SUMMARY, 1)
        with self.assertRaisesRegex(ValueError, "exit code"):
            verify_lint_summary(SUMMARY, 0)

    def test_fatal_lint_refused(self):
        with self.assertRaisesRegex(ValueError, "Fatal"):
            verify_lint_summary(dict(SUMMARY, eslintFatalErrors=1), 2)

    def test_inventory_mode_refused(self):
        with self.assertRaisesRegex(ValueError, "enforcement"):
            verify_lint_summary(dict(SUMMARY, mode="inventory"), 0)

    def test_converted_report_scope_and_actual_lines(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "lcov.info"
            path.write_text(f"SF:{SUBJECT}\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nend_of_record\n")
            self.assertEqual(validate_report(path, 2), {1: 1, 2: 0})
            with self.assertRaisesRegex(ValueError, "out-of-range"):
                validate_report(path, 1)
            path.write_text("SF:other.mjs\nDA:1,1\nLF:1\nLH:1\nend_of_record\n")
            with self.assertRaisesRegex(ValueError, "scope"):
                validate_report(path, 2)


if __name__ == "__main__":
    unittest.main()
