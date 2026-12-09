#!/usr/bin/env python3
"""Synthetic positive and refusal tests for native evidence completeness."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from verify_native_coverage_evidence import collect, load_json, POLICY, ROOT

SHA, TREE = "a" * 40, "b" * 40
RUN, ATTEMPT = "123", "1"
LCOV = b"SF:src/example.ts\nDA:1,1\nDA:2,0\nend_of_record\n"
COBERTURA = b'<coverage><packages><package><classes><class><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>'
OPENCOVER = b'<CoverageSession><Modules><Module><SequencePoint vc="1"/></Module></Modules></CoverageSession>'


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.policy = load_json(ROOT / POLICY)
        for report in self.policy["requiredReports"]:
            self.write(report["path"], {"lcov": LCOV, "cobertura": COBERTURA, "opencover": OPENCOVER}[report["format"]])
        for spec in self.policy["requiredReceipts"]:
            value = {"sourceSha": SHA, "treeSha": TREE, "runId": RUN, "attempt": ATTEMPT,
                     "productionBinariesUnchanged": True, "originalBytesRewritten": False}
            if spec["id"] == "frontend-lint-runner-receipt":
                value.update({"schemaVersion": 1, "status": "RUNNER_COVERAGE_INVENTORY_COMPLETE",
                              "metric": "ACTUAL_LINT_RUNNER_CONVERTED_NATIVE_V8_LINES",
                              "subject": "tools/frontend-inspections/run.mjs", "baseSha": "d" * 40,
                              "lintExitCode": 1, "absoluteLintGate": "FAIL",
                              "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"})
            for field, path in spec["hashBindings"].items():
                if not (self.root / path).exists():
                    self.write(path, b"synthetic")
                value[field] = hashlib.sha256((self.root / path).read_bytes()).hexdigest()
            self.write(spec["path"], json.dumps(value).encode())

    def write(self, relative, data):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def collect(self):
        return collect(self.root, self.policy, SHA, TREE, RUN, ATTEMPT)

    def mutate_receipt(self, index, key, value):
        path = self.policy["requiredReceipts"][index]["path"]
        receipt = load_json(self.root / path)
        receipt[key] = value
        self.write(path, json.dumps(receipt).encode())

    def test_complete_evidence_is_not_quality_approval(self):
        result = self.collect()
        self.assertEqual(len(result["reports"]), 10)
        self.assertEqual(len(result["receipts"]), 6)
        self.assertEqual(result["status"], "EVIDENCE_COMPLETE")
        self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")

    def test_missing_report_refused(self):
        (self.root / self.policy["requiredReports"][0]["path"]).unlink()
        with self.assertRaisesRegex(ValueError, "Missing or empty"):
            self.collect()

    def test_wrong_source_refused(self):
        self.mutate_receipt(0, "sourceSha", "c" * 40)
        with self.assertRaisesRegex(ValueError, "source mismatch"):
            self.collect()

    def test_wrong_tree_refused(self):
        self.mutate_receipt(1, "treeSha", "c" * 40)
        with self.assertRaisesRegex(ValueError, "tree mismatch"):
            self.collect()

    def test_wrong_attempt_refused(self):
        self.mutate_receipt(0, "attempt", "2")
        with self.assertRaisesRegex(ValueError, "run/attempt"):
            self.collect()

    def test_report_digest_mismatch_refused(self):
        self.write("artifacts/sonar-node/lcov.info", LCOV.replace(b"DA:2,0", b"DA:2,1"))
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            self.collect()

    def test_empty_or_unvisited_report_refused(self):
        self.write("frontend/coverage/frontend/lcov.info", LCOV.replace(b"DA:1,1", b"DA:1,0"))
        with self.assertRaisesRegex(ValueError, "No executed coverage"):
            self.collect()

    def test_symbolic_link_refused(self):
        path = self.root / self.policy["requiredReports"][2]["path"]
        path.unlink()
        path.symlink_to(self.root / self.policy["requiredReports"][5]["path"])
        with self.assertRaisesRegex(ValueError, "Symbolic link"):
            self.collect()

    def test_removed_cohort_refused(self):
        self.policy["requiredReports"].pop()
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            self.collect()

    def test_binary_provenance_failure_refused(self):
        self.mutate_receipt(2, "productionBinariesUnchanged", False)
        with self.assertRaisesRegex(ValueError, "binary identity"):
            self.collect()

    def test_runner_absolute_failure_is_retained_not_quality_pass(self):
        result = self.collect()
        self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")
        self.mutate_receipt(5, "absoluteLintGate", "PASS")
        with self.assertRaisesRegex(ValueError, "lint exit mismatch"):
            self.collect()

    def test_runner_wrong_attempt_refused(self):
        self.mutate_receipt(5, "attempt", "2")
        with self.assertRaisesRegex(ValueError, "run/attempt"):
            self.collect()

    def test_runner_lcov_tampering_refused(self):
        self.write("artifacts/frontend-runner-coverage/lcov.info",
                   LCOV.replace(b"DA:2,0", b"DA:2,1"))
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            self.collect()

    def test_runner_debt_evidence_tampering_refused(self):
        self.write("artifacts/frontend-inspections/rule-debt.json", b"changed")
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            self.collect()

    def test_invalid_lcov_record_refused(self):
        self.write("frontend/coverage/frontend/lcov.info", b"DA:1,1\n")
        with self.assertRaisesRegex(ValueError, "no source"):
            self.collect()


if __name__ == "__main__":
    unittest.main()
