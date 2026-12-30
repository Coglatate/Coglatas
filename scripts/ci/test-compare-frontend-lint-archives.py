#!/usr/bin/env python3
"""Controls for diagnostic comparison of exact native lint archives."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import warnings
import zipfile

spec = importlib.util.spec_from_file_location("compare_lint", Path(__file__).with_name("compare-frontend-lint-archives.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ComparisonTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.serial = 0

    def archive(self, rules=None, mutate=None, duplicate=False, provenance=None):
        if rules is None:
            rules = {"a": (3, 2), "b": (1, 0)}
        rows = [{"rule": rule, "current": count, "baseline": ceiling, "delta": count - ceiling}
                for rule, (count, ceiling) in rules.items()]
        total = sum(row["current"] for row in rows)
        over = sum(row["delta"] > 0 for row in rows)
        data = {
            "summary.json": {"mode": "enforce", "eslintFatalErrors": 0, "stylelintFatalErrors": 0,
                             "eslintFiles": 1, "stylelintFiles": 1, "eslintFindings": total,
                             "stylelintFindings": 0, "baselineRegressionRules": over},
            "rule-debt.json": {"schema": 1, "analyzers": {"eslint": {"total": total, "regressions": over, "rules": rows},
                                                       "stylelint": {"total": 0, "regressions": 0, "rules": []}}},
            "eslint-native.json": {"schema": 1, "files": [{"path": "src/fixture.ts", "messages": [
                {"ruleId": rule, "fatal": False, "severity": 1}
                for rule, (count, _) in rules.items() for _ in range(count)]}]},
            "stylelint.json": [{"source": "src/fixture.css", "warnings": [], "parseErrors": [], "invalidOptionWarnings": []}],
            "fatal-errors.json": [],
        }
        if mutate is not None:
            mutate(data)
        self.serial += 1
        path = self.root / f"lint-{self.serial}.zip"
        with zipfile.ZipFile(path, "w") as archive:
            for name, value in data.items():
                archive.writestr(name, json.dumps(value))
            if provenance is not None:
                lines = [f"sourceSha={'a' * 40}", "runId=123", "attempt=1", "v26.13.1", "11.17.0"]
                lines.extend(f"{'b' * 64}  {name}" for name in sorted(module.PROVENANCE_INPUTS))
                for name in sorted(module.PROVENANCE_REPORTS):
                    digest = hashlib.sha256(json.dumps(data[name]).encode()).hexdigest()
                    lines.append(f"{digest}  artifacts/frontend-inspections/{name}")
                archive.writestr("provenance.txt", "\n".join(provenance(lines)) + "\n")
            if duplicate:
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", UserWarning)
                    archive.writestr("summary.json", "{}")
        return path, hashlib.sha256(path.read_bytes()).hexdigest()

    def read(self, *args, **kwargs):
        return module.read_archive(*self.archive(*args, **kwargs))

    def test_net_decrease_does_not_hide_a_regressed_rule(self):
        result = module.compare(self.read(), self.read({"a": (0, 2), "b": (2, 0)}))
        self.assertEqual(result["status"], "DIAGNOSTIC_COMPARISON_COMPLETE")
        self.assertEqual(result["newOrIncreasedRuleCount"], 1)
        self.assertEqual(result["resolvedOverCeilingRuleCount"], 1)
        self.assertEqual(result["newlyOverCeilingRuleCount"], 0)
        self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")

    def test_new_and_absent_zero_ceiling_rules_are_compared(self):
        result = module.compare(self.read(), self.read({"a": (3, 2), "new": (1, 0)}))
        self.assertEqual(result["referenceOnlyRuleCount"], 1)
        self.assertEqual(result["candidateOnlyRuleCount"], 1)
        self.assertEqual(result["newOrIncreasedRuleCount"], 1)
        self.assertEqual(result["newlyOverCeilingRuleCount"], 1)
        self.assertEqual(result["resolvedOverCeilingRuleCount"], 1)
        self.assertEqual(result["ceilingMismatchCount"], 0)

    def test_missing_nonzero_ceiling_is_not_comparable(self):
        result = module.compare(self.read(), self.read({"b": (1, 0)}))
        self.assertEqual(result["status"], "BASELINE_MISMATCH")
        self.assertEqual(result["ceilingMismatchCount"], 1)
        self.assertIsNone(result["resolvedOverCeilingRuleCount"])

    def test_current_artifact_provenance_is_reconciled(self):
        result = self.read(provenance=lambda lines: lines)
        self.assertEqual(result["provenance"]["runId"], "123")
        self.assertEqual(result["provenance"]["sourceSha"], "a" * 40)
        self.assertIn("provenance.txt", result["memberSha256"])
        self.assertIsNone(self.read()["provenance"])

    def test_provenance_rejects_report_digest_drift(self):
        def change(lines):
            lines[-1] = "0" * 64 + lines[-1][64:]
            return lines
        with self.assertRaisesRegex(ValueError, "provenance digest"):
            self.read(provenance=change)

    def test_wrong_hash_refused(self):
        path, _ = self.archive()
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            module.read_archive(path, "0" * 64)

    def test_duplicate_member_refused(self):
        with self.assertRaisesRegex(ValueError, "duplicate lint archive"):
            self.read(duplicate=True)

    def test_duplicate_json_key_refused(self):
        with self.assertRaisesRegex(ValueError, "Duplicate JSON key"):
            module.strict_json(b'{"schema":1,"schema":2}')

    def test_native_rule_count_drift_refused(self):
        def mutate(data):
            data["eslint-native.json"]["files"][0]["messages"][0]["ruleId"] = "other"
        with self.assertRaisesRegex(ValueError, "Rule counts differ"):
            self.read(mutate=mutate)

    def test_duplicate_debt_rule_refused(self):
        def mutate(data):
            rows = data["rule-debt.json"]["analyzers"]["eslint"]["rules"]
            rows.append(dict(rows[0]))
        with self.assertRaisesRegex(ValueError, "duplicate lint debt row"):
            self.read(mutate=mutate)

    def test_fatal_and_invalid_counts_refused(self):
        for mutate in (
            lambda data: data["fatal-errors.json"].append({}),
            lambda data: data["summary.json"].update(eslintFindings=True),
            lambda data: data["summary.json"].update(baselineRegressionRules=0),
            lambda data: data["stylelint.json"][0]["parseErrors"].append({}),
        ):
            with self.subTest(mutate=mutate), self.assertRaises(ValueError):
                self.read(mutate=mutate)


if __name__ == "__main__":
    unittest.main()
