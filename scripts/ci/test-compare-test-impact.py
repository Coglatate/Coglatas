import hashlib
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


PILOT = runpy.run_path(str(Path(__file__).with_name("compare-test-impact.py")))
compare = PILOT["compare"]
vitest_tests = PILOT["vitest_tests"]
read_json = PILOT["read_json"]
HEAD = "a" * 40
FEATURE = "frontend/src/app/features/workspaces/workspace-page.spec.ts"
OTHER = "frontend/src/app/features/tasks/task-page.spec.ts"


def receipt(other="failed", selected="passed", **overrides):
    return {
        "revision": HEAD, "runId": 42, "attempt": 1, "complete": True,
        "tests": [{"file": FEATURE, "id": "private test", "outcome": selected},
                  {"file": OTHER, "id": "another private test", "outcome": other}],
        **overrides,
    }


class TestImpactTest(unittest.TestCase):
    def test_reports_omitted_failure_without_emitting_test_identifiers(self):
        result = compare(HEAD, [("M", FEATURE)], receipt())
        self.assertEqual(result["selectedFiles"], [FEATURE])
        self.assertEqual(result["comparison"], "observed")
        self.assertEqual(result["selectedTestCount"], 1)
        self.assertEqual(result["fullTestCount"], 2)
        self.assertEqual(result["observedMissedFailures"], 1)
        self.assertNotIn("private", str(result))

    def test_shared_and_unknown_changes_keep_full_selection(self):
        for changes in ([], [("D", FEATURE)], [("A", FEATURE)], [("M", "global.json")],
                        [("M", "src/Coglatas.Application/Auth/AuthService.cs")],
                        [("M", FEATURE), ("M", "frontend/src/app/shared/button.spec.ts")]):
            with self.subTest(changes=changes):
                result = compare(HEAD, changes, receipt())
                self.assertEqual(result["selection"], "full")
                self.assertEqual(result["selectedTestCount"], 2)
                self.assertEqual(result["observedMissedFailures"], 0)

    def test_other_revision_incomplete_and_skipped_are_distinct(self):
        changes = [("M", FEATURE)]
        for full_suite in (None, receipt(revision="b" * 40), receipt(complete=False)):
            result = compare(HEAD, changes, full_suite)
            self.assertEqual(result["comparison"], "unavailable")
            self.assertIsNone(result["observedMissedFailures"])
        result = compare(HEAD, changes, receipt("passed", "skipped"))
        self.assertEqual(result["comparison"], "incomplete-execution")
        self.assertIsNone(result["observedMissedFailures"])

    def test_rejects_duplicate_observations(self):
        full_suite = receipt()
        full_suite["tests"].append(full_suite["tests"][0])
        with self.assertRaises(ValueError):
            compare(HEAD, [("M", FEATURE)], full_suite)

    def test_passing_retry_cannot_establish_zero_missed_failures(self):
        result = compare(HEAD, [("M", FEATURE)], receipt("passed", attempt=2))
        self.assertEqual(result["comparison"], "retry-only")
        self.assertEqual(result["runId"], 42)
        self.assertEqual(result["attempt"], 2)
        self.assertIsNone(result["observedMissedFailures"])

    def test_cli_reports_retry_metadata_without_using_native_inventory(self):
        full_suite = receipt(attempt=2, vitestReport="unused-retry-report.json")
        del full_suite["tests"]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "receipt.json"
            path.write_text(json.dumps(full_suite), encoding="utf-8")
            process = subprocess.run(
                [sys.executable, "-B", str(Path(__file__).with_name("compare-test-impact.py")),
                 HEAD, HEAD, "--full-receipt", str(path)],
                capture_output=True, text=True, check=True, timeout=15,
            )
        result = json.loads(process.stdout)
        self.assertEqual(result["comparison"], "retry-only")
        self.assertEqual(result["attempt"], 2)
        self.assertIsNone(result["observedMissedFailures"])

    def test_vitest_adapter_projects_paths_names_and_outcomes(self):
        report = {"numTotalTests": 2, "testResults": [{
            "name": f"/work/repo/{FEATURE}", "status": "passed", "assertionResults": [
                {"fullName": "feature renders", "status": "passed"},
                {"fullName": "feature renders", "status": "todo"},
            ],
        }]}
        tests = vitest_tests(report, "/work/repo")
        self.assertEqual([(row["file"], row["outcome"]) for row in tests],
                         [(FEATURE, "passed"), (FEATURE, "skipped")])
        self.assertEqual([row["id"] for row in tests], ["0", "1"])
        with self.assertRaises(ValueError):
            vitest_tests(report, "/work/other")
        self.assertIsNone(vitest_tests({**report, "numTotalTests": 3}, "/work/repo"))

    def test_vitest_suite_error_does_not_establish_zero_missed_failures(self):
        report = {"numTotalTests": 0, "testResults": [{
            "name": f"/work/repo/{OTHER}", "status": "failed", "assertionResults": [],
        }]}
        self.assertIsNone(vitest_tests(report, "/work/repo"))

    def test_local_report_identifies_its_bytes_without_a_github_run_number(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.json"
            data = b'{"testResults":[]}'
            path.write_bytes(data)
            digest = hashlib.sha256(data).hexdigest()
            self.assertEqual(read_json(path, digest), {"testResults": []})
            with self.assertRaises(ValueError):
                read_json(path, "0" * 64)
        local = receipt(producer="local", runId=None, reportSha256=digest)
        result = compare(HEAD, [("M", FEATURE)], local)
        self.assertEqual(result["producer"], "local")
        self.assertEqual(result["reportSha256"], digest)
        self.assertNotIn("runId", result)


if __name__ == "__main__":
    unittest.main()
