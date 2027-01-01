#!/usr/bin/env python3
"""Deterministic tests for the native lint debt evidence parser."""
import importlib.util
from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("lint_counts", Path(__file__).with_name("report-frontend-lint-counts.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.summary = {"mode": "enforce", "eslintFatalErrors": 0, "stylelintFatalErrors": 0,
                        "eslintFindings": 2, "eslintFiles": 1, "stylelintFindings": 1,
                        "baselineRegressionRules": 2}
        self.native = {"schema": 1, "files": [{"path": "x.ts", "messages": [
            {"ruleId": "a", "severity": 1, "fatal": False},
            {"ruleId": None, "severity": 2, "fatal": False}]}]}
        self.style = [{"warnings": [{"rule": "b"}], "parseErrors": [], "invalidOptionWarnings": []}]
        self.baseline = {"version": 1, "strategy": "rule-count", "eslint": {"a": 1}, "stylelint": {}}

    def analyze(self):
        for name, data in (("summary.json", self.summary), ("eslint-native.json", self.native),
                           ("stylelint.json", self.style), ("baseline.json", self.baseline)):
            (self.root / name).write_text(json.dumps(data), encoding="utf-8")
        return module.analyze(self.root, self.root / "baseline.json")

    def test_native_null_rule_is_counted_even_without_sarif(self):
        result = self.analyze()["analyzers"]
        self.assertEqual(result["eslint"]["total"], 2)
        self.assertEqual(result["eslint"]["regressions"], 1)
        self.assertEqual(result["stylelint"]["regressions"], 1)

    def test_count_mismatch_is_rejected(self):
        self.summary["eslintFindings"] = 1
        with self.assertRaisesRegex(ValueError, "count does not match"):
            self.analyze()

    def test_fatal_native_message_is_rejected(self):
        self.native["files"][0]["messages"][0]["fatal"] = True
        with self.assertRaisesRegex(ValueError, "Fatal"):
            self.analyze()

    def test_missing_analyzed_files_are_rejected(self):
        self.native["files"] = []
        with self.assertRaisesRegex(ValueError, "Missing native"):
            self.analyze()

    def test_stylelint_parse_error_is_rejected(self):
        self.style[0]["parseErrors"] = [{"text": "error"}]
        with self.assertRaisesRegex(ValueError, "parse errors"):
            self.analyze()

    def test_regression_count_mismatch_is_rejected(self):
        self.summary["baselineRegressionRules"] = 0
        with self.assertRaisesRegex(ValueError, "Rule-regression count"):
            self.analyze()

    def test_inventory_mode_is_not_enforcement(self):
        self.summary["mode"] = "inventory"
        with self.assertRaisesRegex(ValueError, "enforcement-mode"):
            self.analyze()

    def execution(self):
        self.summary["stylelintFiles"] = 1
        self.style[0]["path"] = "x.scss"
        self.analyze()
        (self.root / "eslint.sarif").write_text("{}", encoding="utf-8")
        (self.root / "fatal-errors.json").write_text("[]", encoding="utf-8")
        self.receipt = {"schema": 1, "revision": "a" * 40, "run": "123", "attempt": "2",
                        "mode": "enforce", "exit": 1, "eslint": ["x.ts"], "stylelint": ["x.scss"],
                        "baseline": sha256((self.root / "baseline.json").read_bytes()).hexdigest(),
                        "reports": {name: sha256((self.root / name).read_bytes()).hexdigest()
                                    for name in ("eslint-native.json", "stylelint.json", "summary.json",
                                                 "fatal-errors.json", "eslint.sarif")}}

    def verify(self):
        (self.root / "execution.json").write_text(json.dumps(self.receipt), encoding="utf-8")
        module.verify_execution(self.root, self.root / "baseline.json", "a" * 40, "123", "2")

    def test_execution_binding_and_negative_controls(self):
        self.execution()
        self.verify()
        for key, value in [("revision", "b" * 40), ("run", "122"), ("attempt", "1"),
                           ("mode", "inventory"), ("exit", 0), ("eslint", ["x.ts", "y.ts"])]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.execution()
                self.receipt[key] = value
                self.verify()
        self.execution()
        (self.root / "eslint-native.json").write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            self.verify()
        (self.root / "eslint-native.json").unlink()
        with self.assertRaises(FileNotFoundError):
            self.verify()


if __name__ == "__main__":
    unittest.main()
