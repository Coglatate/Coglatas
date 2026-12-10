#!/usr/bin/env python3
"""Exact repeated-line metric controls, not token/semantic clone tests."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import inventory_exact_line_duplication as inventory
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


class DuplicationReceiptTests(unittest.TestCase):
    """Exercise the Git-backed producer against isolated synthetic sources."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.block = "".join(f"line_{i} = {i}\n" for i in range(10)).encode()
        self.write(inventory.SCOPE, b"source.encoding=UTF-8\nduplication.exclusions=artifacts/**,**/obj/**\n")
        self.write("src/original.py", self.block)
        self.write("src/candidate.py", b"# old\n")
        self.write("src/only.ts", self.block)
        self.write("artifacts/ignored.py", self.block)
        self.write("src/obj/ignored.py", self.block)
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("add", ".")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic base")
        self.base = self.git("rev-parse", "HEAD")
        self.write("src/candidate.py", self.block)
        self.git("add", "src/candidate.py")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic candidate")
        self.sha = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.output = self.root / "artifacts/receipt.json"

    def write(self, relative, data):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def execute(self, *, output=None, environment=None):
        env = {"GITHUB_SHA": self.sha, "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "1"}
        env.update(environment or {})
        args = ["inventory_exact_line_duplication.py", "--base", self.base,
                "--output", str(output or self.output)]
        with patch.object(inventory, "ROOT", self.root), patch.object(sys, "argv", args), patch.dict(os.environ, env):
            inventory.main()

    def test_bound_receipt_separates_families_and_exclusions(self):
        self.execute()
        value = json.loads(self.output.read_text(encoding="utf-8"))
        for key, expected in (("sourceSha", self.sha), ("treeSha", self.tree),
                              ("baseSha", self.base), ("runId", "123"), ("attempt", "1")):
            self.assertEqual(value[key], expected)
        self.assertEqual(value["scopeSha256"], inventory.digest(self.root / inventory.SCOPE))
        self.assertEqual(value["qualityStatus"], "NOT_EVALUATED")
        self.assertEqual(value["releaseAdmission"], "NOT_EVALUATED")
        self.assertEqual(value["families"]["python"], {
            "files": 2, "nonblankLines": 20, "repeatedWindowGroups": 1,
            "duplicatedNonblankLines": 20, "changedNonblankLines": 10,
            "duplicatedChangedNonblankLines": 10,
            "changedRepeatedLineRatio": {"numerator": 10, "denominator": 10}})
        self.assertEqual(value["families"]["typescript"]["duplicatedNonblankLines"], 0)
        self.assertIsNone(value["families"]["typescript"]["changedRepeatedLineRatio"])
        self.assertNotIn("line_0", json.dumps(value))
        self.assertNotIn("src/candidate.py", json.dumps(value))

    def test_wrong_checkout_refused(self):
        with self.assertRaisesRegex(ValueError, "Checkout differs"):
            self.execute(environment={"GITHUB_SHA": self.base})
        self.assertFalse(self.output.exists())

    def test_invalid_run_and_attempt_refused(self):
        for env in ({"GITHUB_RUN_ID": "0"}, {"GITHUB_RUN_ATTEMPT": "01"}):
            with self.subTest(env=env), self.assertRaisesRegex(ValueError, "Invalid CI identity"):
                self.execute(environment=env)
        self.assertFalse(self.output.exists())

    def test_changed_committed_scope_refused(self):
        self.write(inventory.SCOPE, b"source.encoding=UTF-8\nduplication.exclusions=src/**\n")
        with self.assertRaisesRegex(ValueError, "scope differs from Git"):
            self.execute()
        self.assertFalse(self.output.exists())

    def test_unchanged_source_tampering_refused(self):
        self.write("src/original.py", b"# changed\n")
        with self.assertRaisesRegex(ValueError, "source differs from Git"):
            self.execute()
        self.assertFalse(self.output.exists())

    def test_output_outside_artifacts_refused(self):
        output = self.root / "receipt.json"
        with self.assertRaises(ValueError):
            self.execute(output=output)
        self.assertFalse(output.exists())

    def test_receipt_never_overwritten(self):
        self.execute()
        original = self.output.read_bytes()
        with self.assertRaises(FileExistsError):
            self.execute()
        self.assertEqual(self.output.read_bytes(), original)

    def test_invalid_scope_properties_refused(self):
        for value in ("source.encoding=UTF-8", "source.encoding=UTF-8\nsource.encoding=UTF-8",
                      "source.encoding=UTF-8\ninvalid"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                exclusions(value)

    def test_invalid_window_refused(self):
        for width in (True, 1, 2.0):
            with self.subTest(width=width), self.assertRaisesRegex(ValueError, "Invalid duplicate window"):
                duplicate_lines({"a.py": ["x", "y"]}, width)


if __name__ == "__main__":
    unittest.main()
