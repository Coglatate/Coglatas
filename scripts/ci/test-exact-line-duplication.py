#!/usr/bin/env python3
"""Exact repeated-line metric controls, not token/semantic clone tests."""
import unittest

from inventory_exact_line_duplication import duplicate_lines, summarize, exclusions


class DuplicateTests(unittest.TestCase):
    def test_cross_file_exact_blocks_and_changed_union(self):
        sources = {"a.py": ["a", "b", "c", "d"], "b.py": ["a", "b", "c", "d"]}
        report = summarize(sources, {"a.py": {1, 2, 3, 4}}, 3)
        self.assertEqual(report["duplicatedNonblankLines"], 8)
        self.assertEqual(report["duplicatedChangedNonblankLines"], 4)
        self.assertEqual(report["repeatedWindowGroups"], 2)

    def test_overlapping_self_windows_are_not_duplicates(self):
        self.assertEqual(duplicate_lines({"a.py": ["x"] * 4}, 3), ({}, 0))

    def test_disjoint_same_file_repetitions_count_once(self):
        lines, groups = duplicate_lines({"a.py": ["a", "b", "c", "", "a", "b", "c"]}, 3)
        self.assertEqual(lines["a.py"], {1, 2, 3, 5, 6, 7})
        self.assertEqual(groups, 1)

    def test_blank_lines_break_windows(self):
        self.assertEqual(duplicate_lines({"a.py": ["a", "", "b"], "b.py": ["a", "", "b"]}, 2),
                         ({}, 0))

    def test_near_match_not_counted(self):
        self.assertEqual(duplicate_lines({"a.py": ["a", "b", "c"], "b.py": ["a", "b", "d"]}, 3),
                         ({}, 0))

    def test_no_changed_lines_never_claims_percent(self):
        self.assertIsNone(summarize({"a.py": ["a"]}, {}, 2)["changedRepeatedLineRatio"])

    def test_denominator_counts_only_changed_nonblank_lines(self):
        report = summarize({"a.py": ["a", "", "b"]}, {"a.py": {1, 2, 3}}, 2)
        self.assertEqual(report["changedNonblankLines"], 2)
        self.assertEqual(report["duplicatedChangedNonblankLines"], 0)

    def test_out_of_range_refused(self):
        with self.assertRaisesRegex(ValueError, "outside"):
            summarize({"a.py": ["a"]}, {"a.py": {2}}, 2)

    def test_missing_changed_source_refused(self):
        with self.assertRaisesRegex(ValueError, "missing"):
            summarize({}, {"a.py": {1}}, 2)

    def test_scope_preserves_nested_application_artifacts(self):
        rules = exclusions("source.encoding=UTF-8\nduplication.exclusions=artifacts/**,**/obj/**")
        self.assertTrue(any(rule.fullmatch("artifacts/a.py") for rule in rules))
        self.assertFalse(any(rule.fullmatch("src/App/artifacts/a.py") for rule in rules))


if __name__ == "__main__":
    unittest.main()
