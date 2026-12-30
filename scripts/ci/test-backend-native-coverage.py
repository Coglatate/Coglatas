"""Exercise coverage artifact provenance and the real point comparator."""

import importlib.util
import json
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


trial = load("backend-native-coverage")
fixtures = load("test-sonar-dotnet-coverage")


class NativeCoverageTrialTests(unittest.TestCase):
    def setUp(self):
        fixture = fixtures.CoverageTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.root = fixture.root
        self.tracked = {"src/App/Logic.cs"}
        self.identity = {"sourceSha": "a" * 40, "runId": "10", "attempt": "1"}
        self.archive = self.root / "build.tar"
        self.archive.write_bytes(b"shared build")
        self.artifacts = self.root / "artifacts"
        self.artifacts.mkdir()

        for lane in trial.LANES:
            source = self.root / lane
            collector = source / "12345678-1234-1234-1234-123456789abc"
            collector.mkdir(parents=True)
            report = fixture.write_points(lane, sequence=(1,), branches=(int(lane != "provider"),))
            report.rename(collector / trial.REPORT)
            trial.capture(source, self.artifact(lane), self.archive, self.identity, lane, self.root)
            # The downloaded deterministic reports came from a Linux runner.
            provenance = self.artifact(lane) / trial.PROVENANCE
            record = json.loads(provenance.read_text(encoding="utf-8"))
            record["checkoutRoot"] = "/home/runner/work/Coglatas/Coglatas"
            provenance.write_text(json.dumps(record), encoding="utf-8")

    def artifact(self, lane):
        return self.artifacts / f"native-backend-coverage-{lane}-attempt-1"

    def compare(self):
        return trial.compare(self.artifacts, self.identity, self.root, self.tracked)

    def replace_provenance(self, **fields):
        path = self.artifact("remaining") / trial.PROVENANCE
        record = json.loads(path.read_text(encoding="utf-8"))
        path.write_text(json.dumps({**record, **fields}), encoding="utf-8")

    def test_original_same_build_reports_match_control(self):
        result = self.compare()
        self.assertEqual(result["shards"], 3)
        self.assertEqual(result["BranchPoint"], {"total": 1, "visited": 1})

    def test_reports_native_count_differences_even_when_visited_states_match(self):
        result = self.compare()
        self.assertEqual(result["visitCounts"], {
            "observedCountsEqual": False,
            "differingSequencePoints": 1,
            "differingBranchPoints": 1,
        })

    def test_sums_native_counts_for_identical_point_identities(self):
        report = self.artifact("control") / trial.REPORT
        document = defusedxml.etree.ElementTree.parse(report)
        document.find(".//SequencePoint").set("vc", "3")
        document.find(".//BranchPoint").set("vc", "2")
        document.write(report, encoding="utf-8")
        provenance = self.artifact("control") / trial.PROVENANCE
        record = json.loads(provenance.read_text(encoding="utf-8"))
        record["reportSha256"] = trial.digest(report)
        provenance.write_text(json.dumps(record), encoding="utf-8")

        self.assertEqual(self.compare()["visitCounts"], {
            "observedCountsEqual": True,
            "differingSequencePoints": 0,
            "differingBranchPoints": 0,
        })

    def test_rejects_different_attempt_or_lane(self):
        self.replace_provenance(attempt="2", lane="control")
        with self.assertRaisesRegex(ValueError, "Stale or mismatched provenance"):
            self.compare()

    def test_rejects_changed_report_bytes(self):
        report = self.artifact("provider") / trial.REPORT
        report.write_bytes(report.read_bytes() + b"\n")
        with self.assertRaisesRegex(ValueError, "Native report digest differs"):
            self.compare()

    def test_rejects_different_shared_build(self):
        self.replace_provenance(buildSha256="0" * 64)
        with self.assertRaisesRegex(ValueError, "Shared build or checkout differs"):
            self.compare()

    def test_rejects_missing_shard(self):
        (self.artifact("architecture") / trial.PROVENANCE).unlink()
        with self.assertRaises(FileNotFoundError):
            self.compare()


if __name__ == "__main__":
    unittest.main()
