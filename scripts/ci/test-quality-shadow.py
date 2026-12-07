#!/usr/bin/env python3
"""Shadow quality comparison: unknown evidence never implies admission."""
import unittest

from evaluate_quality_shadow import coverage_comparison, duplication_comparison, require_identity


def row(total, mapped, hits):
    return {"changedFiles": 1 if total else 0, "changedLines": total,
            "mappedChangedLines": mapped, "visitedChangedLines": hits,
            "unvisitedChangedLines": mapped - hits, "unclassifiedChangedLines": total - mapped,
            "filesWithoutNativePoints": int(total > 0 and mapped == 0),
            "visitedLineRatio": {"numerator": hits, "denominator": mapped} if mapped else None}


def dup(total, repeated):
    return {"changedNonblankLines": total, "duplicatedChangedNonblankLines": repeated,
            "nonblankLines": 100, "duplicatedNonblankLines": 20,
            "changedRepeatedLineRatio": {"numerator": repeated, "denominator": total} if total else None}


class ShadowTests(unittest.TestCase):
    def test_exact_threshold_boundary(self):
        self.assertEqual(coverage_comparison(row(10, 10, 8), 80)["state"],
                         "MEETS_PROPOSAL_FOR_NATIVE_METRIC")
        self.assertEqual(coverage_comparison(row(10, 10, 7), 80)["state"],
                         "BELOW_PROPOSAL_FOR_NATIVE_METRIC")

    def test_mapped_100_percent_does_not_pass_unknown_lines(self):
        result = coverage_comparison(row(100, 1, 1), 80)
        self.assertEqual(result["state"], "INCOMPLETE")
        self.assertEqual(result["allChangedRowsPessimisticScenario"], {"numerator": 1, "denominator": 100})
        self.assertEqual(result["allChangedRowsOptimisticScenario"], {"numerator": 100, "denominator": 100})

    def test_zero_mapped_denominator(self):
        result = coverage_comparison(row(43, 0, 0), 80)
        self.assertEqual(result["state"], "INCOMPLETE")
        self.assertIsNone(result["mappedNativeRatio"])

    def test_no_changes_no_percent(self):
        result = coverage_comparison(row(0, 0, 0), 80)
        self.assertEqual(result["state"], "NO_CHANGED_SUBJECT")
        self.assertIsNone(result["allChangedRowsOptimisticScenario"])

    def test_partial_csharp_is_not_full_hit(self):
        value = {"changedFiles": 1, "changedLines": 2, "mappedStartLines": 2,
                 "visitedStartLines": 2, "fullyVisitedStartLines": 1,
                 "partiallyVisitedStartLines": 1, "unvisitedStartLines": 0,
                 "unclassifiedChangedLines": 0, "filesWithoutNativePoints": 0,
                 "visitedStartLineRatio": {"numerator": 2, "denominator": 2}}
        self.assertEqual(coverage_comparison(value, 80, csharp=True)["state"], "INCOMPLETE")

    def test_inconsistent_counts_refused(self):
        value = row(5, 5, 4)
        value["unclassifiedChangedLines"] = 1
        with self.assertRaisesRegex(ValueError, "reconcile"):
            coverage_comparison(value, 80)

    def test_inconsistent_ratio_refused(self):
        value = row(5, 5, 4)
        value["visitedLineRatio"]["numerator"] = 5
        with self.assertRaisesRegex(ValueError, "ratio"):
            coverage_comparison(value, 80)

    def test_boolean_counts_refused(self):
        value = row(1, 1, 1)
        value["changedLines"] = True
        with self.assertRaisesRegex(ValueError, "count"):
            coverage_comparison(value, 80)

    def test_duplication_boundaries(self):
        self.assertEqual(duplication_comparison(dup(100, 3), 3)["state"],
                         "AT_OR_BELOW_PROPOSAL_FOR_HEURISTIC")
        self.assertEqual(duplication_comparison(dup(100, 4), 3)["state"],
                         "ABOVE_PROPOSAL_FOR_HEURISTIC")

    def test_duplication_zero_denominator(self):
        result = duplication_comparison(dup(0, 0), 3)
        self.assertEqual(result["state"], "NO_CHANGED_SUBJECT")
        self.assertIsNone(result["changedRepeatedLineRatio"])

    def test_impossible_duplicate_counts_refused(self):
        with self.assertRaisesRegex(ValueError, "reconcile"):
            duplication_comparison(dup(1, 2), 3)

    def test_wrong_identity_refused(self):
        receipt = {"schemaVersion": 1, "sourceSha": "a", "qualityStatus": "NOT_EVALUATED",
                   "releaseAdmission": "NOT_EVALUATED"}
        with self.assertRaisesRegex(ValueError, "mismatch"):
            require_identity(receipt, {"sourceSha": "b"})

    def test_admission_claim_refused(self):
        receipt = {"schemaVersion": 1, "sourceSha": "a", "qualityStatus": "PASS",
                   "releaseAdmission": "NOT_EVALUATED"}
        with self.assertRaisesRegex(ValueError, "admission"):
            require_identity(receipt, {"sourceSha": "a"})


if __name__ == "__main__":
    unittest.main()
