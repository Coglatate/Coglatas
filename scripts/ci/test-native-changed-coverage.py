#!/usr/bin/env python3
"""Changed start-line inventory: positive, partial, missing, provenance refusal."""
import json
from pathlib import Path, PurePosixPath
import subprocess
import tempfile
import unittest

from inventory_changed_csharp_coverage import (
    changed_lines, measure, bind_report, digest, evaluate_limits, REPORT, NATIVE_RECEIPT, MANIFEST,
)

XML = b"""<CoverageSession><Modules><Module><Files>
<File uid="1" fullPath="/_/src/A.cs"/>
<File uid="2" fullPath="/_/src/B.cs"/>
</Files><Classes><Class><Methods><Method><SequencePoints>
<SequencePoint fileid="1" sl="1" vc="1"/>
<SequencePoint fileid="1" sl="1" vc="0"/>
<SequencePoint fileid="1" sl="2" vc="0"/>
<SequencePoint fileid="2" sl="1" vc="1"/>
</SequencePoints></Method></Methods></Class></Classes></Module></Modules></CoverageSession>"""


class ChangedCoverageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.report = self.root / REPORT
        self.report.parent.mkdir(parents=True)
        self.report.write_bytes(XML)

    def measure(self, changes):
        return measure(self.root, changes, self.report)

    def test_partial_and_unclassified_are_distinct(self):
        result = self.measure({"src/A.cs": {1, 2, 3}, "src/C.cs": {1}})
        self.assertEqual(result["mappedStartLines"], 2)
        self.assertEqual(result["visitedStartLines"], 1)
        self.assertEqual(result["fullyVisitedStartLines"], 0)
        self.assertEqual(result["partiallyVisitedStartLines"], 1)
        self.assertEqual(result["unvisitedStartLines"], 1)
        self.assertEqual(result["unclassifiedChangedLines"], 2)
        self.assertEqual(result["filesWithoutNativePoints"], 1)
        self.assertEqual(result["visitedStartLineRatio"], {"numerator": 1, "denominator": 2})
        self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")

    def test_unchanged_code_does_not_credit_changed_line(self):
        result = self.measure({"src/B.cs": {2}})
        self.assertEqual(result["status"], "NO_MEASURABLE_CHANGED_START_LINES")
        self.assertIsNone(result["visitedStartLineRatio"])

    def test_configured_limits_keep_partial_start_lines_and_gaps_visible(self):
        policy = {"minimumFullyVisitedBasisPoints": 5000, "maximumUnclassifiedBasisPoints": 2500}
        partial = self.measure({"src/A.cs": {1, 2, 3}, "src/B.cs": {1}})
        self.assertEqual(evaluate_limits(partial, policy), ["minimumFullyVisitedBasisPoints"])
        self.assertEqual(evaluate_limits(self.measure({"src/B.cs": {1}}), policy), [])
        self.assertEqual(evaluate_limits(self.measure({}), policy), [])
        self.assertEqual(evaluate_limits(self.measure({"src/C.cs": {1}}), policy),
                         ["minimumFullyVisitedBasisPoints", "maximumUnclassifiedBasisPoints"])
        with self.assertRaisesRegex(ValueError, "integer basis points"):
            evaluate_limits(partial, {**policy, "minimumFullyVisitedBasisPoints": True})

    def test_no_changes_never_claims_100_percent(self):
        result = self.measure({})
        self.assertEqual(result["status"], "NO_CHANGED_CSHARP_LINES")
        self.assertIsNone(result["visitedStartLineRatio"])

    def test_unsafe_file_path_refused(self):
        self.report.write_bytes(XML.replace(b"/_/src/A.cs", b"/_/../src/A.cs"))
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            self.measure({"src/A.cs": {1}})

    def test_absolute_linux_archive_paths_use_the_producer_namespace(self):
        producer = PurePosixPath("/runner/source")
        self.report.write_bytes(XML.replace(b"/_/src/A.cs", b"/runner/source/src/A.cs"))
        result = measure(producer, {"src/A.cs": {1}}, self.report)
        self.assertEqual(result["mappedStartLines"], 1)

    def test_other_linux_checkout_is_refused_during_replay(self):
        producer = PurePosixPath("/runner/source")
        self.report.write_bytes(XML.replace(b"/_/src/A.cs", b"/runner/source-other/src/A.cs"))
        with self.assertRaisesRegex(ValueError, "outside checkout"):
            measure(producer, {"src/A.cs": {1}}, self.report)

    def test_unresolved_file_identity_refused(self):
        self.report.write_bytes(XML.replace(b'fileid="1"', b'fileid="99"'))
        with self.assertRaisesRegex(ValueError, "Unresolved"):
            self.measure({"src/A.cs": {1}})

    def test_negative_native_visits_refused(self):
        self.report.write_bytes(XML.replace(b'vc="0"', b'vc="-1"'))
        with self.assertRaisesRegex(ValueError, "Invalid native"):
            self.measure({"src/A.cs": {1}})

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root).decode().strip()

    def init_repo(self):
        self.git("init", "-q")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "core.autocrlf", "false")

    def test_real_git_hunks_include_additions_not_deleted_lines(self):
        self.init_repo()
        src = self.root / "src"
        src.mkdir()
        a = src / "A.cs"
        a.write_text("one\ntwo\nthree\nfour\n", encoding="utf-8")
        (src / "Removed.cs").write_text("removed\n", encoding="utf-8")
        self.git("add", "src")
        self.git("commit", "-qm", "base")
        base = self.git("rev-parse", "HEAD")
        a.write_text("one\nchanged\nthree\n", encoding="utf-8")
        (src / "Removed.cs").unlink()
        (src / "B.cs").write_text("new\n", encoding="utf-8")
        self.git("add", "-A", "src")
        self.git("commit", "-qm", "head")
        head = self.git("rev-parse", "HEAD")
        self.assertEqual(changed_lines(self.root, base, head),
                         {"src/A.cs": {2}, "src/B.cs": {1}})
        a.write_text("not committed\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "committed bytes"):
            changed_lines(self.root, base, head)

    def test_binary_marker_in_source_is_not_git_binary_notice(self):
        self.init_repo()
        src = self.root / "src"
        src.mkdir()
        a = src / "A.cs"
        a.write_text("one\ntwo\n", encoding="utf-8")
        self.git("add", "src")
        self.git("commit", "-qm", "base")
        base = self.git("rev-parse", "HEAD")
        a.write_text("one\nBinary files are just source text\nGIT binary patch\n",
                     encoding="utf-8")
        self.git("add", "src")
        self.git("commit", "-qm", "head")
        self.assertEqual(changed_lines(self.root, base, self.git("rev-parse", "HEAD")),
                         {"src/A.cs": {2, 3}})

    def test_real_git_binary_notice_refused(self):
        self.init_repo()
        src = self.root / "src"
        src.mkdir()
        a = src / "A.cs"
        a.write_text("one\n", encoding="utf-8")
        (self.root / ".gitattributes").write_text("*.cs -diff\n", encoding="utf-8")
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        base = self.git("rev-parse", "HEAD")
        a.write_text("changed\n", encoding="utf-8")
        self.git("add", "src")
        self.git("commit", "-qm", "head")
        with self.assertRaisesRegex(ValueError, "Binary source"):
            changed_lines(self.root, base, self.git("rev-parse", "HEAD"))

    def test_nul_containing_changed_source_refused(self):
        self.init_repo()
        src = self.root / "src"
        src.mkdir()
        a = src / "A.cs"
        a.write_text("one\n", encoding="utf-8")
        self.git("add", "src")
        self.git("commit", "-qm", "base")
        base = self.git("rev-parse", "HEAD")
        a.write_bytes(b"changed\0\n")
        self.git("add", "src")
        self.git("commit", "-qm", "head")
        with self.assertRaisesRegex(ValueError, "NUL in changed source"):
            changed_lines(self.root, base, self.git("rev-parse", "HEAD"))

    def prepare_receipts(self):
        sha, tree, run, attempt = "a" * 40, "b" * 40, "123", "1"
        native = self.root / NATIVE_RECEIPT
        report_hash = digest(self.report)
        native.write_text(json.dumps({"sourceSha": sha, "treeSha": tree,
                                     "scope": "DOTNET_COVERAGE_IMPORT_ONLY_NOT_RELEASE_ACCEPTANCE",
                                     "reportSha256": report_hash}), encoding="utf-8")
        manifest = self.root / MANIFEST
        manifest.parent.mkdir(parents=True)
        manifest.write_text(json.dumps({"schemaVersion": 1, "status": "EVIDENCE_COMPLETE",
            "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED",
            "sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt,
            "reports": [{"id": "dotnet-linux", "path": REPORT,
                         "bytes": self.report.stat().st_size, "sha256": report_hash}],
            "receipts": [{"id": "linux-native", "path": NATIVE_RECEIPT,
                          "sha256": digest(native), "bindings": {REPORT: report_hash}}]}),
            encoding="utf-8")
        return sha, tree, run, attempt

    def test_current_receipts_bind_report(self):
        identity = self.prepare_receipts()
        self.assertEqual(bind_report(self.root, *identity), self.report)

    def test_wrong_attempt_refused(self):
        sha, tree, run, attempt = self.prepare_receipts()
        with self.assertRaisesRegex(ValueError, "current-run"):
            bind_report(self.root, sha, tree, run, "2")

    def test_modified_report_refused(self):
        identity = self.prepare_receipts()
        self.report.write_bytes(XML + b" ")
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            bind_report(self.root, *identity)


if __name__ == "__main__":
    unittest.main()
