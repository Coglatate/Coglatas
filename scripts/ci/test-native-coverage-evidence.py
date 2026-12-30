#!/usr/bin/env python3
"""Synthetic positive and refusal tests for native evidence completeness."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import verify_native_coverage_evidence as verifier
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


    def test_count_preserving_report_substitution_refused(self):
        self.policy["requiredReports"][0]["id"] = "unknown-report"
        with self.assertRaisesRegex(ValueError, "Incomplete or unexpected"):
            self.collect()

    def test_count_preserving_receipt_substitution_refused(self):
        self.policy["requiredReceipts"][0]["id"] = "unknown-receipt"
        with self.assertRaisesRegex(ValueError, "Incomplete or unexpected"):
            self.collect()

    def test_duplicate_report_identity_refused(self):
        self.policy["requiredReports"][0]["id"] = self.policy["requiredReports"][1]["id"]
        with self.assertRaisesRegex(ValueError, "Incomplete or unexpected"):
            self.collect()

    def test_distinct_ids_must_not_reuse_evidence_path(self):
        self.policy["requiredReports"][0]["path"] = self.policy["requiredReports"][1]["path"]
        with self.assertRaisesRegex(ValueError, "Duplicate evidence file path"):
            self.collect()

    def test_native_bytes_rewritten_claim_refused(self):
        self.mutate_receipt(3, "originalBytesRewritten", True)
        with self.assertRaisesRegex(ValueError, "Native report bytes were changed"):
            self.collect()

    def test_invalid_report_shapes_refused(self):
        samples = (
            ("lcov", b"SF:a.ts\nSF:b.ts\n", "Malformed LCOV"),
            ("lcov", b"SF:a.ts\nDA:0,1\nend_of_record\n", "Invalid LCOV"),
            ("lcov", b"end_of_record\n", "Unmatched LCOV"),
            ("lcov", b"SF:a.ts\nDA:1,1\n", "Incomplete LCOV"),
            ("opencover", b'<CoverageSession><SequencePoint vc="-1"/></CoverageSession>', "Negative coverage"),
            ("cobertura", b"<wrong/>", "Unexpected coverage format"),
        )
        for kind, raw, message in samples:
            with self.subTest(kind=kind, raw=raw):
                self.write("fixture.report", raw)
                with self.assertRaisesRegex(ValueError, message):
                    verifier.report_points(self.root / "fixture.report", kind)

    def test_invalid_ci_identity_refused(self):
        for identity in (("not-a-sha", TREE, RUN, ATTEMPT), (SHA, TREE, "0", ATTEMPT)):
            with self.subTest(identity=identity), self.assertRaises(ValueError):
                collect(self.root, self.policy, *identity)

    def test_owned_file_and_json_refuse_ambiguous_inputs(self):
        for relative in ("../other", "/other", "a//b", "a\\b", "a:b"):
            with self.subTest(relative=relative), self.assertRaises(ValueError):
                verifier.owned_file(self.root, relative)
        for raw in (b'{"id":1,"id":2}', b"[]"):
            self.write("fixture.json", raw)
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                load_json(self.root / "fixture.json")

    def test_main_binds_committed_policy_and_preserves_output(self):
        self.write(POLICY, json.dumps(self.policy).encode())
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()
        git("init", "-q")
        git("config", "user.name", "Synthetic test")
        git("config", "user.email", "test@example.invalid")
        git("config", "core.autocrlf", "false")
        git("add", POLICY)
        git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic evidence policy")
        sha, tree = git("rev-parse", "HEAD"), git("rev-parse", "HEAD^{tree}")
        for spec in self.policy["requiredReceipts"]:
            relative = spec["path"]
            receipt = load_json(self.root / relative)
            receipt.update(sourceSha=sha, treeSha=tree)
            self.write(relative, json.dumps(receipt).encode())
        output = self.root / "artifacts/native-coverage-evidence/receipt.json"
        args = ["verify_native_coverage_evidence.py", "--output", str(output)]
        env = {"GITHUB_SHA": sha, "GITHUB_RUN_ID": RUN, "GITHUB_RUN_ATTEMPT": ATTEMPT}
        with patch.object(verifier, "ROOT", self.root), patch.object(sys, "argv", args), patch.dict(os.environ, env):
            verifier.main()
            result = load_json(output)
            self.assertEqual(result["sourceSha"], sha)
            self.assertEqual(result["treeSha"], tree)
            self.assertEqual(result["policySha256"], verifier.digest(self.root / POLICY))
            self.assertEqual(result["qualityStatus"], "NOT_EVALUATED")
            original = output.read_bytes()
            with self.assertRaises(FileExistsError):
                verifier.main()
            self.assertEqual(output.read_bytes(), original)
            self.write(POLICY, b"{}")
            with self.assertRaisesRegex(ValueError, "policy differs from Git"):
                verifier.main()
            self.assertEqual(output.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
