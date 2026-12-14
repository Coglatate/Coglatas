#!/usr/bin/env python3
"""Check product coverage evidence boundaries, not Python coverage targets."""
from __future__ import annotations

from pathlib import Path
import tempfile
import unittest
from xml.etree import ElementTree as ET

from verify_product_coverage_evidence import angular_counts, require_binding, trx_counts, web_metrics, windows_metrics


class ProductCoverageEvidenceTests(unittest.TestCase):
    def test_adopted_product_workflow_has_only_manual_entry_and_product_cohorts(self):
        root = Path(__file__).resolve().parents[2]
        source = (root / ".github/workflows/product-coverage-quality.yml").read_text(encoding="utf-8")
        events = source.split("\non:\n", 1)[1].split("\nconcurrency:\n", 1)[0]
        self.assertEqual(events.strip("\n"),
            "  workflow_dispatch:\n"
            "    inputs:\n"
            "      base_sha:\n"
            "        description: Full reviewed ancestor SHA for changed-product-source inventory\n"
            "        required: true\n"
            "        type: string")
        self.assertIn("QSEC_BASE_SHA: ${{ inputs.base_sha }}", source)
        self.assertIn('CI=true npm --prefix frontend run test:coverage', source)
        self.assertIn('--filter "Portability=CrossPlatform"', source)
        self.assertIn('--collect "XPlat Code Coverage;Format=opencover"', source)
        self.assertIn("python3 -B scripts/ci/verify_product_coverage_evidence.py", source)
        # Refuse workflow drift before restoring or instrumenting product binaries.
        preflight = "      - name: Fail fast on product evidence contract drift\n        run: python -B scripts/ci/test-product-coverage-evidence.py"
        self.assertEqual(source.count(preflight), 1)
        self.assertLess(source.index("      - name: Set up Python for original report verification"), source.index(preflight))
        self.assertLess(source.index(preflight), source.index("      - name: Restore and freshly build revision-stamped Windows binaries"))
        self.assertIn("      - name: Test product scope and evidence refusal controls\n        run: python3 -B scripts/ci/test-product-coverage-evidence.py", source)
        cohort_preflight = "      - name: Verify actual Angular test cohort before backend instrumentation"
        self.assertEqual(source.count(cohort_preflight), 1)
        self.assertLess(source.index("      - name: Collect actual Angular product coverage"), source.index(cohort_preflight))
        self.assertLess(source.index(cohort_preflight), source.index("      - name: Build deterministic production binaries without an external scanner"))
        self.assertIn("print(angular_counts(Path(sys.argv[1]).read_text(encoding='utf-8')))", source)
        for forbidden in ("coverage run", "NODE_V8_COVERAGE", "COVERAGE_PROCESS_START",
                          "artifacts/sonar-python/", "artifacts/sonar-gcp/", "secrets.",
                          "github/codeql-action/init", "github/codeql-action/analyze",
                          "github/codeql-action/autobuild", "dotnet-sonarscanner"):
            self.assertNotIn(forbidden, source)

    def test_temporary_product_replay_preserves_manual_workflow(self):
        root = Path(__file__).resolve().parents[2]
        canonical = (root / ".github/workflows/product-coverage-quality.yml").read_text(encoding="utf-8")
        replay = (root / ".github/workflows/qsec-product-coverage-requalification.yml").read_text(encoding="utf-8")
        substitutions = (
            ("name: Independent Product Coverage Evidence (qualification)", "name: QSEC product coverage requalification (temporary)", 1),
            # The temporary replay is intentionally branch/path restricted.
            # Enumerate the complete reviewed trigger instead of accepting arbitrary YAML.
            (
                "  workflow_dispatch:\n"
                "    inputs:\n"
                "      base_sha:\n"
                "        description: Full reviewed ancestor SHA for changed-product-source inventory\n"
                "        required: true\n"
                "        type: string",
                "  push:\n"
                "    branches: [\"migration/qsec-mig-main-reconciliation-20261212\"]\n"
                "    paths:\n"
                "      - \".github/workflows/qsec-product-coverage-requalification.yml\"\n"
                "      - \"scripts/ci/test-product-coverage-evidence.py\"\n"
                "      - \"scripts/ci/verify_product_coverage_evidence.py\"\n"
                "      # Product source/test and toolchain changes invalidate exact-head evidence.\n"
                "      - \"src/**\"\n"
                "      - \"tests/Coglatas.Tests/**\"\n"
                "      - \"frontend/src/**\"\n"
                "      - \"frontend/package.json\"\n"
                "      - \"frontend/package-lock.json\"\n"
                "      - \"frontend/angular.json\"\n"
                "      - \"frontend/tsconfig*.json\"\n"
                "      - \"frontend/vitest.config.ts\"\n"
                "      - \"Coglatas.slnx\"\n"
                "      - \"global.json\"\n"
                "      - \".config/dotnet-tools.json\"\n"
                "      - \"Directory.Build.*\"\n"
                "      - \"Directory.Packages.props\"\n"
                "      - \"package.json\"\n"
                "      - \"package-lock.json\"\n"
                "      - \"scripts/ci/verify-sonar-*-coverage.py\"\n"
                "      - \"scripts/ci/verify-os-portability-results.mjs\"\n"
                "      - \"scripts/ci/os-portability.contract.json\"",
                1,
            ),
            ("if: github.repository_id == '1261244608' && github.repository_owner_id == '362703801'", "if: github.repository_id == '1261244608' && github.repository_owner_id == '362703801' && github.event_name == 'push' && github.ref == 'refs/heads/migration/qsec-mig-main-reconciliation-20261212'", 2),
            ("QSEC_BASE_SHA: ${{ inputs.base_sha }}", "QSEC_BASE_SHA: \"d7a6f4fe83de9d4585b1456d17a5ea93c365dd11\"", 1),
            ("# Product-only evidence; not a required gate or release authorization.",
             "# Temporary exact-branch, path-triggered replay; remove before Main merge.\n"
             "# Product-only evidence; not a required gate or release authorization.", 1),
        )
        for before, after, count in substitutions:
            self.assertEqual(canonical.count(before), count)
            canonical = canonical.replace(before, after)
        self.assertEqual(replay, canonical)

    def test_audited_angular_cohort(self):
        log = "\x1b[32m Test Files  201 passed (201)\x1b[0m\n      Tests  2698 passed (2698)\n"
        self.assertEqual(angular_counts(log), {"passedFiles": 201, "passedTests": 2698})

    def test_refuse_empty_skipped_or_wrong_cohort(self):
        for log in ("", "Test Files 201 passed (201)\nTests 2697 passed | 1 skipped (2698)\n",
                    "Test Files 1 passed (1)\nTests 1 passed (1)\n",
                    "Test Files 176 passed (176)\nTests 2361 passed (2361)\n",
                    "Test Files 196 passed (196)\nTests 2650 passed (2650)\n",
                    "Test Files 200 passed (200)\nTests 2698 passed (2698)\n",
                    "Test Files 202 passed (202)\nTests 2698 passed (2698)\n",
                    "Test Files 201 passed (201)\nTests 2684 passed (2684)\n",
                    "Test Files 201 passed (201)\nTests 2686 passed (2686)\n",
                    "Test Files 201 passed (201)\nTests 2696 passed (2696)\n",
                    "Test Files 201 passed (201)\nTests 2699 passed (2699)\n"):
            with self.subTest(log=log), self.assertRaises(ValueError):
                angular_counts(log)

    def test_angular_duplicate_or_nonpassing_summary_refused(self):
        log = "Test Files 201 passed (201)\nTests 2698 passed (2698)\n"
        for extra in ("Tests 1 failed (1)\n", "Test Files 1 passed (1)\n",
                      "Tests 2698 passed (2698)\n", "Tests 2697 passed | 1 skipped (2698)\n"):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                angular_counts(log + extra)

    @staticmethod
    def native_trx():
        ns = "http://microsoft.com/schemas/VisualStudio/TeamTest/2010"
        document = ET.Element("{" + ns + "}TestRun")
        results = ET.SubElement(document, "{" + ns + "}Results")
        for number in ("1", "2"):
            ET.SubElement(results, "{" + ns + "}UnitTestResult",
                          {"executionId": "execution-" + number, "testId": "test-" + number,
                           "outcome": "Passed"})
        summary = ET.SubElement(document, "{" + ns + "}ResultSummary", {"outcome": "Completed"})
        counters = {key: "2" for key in ("total", "executed", "passed")}
        counters.update({key: "0" for key in (
            "failed", "error", "timeout", "aborted", "inconclusive", "notRunnable",
            "notExecuted", "disconnected", "warning", "completed", "inProgress",
            "pending", "passedButRunAborted",
        )})
        counter = ET.SubElement(summary, "{" + ns + "}Counters", counters)
        return document, results, summary, counter

    def test_native_trx_all_passed_counts(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "backend-tests.trx"
            document, _, _, _ = self.native_trx()
            ET.ElementTree(document).write(path, encoding="utf-8")
            self.assertEqual(trx_counts(path), {"totalTests": 2, "executedTests": 2, "passedTests": 2})

    def test_native_trx_refuses_partial_duplicate_or_inconsistent_execution(self):
        edits = (
            lambda d, r, s, c: r[0].set("outcome", "Failed"),
            lambda d, r, s, c: c.set("notExecuted", "1"),
            lambda d, r, s, c: c.set("passed", "1"),
            lambda d, r, s, c: c.attrib.pop("failed"),
            lambda d, r, s, c: r[1].set("executionId", r[0].get("executionId")),
            lambda d, r, s, c: r[0].attrib.pop("testId"),
            lambda d, r, s, c: d.append(ET.Element(r.tag)),
            lambda d, r, s, c: s.set("outcome", "Failed"),
            lambda d, r, s, c: s.append(ET.Element(c.tag, c.attrib)),
            lambda d, r, s, c: r.clear(),
            lambda d, r, s, c: c.set("executed", "-2"),
        )
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "backend-tests.trx"
            for index, edit in enumerate(edits):
                document, results, summary, counter = self.native_trx()
                edit(document, results, summary, counter)
                ET.ElementTree(document).write(path, encoding="utf-8")
                with self.subTest(index=index), self.assertRaises(ValueError):
                    trx_counts(path)

    def test_json_test_data_does_not_increase_product_denominator(self):
        fixture = "frontend/src/app/features/aq/aq-attempt-order.vectors.json"
        product = "frontend/src/app/product.ts"
        row = web_metrics({product: {1: 0, 2: 1}, fixture: {1: 1}},
                          {product: {1, 2}}, {product, fixture})
        self.assertEqual((row["points"], row["visited"]), (2, 1))
        self.assertEqual(row["nonProductReportFiles"], [fixture])
        self.assertEqual(row["nonProductReportLineRecords"], 1)
        self.assertEqual(row["nonProductReportVisitedLineRecords"], 1)
        with self.assertRaises(ValueError):
            web_metrics({fixture: {1: 1}}, {}, {fixture})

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
