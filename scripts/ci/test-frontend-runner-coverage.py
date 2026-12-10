#!/usr/bin/env python3
"""Runner native V8 / LCOV scope and actual lint-result refusal controls."""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import qualify_frontend_runner_coverage as runner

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


class RunnerReceiptTests(unittest.TestCase):
    """Use real Git subjects and synthetic V8, converted LCOV and lint receipts."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "repo"
        self.root.mkdir()
        self.raw_dir = self.home / "native"
        self.raw_dir.mkdir()
        self.subject = self.write(SUBJECT, b'const label = "x";\nconst n = 1;\n')
        self.write(runner.CONFIG, b'{"reporter":["lcov"]}\n')
        self.write(runner.TOOL_LOCK, b'{"lockfileVersion":3}\n')
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("add", ".")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "base runner")
        self.base = self.git("rev-parse", "HEAD")
        self.source = 'const label = "🎵";\nconst n = 2;\n'
        self.subject.write_text(self.source, encoding="utf-8")
        self.git("add", SUBJECT)
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "candidate runner")
        self.sha = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.identity = {"sourceSha": self.sha, "treeSha": self.tree, "runId": "123", "attempt": "1"}
        self.native_path = self.raw_dir / "coverage-fixture.json"
        self.native = {"result": [{"url": self.subject.as_uri(), "functions": [{"ranges": [
            {"startOffset": 0, "endOffset": len(self.source.encode("utf-16-le")) // 2, "count": 1},
            {"startOffset": 2, "endOffset": 5, "count": 0}]}]}]}
        self.save_native()
        self.summary = dict(SUMMARY)
        self.save_summary()
        self.write(runner.LINT_DEBT, b'{"fixture":"debt"}\n')
        self.report = self.write(runner.REPORT,
                                 f"SF:{SUBJECT}\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nend_of_record\n".encode())
        self.converter = self.write("scripts/ci/sonar-operational-coverage-tools/node_modules/c8/package.json",
                                    b'{"version":"12.0.0"}\n')
        self.node_version = "v26.14.0"
        context = patch.object(runner, "subprocess", SimpleNamespace(check_output=self.node_version_command))
        context.start()
        self.addCleanup(context.stop)

    def node_version_command(self, args, cwd, text):
        self.assertEqual(args, ["node", "--version"])
        self.assertEqual(cwd, self.root)
        self.assertTrue(text)
        return self.node_version + "\n"

    def write(self, relative, data):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def save_native(self):
        self.native_path.write_text(json.dumps(self.native), encoding="utf-8")

    def save_summary(self):
        self.write(runner.LINT_SUMMARY, json.dumps(self.summary).encode())

    def collect(self, exit_code=1, identity=None):
        return runner.collect(self.root, self.raw_dir, self.base,
                              self.identity if identity is None else identity, exit_code)

    def test_full_receipt_binds_source_native_report_and_failed_lint(self):
        result = self.collect()
        self.assertEqual(result["sourceSha"], self.sha)
        self.assertEqual(result["treeSha"], self.tree)
        self.assertEqual(result["baseSha"], self.base)
        self.assertEqual(result["nativeUtf16Length"], len(self.source.encode("utf-16-le")) // 2)
        self.assertEqual(result["nativeRecords"], [{"sha256": runner.digest(self.native_path), "nativeRanges": 2}])
        self.assertEqual(result["changedLineInventory"]["changedLines"], 2)
        self.assertEqual(result["changedLineInventory"]["visitedChangedLines"], 1)
        self.assertEqual(result["changedLineInventory"]["unvisitedChangedLines"], 1)
        for field, path in (("sourceSha256", SUBJECT), ("convertedLcovSha256", runner.REPORT),
                            ("converterConfigSha256", runner.CONFIG), ("converterLockSha256", runner.TOOL_LOCK),
                            ("lintSummarySha256", runner.LINT_SUMMARY), ("lintDebtSha256", runner.LINT_DEBT)):
            self.assertEqual(result[field], runner.digest(self.root / path))
        self.assertEqual(result["absoluteLintGate"], "FAIL")
        self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")

    def test_actual_successful_lint_remains_diagnostic_only(self):
        self.summary["baselineRegressionRules"] = 0
        self.save_summary()
        result = self.collect(exit_code=0)
        self.assertEqual(result["absoluteLintGate"], "PASS")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")

    def test_noninteger_lint_exit_refused(self):
        for value in (True, False, 1.0, "1", 2):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "absolute lint exit code"):
                self.collect(exit_code=value)

    def test_wrong_checkout_tree_or_sha_refused(self):
        for key, value in (("treeSha", "a" * 40), ("sourceSha", self.base)):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "checkout identity differs"):
                self.collect(identity={**self.identity, key: value})

    def test_invalid_ci_identity_refused(self):
        with self.assertRaisesRegex(ValueError, "Invalid CI identity"):
            self.collect(identity={**self.identity, "attempt": "0"})

    def test_changed_runner_source_refused(self):
        self.subject.write_text("const changed = true;\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "source differs from Git"):
            self.collect()

    def test_absent_native_subject_refused(self):
        self.native["result"][0]["url"] = "file:///unrelated.mjs"
        self.save_native()
        with self.assertRaisesRegex(ValueError, "No original runner"):
            self.collect()

    def test_missing_native_directory_refused(self):
        self.raw_dir = self.home / "absent"
        with self.assertRaisesRegex(ValueError, "Missing private native"):
            self.collect()

    def test_empty_native_coverage_file_refused(self):
        self.native_path.write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "Invalid native coverage file"):
            self.collect()

    def test_wrong_native_utf16_length_refused(self):
        self.native["result"][0]["functions"][0]["ranges"][0]["endOffset"] = len(self.source)
        self.save_native()
        with self.assertRaisesRegex(ValueError, "root span"):
            self.collect()

    def test_lint_status_mismatch_refused(self):
        with self.assertRaisesRegex(ValueError, "does not match the absolute ratchet"):
            self.collect(exit_code=0)

    def test_converter_inputs_must_be_committed_bytes(self):
        for path in (runner.CONFIG, runner.TOOL_LOCK):
            original = (self.root / path).read_bytes()
            self.write(path, b'{"changed":true}\n')
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "Converter input differs"):
                self.collect()
            self.write(path, original)

    def test_wrong_node_or_converter_version_refused(self):
        self.node_version = "v25.0.0"
        with self.assertRaisesRegex(ValueError, "Unexpected Node"):
            self.collect()
        self.node_version = "v26.14.0"
        self.converter.write_text('{"version":"11.0.0"}', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Unexpected existing converter"):
            self.collect()

    def test_cli_binds_identity_and_refuses_overwrite(self):
        output = self.root / "artifacts/frontend-runner-coverage/receipt.json"
        exit_file = self.home / "exit.txt"
        exit_file.write_text("1\n", encoding="utf-8")
        argv = ["qualify_frontend_runner_coverage.py", "--base", self.base, "--raw", str(self.raw_dir),
                "--exit-file", str(exit_file), "--output", str(output)]
        with patch.object(runner, "ROOT", self.root), patch.object(sys, "argv", argv), patch.dict(
            os.environ, {"GITHUB_SHA": self.sha, "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "1"}
        ):
            runner.main()
            original = output.read_bytes()
            self.assertEqual(json.loads(original)["absoluteLintGate"], "FAIL")
            with self.assertRaises(FileExistsError):
                runner.main()
            self.assertEqual(output.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
