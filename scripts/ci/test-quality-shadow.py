#!/usr/bin/env python3
"""Shadow quality comparison: unknown evidence never implies admission."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from evaluate_quality_shadow import (
    coverage_comparison, duplication_comparison, require_identity, require_policy,
    evaluate_coverage, evaluate_duplication, POLICY, NATIVE_POLICY, SCOPE, CS, WEB, DUP,
    MANIFEST, REPORT, COHORTS, FAMILIES, PRODUCT_COVERAGE_FAMILIES, DIAGNOSTIC_COVERAGE_FAMILIES,
)
from verify_native_coverage_evidence import digest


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


class ShadowReceiptTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.policy = {"schemaVersion": 1, "mode": "SHADOW_ONLY", "admission": "NOT_EVALUATED",
                       "coverage": {"proposedPercent": 80, "productFamilies": PRODUCT_COVERAGE_FAMILIES,
                                    "diagnosticFamilies": DIAGNOSTIC_COVERAGE_FAMILIES},
                       "duplication": {"proposedPercent": 3, "windowLines": 10}}
        self.native = {"qualityThresholds": {
            "changedCodeCoverage": {"state": "NOT_EVALUATED", "proposedPercent": 80,
                                    "productFamilies": PRODUCT_COVERAGE_FAMILIES,
                                    "diagnosticFamilies": DIAGNOSTIC_COVERAGE_FAMILIES},
            "changedCodeDuplication": {"state": "NOT_EVALUATED", "proposedPercent": 3}}}
        self.write(POLICY, self.policy)
        self.write(NATIVE_POLICY, self.native)
        scope = self.root / SCOPE
        scope.parent.mkdir(parents=True, exist_ok=True)
        scope.write_text("source.encoding=UTF-8\n", encoding="utf-8")
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("add", ".")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic policy")
        base = self.git("rev-parse", "HEAD")
        self.git("-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "synthetic candidate")
        self.identity = {"baseSha": base, "sourceSha": self.git("rev-parse", "HEAD"),
                         "treeSha": self.git("rev-parse", "HEAD^{tree}"),
                         "runId": "123", "attempt": "1"}
        self.common = {"schemaVersion": 1, **self.identity, "qualityStatus": "NOT_EVALUATED",
                       "releaseAdmission": "NOT_EVALUATED"}
        entries = [("dotnet-linux", REPORT)] + [(k, v[1]) for k, v in COHORTS.items()]
        reports = []
        for key, path in entries:
            p = self.root / path
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("synthetic " + key, encoding="utf-8")
            reports.append({"id": key, "path": path, "sha256": digest(p)})
        self.manifest = {**self.common, "status": "EVIDENCE_COMPLETE",
                         "policySha256": digest(self.root / NATIVE_POLICY), "reports": reports}
        self.manifest.pop("baseSha")
        self.cs = {**self.common, "metric": "LINUX_OPENCOVER_CHANGED_SEQUENCE_POINT_START_LINES",
                   "status": "INVENTORY_COMPLETE", "changedFiles": 1, "changedLines": 10,
                   "mappedStartLines": 10, "visitedStartLines": 8, "unvisitedStartLines": 2,
                   "fullyVisitedStartLines": 8, "partiallyVisitedStartLines": 0,
                   "unclassifiedChangedLines": 0, "filesWithoutNativePoints": 0,
                   "visitedStartLineRatio": {"numerator": 8, "denominator": 10},
                   "reportSha256": reports[0]["sha256"]}
        self.web = {**self.common, "metric": "NATIVE_CHANGED_LINE_INVENTORY",
                    "status": "INVENTORY_COMPLETE",
                    "scopeSha256": digest(self.root / SCOPE),
                    "families": {"python": row(10, 8, 8), "web": {**row(10, 10, 7), "changedFiles": 2}},
                    "coverageScopes": {"productWeb": row(5, 5, 3), "nonProductWeb": row(5, 5, 4)},
                    "reportSha256": {r["id"]: r["sha256"] for r in reports[1:]}}
        self.duplication = {**self.common, "metric": "EXACT_REPEATED_NONBLANK_PHYSICAL_LINES",
                            "status": "INVENTORY_COMPLETE", "windowLines": 10,
                            "scopeSha256": digest(self.root / SCOPE),
                            "families": {family: dup(100, 3) for family in set(FAMILIES.values())}}
        self.save_coverage()
        self.write(DUP, self.duplication)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def write(self, relative, data):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data), encoding="utf-8")

    def save_coverage(self):
        self.write(MANIFEST, self.manifest)
        for relative, receipt in ((CS, self.cs), (WEB, self.web)):
            receipt["manifestSha256"] = digest(self.root / MANIFEST)
            self.write(relative, receipt)

    def coverage(self):
        return evaluate_coverage(self.root, self.identity, 80)

    def duplication_eval(self):
        return evaluate_duplication(self.root, self.identity, 3)

    def test_committed_policy_identity_and_thresholds(self):
        policy, sha = require_policy(self.root, self.identity["sourceSha"])
        self.assertEqual(policy, self.policy)
        self.assertEqual(sha, digest(self.root / POLICY))

    def test_modified_shadow_and_native_policy_refused(self):
        self.write(POLICY, {**self.policy, "admission": "PASS"})
        with self.assertRaisesRegex(ValueError, "Shadow policy differs"):
            require_policy(self.root, self.identity["sourceSha"])
        self.write(POLICY, self.policy)
        self.write(NATIVE_POLICY, {"qualityThresholds": {}})
        with self.assertRaisesRegex(ValueError, "Native policy differs"):
            require_policy(self.root, self.identity["sourceSha"])

    def test_committed_unapproved_policy_refused(self):
        self.policy["coverage"]["proposedPercent"] = 79
        self.write(POLICY, self.policy)
        self.git("add", POLICY)
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "unapproved synthetic policy")
        with self.assertRaisesRegex(ValueError, "Unapproved shadow policy"):
            require_policy(self.root, self.git("rev-parse", "HEAD"))

    def test_bound_native_families_keep_independent_denominators(self):
        values, inputs = self.coverage()
        self.assertEqual(values["csharp"]["state"], "MEETS_PROPOSAL_FOR_NATIVE_METRIC")
        self.assertEqual(values["python"]["state"], "DIAGNOSTIC_ONLY")
        self.assertEqual(values["web"]["state"], "DIAGNOSTIC_ONLY")
        self.assertEqual(values["nonProductWeb"]["state"], "DIAGNOSTIC_ONLY")
        self.assertEqual(values["productWeb"]["state"], "BELOW_PROPOSAL_FOR_NATIVE_METRIC")
        self.assertIsNone(values["python"]["proposedPercent"])
        self.assertIsNone(values["nonProductWeb"]["proposedPercent"])
        self.assertEqual(values["productWeb"]["proposedPercent"], 80)
        self.assertEqual(values["python"]["unclassifiedLines"], 2)
        self.assertEqual(inputs, {key: digest(self.root / path) for key, path in
                                  (("manifest", MANIFEST), ("csharp", CS), ("web", WEB))})

    def test_operational_native_hits_never_compare_to_product_threshold(self):
        for value in (row(10, 10, 0), row(10, 10, 10), row(10, 0, 0), row(0, 0, 0)):
            result = coverage_comparison(value, None)
            self.assertEqual(result["state"], "DIAGNOSTIC_ONLY")
            self.assertIsNone(result["proposedPercent"])
        invalid = row(1, 1, 1)
        invalid["visitedChangedLines"] = 2
        with self.assertRaisesRegex(ValueError, "reconcile"):
            coverage_comparison(invalid, None)

    def test_web_partition_missing_or_inconsistent_refused(self):
        scopes = self.web.pop("coverageScopes")
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "partition"):
            self.coverage()
        self.web["coverageScopes"] = scopes
        scopes["nonProductWeb"] = row(6, 6, 5)
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "partition does not reconcile"):
            self.coverage()

    def test_incomplete_native_manifest_refused(self):
        self.manifest["status"] = "INCOMPLETE"
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "Incomplete native manifest"):
            self.coverage()

    def test_native_policy_digest_mismatch_refused(self):
        self.manifest["policySha256"] = "0" * 64
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "Native policy digest mismatch"):
            self.coverage()

    def test_stale_attempt_and_wrong_base_refused(self):
        for key, value in (("attempt", "2"), ("baseSha", "a" * 40)):
            old = self.web[key]
            self.web[key] = value
            self.save_coverage()
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "Evidence revision"):
                self.coverage()
            self.web[key] = old

    def test_invalid_inventory_status_refused(self):
        self.cs["status"] = "PASS"
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "Invalid changed-line inventory"):
            self.coverage()

    def test_manifest_binding_mismatch_refused(self):
        self.web["manifestSha256"] = "0" * 64
        self.write(WEB, self.web)
        with self.assertRaisesRegex(ValueError, "manifest binding mismatch"):
            self.coverage()

    def test_duplicate_manifest_report_refused(self):
        self.manifest["reports"].append(self.manifest["reports"][0])
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "Duplicate manifest report"):
            self.coverage()

    def test_wrong_csharp_and_web_report_identity_refused(self):
        old = self.cs["reportSha256"]
        self.cs["reportSha256"] = "0" * 64
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "C# report identity"):
            self.coverage()
        self.cs["reportSha256"] = old
        self.web["reportSha256"]["python"] = "0" * 64
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "Multi-language report identity"):
            self.coverage()

    def test_wrong_native_scope_and_missing_family_refused(self):
        old = self.web["scopeSha256"]
        self.web["scopeSha256"] = "0" * 64
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "Scope digest mismatch"):
            self.coverage()
        self.web["scopeSha256"] = old
        del self.web["families"]["python"]
        self.save_coverage()
        with self.assertRaisesRegex(ValueError, "Missing native language family"):
            self.coverage()

    def test_duplication_receipt_bound_and_per_family(self):
        values, inputs = self.duplication_eval()
        self.assertEqual(set(values), set(FAMILIES.values()))
        self.assertTrue(all(value["state"] == "AT_OR_BELOW_PROPOSAL_FOR_HEURISTIC"
                            for value in values.values()))
        self.assertEqual(inputs, {"duplication": digest(self.root / DUP)})

    def test_invalid_duplication_scope_window_or_family_refused(self):
        for key, value in (("windowLines", 9), ("scopeSha256", "0" * 64),
                           ("families", {}), ("status", "PASS")):
            old = self.duplication[key]
            self.duplication[key] = value
            self.write(DUP, self.duplication)
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "Invalid repeated-line"):
                self.duplication_eval()
            self.duplication[key] = old


if __name__ == "__main__":
    unittest.main()
