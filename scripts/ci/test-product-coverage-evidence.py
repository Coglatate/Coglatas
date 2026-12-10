#!/usr/bin/env python3
"""Check product coverage evidence boundaries, not Python coverage targets."""
from __future__ import annotations

from pathlib import Path
import tempfile
import unittest

from verify_product_coverage_evidence import angular_counts, require_binding, web_metrics, windows_metrics


class ProductCoverageEvidenceTests(unittest.TestCase):
    def test_audited_angular_cohort(self):
        log = "\x1b[32m Test Files  176 passed (176)\x1b[0m\n      Tests  2361 passed (2361)\n"
        self.assertEqual(angular_counts(log), {"passedFiles": 176, "passedTests": 2361})

    def test_refuse_empty_skipped_or_wrong_cohort(self):
        for log in ("", "Test Files 176 passed (176)\nTests 2360 passed | 1 skipped (2361)\n",
                    "Test Files 1 passed (1)\nTests 1 passed (1)\n"):
            with self.subTest(log=log), self.assertRaises(ValueError):
                angular_counts(log)

    def test_operational_and_test_lines_do_not_credit_product(self):
        source = "frontend/src/app/product.ts"
        absent = "frontend/src/app/absent.ts"
        test = "frontend/src/app/product.spec.ts"
        operational = "tools/runner.mjs"
        row = web_metrics({source: {1: 2, 2: 0}, test: {1: 9}, operational: {1: 9}},
                          {source: {1, 2, 3}, absent: {1}}, {source, absent, test, operational})
        self.assertEqual((row["points"], row["visited"]), (2, 1))
        self.assertEqual(row["productFilesWithoutNativeRecords"], [absent])
        self.assertEqual(row["changedProductLines"]["unclassifiedChangedLines"], 2)
        self.assertEqual(row["nonProductReportFiles"], sorted([test, operational]))

    def test_refuse_tool_only_or_zero_hit_coverage(self):
        for rows in ({"tools/runner.mjs": {1: 1}}, {"frontend/src/app/product.ts": {1: 0}}):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                web_metrics(rows, {}, set(rows))

    def test_stale_receipt_refused(self):
        with self.assertRaises(ValueError):
            require_binding({"runId": "2"}, {"runId": "1"}, ("runId",))

    def test_windows_deduplicates_product_lines_and_excludes_tools(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "report.xml"
            report.write_text('<coverage><packages><package><classes>'
                '<class filename="/_/src/App/a.cs"><lines><line number="1" hits="0"/>'
                '<line number="2" hits="0"/></lines></class>'
                '<class filename="/_/src/App/a.cs"><lines><line number="1" hits="2"/></lines></class>'
                '<class filename="/_/tools/Tool/b.cs"><lines><line number="1" hits="5"/></lines></class>'
                '</classes></package></packages></coverage>', encoding="utf-8")
            receipt = {"coverage": {"sources": {"src/App/a.cs": "bound", "tools/Tool/b.cs": "bound"}},
                       "passedTests": 20}
            row = windows_metrics(report, receipt)
            self.assertEqual((row["points"], row["visited"]), (2, 1))
            receipt["coverage"]["sources"].pop("src/App/a.cs")
            with self.assertRaises(ValueError):
                windows_metrics(report, receipt)


if __name__ == "__main__":
    unittest.main()
