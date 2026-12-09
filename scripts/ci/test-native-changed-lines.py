#!/usr/bin/env python3
"""Native multi-language changed-line inventory and refusal controls."""
from pathlib import Path
import tempfile
import unittest

from inventory_changed_native_lines import (
    COHORTS, lcov, cobertura, compile_pattern, exclusion_patterns,
    inventory, relative_source, summarize, compare_operational,
    validate_runner_cohort, RUNNER_SUBJECT,
)


class NativeLinesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.path = self.root / "report"

    def report(self, value):
        self.path.write_text(value, encoding="utf-8")
        return self.path

    def test_lcov_uses_native_rows_not_inflated_header(self):
        files, mismatches = lcov(self.report(
            "TN:\nSF:src/a.ts\nDA:1,1\nDA:3,0\nLF:8\nLH:7\nend_of_record\n"))
        self.assertEqual(files, {"src/a.ts": {1: 1, 3: 0}})
        self.assertEqual(mismatches, 1)

    def test_lcov_duplicate_line_refused(self):
        with self.assertRaisesRegex(ValueError, "duplicate"):
            lcov(self.report("SF:a.ts\nDA:1,1\nDA:1,0\nLF:2\nLH:1\nend_of_record\n"))

    def test_lcov_incomplete_record_refused(self):
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            lcov(self.report("SF:a.ts\nDA:1,1\nend_of_record\n"))

    def test_lcov_duplicate_subject_refused(self):
        record = "SF:a.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record\n"
        with self.assertRaisesRegex(ValueError, "Duplicate native source"):
            lcov(self.report(record + record))

    def test_python_native_class_lines(self):
        document = (f'<coverage><sources><source>{self.root}</source></sources>'
                    '<packages><package><classes><class filename="scripts/a.py">'
                    '<lines><line number="1" hits="0"/><line number="2" hits="3"/></lines>'
                    '</class></classes></package></packages></coverage>')
        files, mismatches = cobertura(self.report(document), self.root)
        self.assertEqual(files, {"scripts/a.py": {1: 0, 2: 3}})
        self.assertEqual(mismatches, 0)

    def test_python_wrong_checkout_refused(self):
        with self.assertRaisesRegex(ValueError, "source root"):
            cobertura(self.report('<coverage><sources><source>/elsewhere</source></sources></coverage>'),
                      self.root)

    def test_unsafe_paths_refused(self):
        for path in ("../a.ts", "/src/a.ts", "a//b.ts", "a/./b.ts", "a\\b.ts", "C:a.ts"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                relative_source(path)

    def test_double_star_matches_root_and_nested(self):
        glob = compile_pattern("**/*.node-test.mjs")
        self.assertIsNotNone(glob.fullmatch("a.node-test.mjs"))
        self.assertIsNotNone(glob.fullmatch("tests/deep/a.node-test.mjs"))
        self.assertIsNone(glob.fullmatch("tests/deep/a.mjs"))

    def test_root_artifacts_does_not_exclude_application_artifacts(self):
        glob = compile_pattern("artifacts/**")
        self.assertIsNotNone(glob.fullmatch("artifacts/a.py"))
        self.assertIsNone(glob.fullmatch("src/App/artifacts/a.py"))

    def test_unsupported_scope_refused(self):
        with self.assertRaisesRegex(ValueError, "Unsupported"):
            compile_pattern("src/[ab].py")

    def test_missing_scope_property_refused(self):
        with self.assertRaisesRegex(ValueError, "missing"):
            exclusion_patterns("source.encoding=UTF-8\nsource.exclusions=artifacts/**")

    def test_unclassified_is_never_credited(self):
        result = summarize({"a.py": {1, 2, 3}, "b.py": {1}}, {"a.py": {1: 2, 2: 0}})
        self.assertEqual(result["mappedChangedLines"], 2)
        self.assertEqual(result["unclassifiedChangedLines"], 2)
        self.assertEqual(result["visitedChangedLines"], 1)
        self.assertEqual(result["filesWithoutNativePoints"], 1)
        self.assertEqual(result["visitedLineRatio"], {"numerator": 1, "denominator": 2})

    def test_zero_denominator_has_no_ratio(self):
        self.assertIsNone(summarize({"a.py": {1}}, {})["visitedLineRatio"])

    def test_conversion_never_adds_hits(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["node-operational"] = ({"a.mjs": {1: 0}}, 0)
        cohorts["node-operational-converted"] = ({"a.mjs": {1: 1, 2: 1}}, 0)
        result = inventory({"a.mjs": {1, 2}}, cohorts, [])
        self.assertEqual(result["families"]["web"]["visitedChangedLines"], 0)
        self.assertEqual(result["families"]["web"]["unclassifiedChangedLines"], 1)
        self.assertEqual(result["operationalCrosscheck"]["differentVisitStates"], 1)
        self.assertFalse(result["operationalCrosscheck"]["countedAsAdditionalCohort"])

    def test_overlap_refused(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["node"] = cohorts["node-pilot"] = ({"a.mjs": {1: 1}}, 0)
        with self.assertRaisesRegex(ValueError, "Overlapping"):
            inventory({}, cohorts, [])

    def test_runner_native_cohort_fills_unmapped_changed_rows(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["frontend-lint-runner"] = ({RUNNER_SUBJECT: {1: 1, 2: 0}}, 0)
        result = inventory({RUNNER_SUBJECT: {1, 2}}, cohorts, [])
        self.assertEqual(result["families"]["web"]["visitedChangedLines"], 1)
        self.assertEqual(result["families"]["web"]["mappedChangedLines"], 2)
        self.assertEqual(result["families"]["web"]["unclassifiedChangedLines"], 0)

    def test_runner_exact_scope_and_changed_inventory(self):
        files = {RUNNER_SUBJECT: {1: 1, 2: 0}}
        changes = {RUNNER_SUBJECT: {1, 2}}
        receipt = {"baseSha": "a" * 40, "changedLineInventory": summarize(changes, files)}
        validate_runner_cohort(files, 0, receipt, "a" * 40, changes)
        with self.assertRaisesRegex(ValueError, "base differs"):
            validate_runner_cohort(files, 0, receipt, "b" * 40, changes)
        with self.assertRaisesRegex(ValueError, "inventory differs"):
            validate_runner_cohort(files, 0, receipt, "a" * 40, {RUNNER_SUBJECT: {2}})
        with self.assertRaisesRegex(ValueError, "scope or summary"):
            validate_runner_cohort({**files, "other.mjs": {1: 1}}, 0, receipt, "a" * 40, changes)

    def test_runner_overlap_is_refused(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        cohorts["frontend-lint-runner"] = cohorts["node"] = ({RUNNER_SUBJECT: {1: 1}}, 0)
        with self.assertRaisesRegex(ValueError, "Overlapping"):
            inventory({RUNNER_SUBJECT: {1}}, cohorts, [])

    def test_scope_exclusion_count_is_explicit(self):
        cohorts = {name: ({}, 0) for name in COHORTS}
        result = inventory({"artifacts/a.py": {1, 2}, "src/a.py": {1}}, cohorts,
                           [compile_pattern("artifacts/**")])
        self.assertEqual(result["excludedChangedLines"], 2)
        self.assertEqual(result["families"]["python"]["unclassifiedChangedLines"], 1)
        self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")


if __name__ == "__main__":
    unittest.main()
