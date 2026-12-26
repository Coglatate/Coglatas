"""SEC-12: native SEC-04 artifacts must be bounded before JSON parsing."""

import importlib.util
import json
import os
import sys
from types import SimpleNamespace
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[2] / "scripts/security/process-schemathesis-report.py"
spec = importlib.util.spec_from_file_location("sec04_bounded_evidence", SOURCE)
assert spec and spec.loader
sut = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sut)


class BoundedSchemathesisEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.raw = self.root / "raw.ndjson"
        self.safe = self.root / "sanitized.ndjson"
        self.evidence = self.root / "evidence.ndjson"
        self.seed = 123
        self.initialize = {"Initialize": {"schemathesis_version": sut.EXPECTED_VERSION,
                                           "seed": self.seed}}

    def write_raw(self, *events):
        self.raw.write_bytes(b"".join(
            (json.dumps(event) + "\n").encode("utf-8") for event in events))

    def assert_clean_refusal(self, pattern):
        with self.assertRaisesRegex(SystemExit, pattern) as caught:
            sut.parse_report(self.raw, self.safe, {"synthetic-secret-123"}, self.seed)
        self.assertNotIn("synthetic-secret-123", str(caught.exception))
        self.assertFalse(self.safe.exists())
        self.assertEqual(["raw.ndjson"], [p.name for p in self.root.iterdir()])

    def test_accepted_input_preserves_sanitization_and_pinned_seed(self):
        self.write_raw(self.initialize, {"ScenarioFinished": {
            "safe": "ok", "note": "synthetic-secret-123"}})
        self.assertEqual((1, sut.EXPECTED_VERSION),
                         sut.parse_report(self.raw, self.safe, {"synthetic-secret-123"}, self.seed))
        result = self.safe.read_text(encoding="utf-8")
        self.assertNotIn("synthetic-secret-123", result)
        self.assertIn("[REDACTED]", result)
        self.assertIn('"safe":"ok"', result)

    def test_long_raw_line_fails_before_unbounded_parse(self):
        self.write_raw(self.initialize, {"ScenarioFinished": {"body": "x" * 128}})
        with patch.object(sut, "MAX_NDJSON_LINE_BYTES", 100):
            self.assert_clean_refusal("raw report exceeds bounded input: record 2 is larger than 100 bytes")

    def test_total_raw_limit_cannot_be_bypassed_with_short_lines(self):
        self.write_raw(self.initialize, *({"ScenarioFinished": {"step": index}} for index in range(8)))
        with patch.object(sut, "MAX_RAW_NDJSON_BYTES", 135):
            self.assert_clean_refusal("raw report exceeds bounded input: read [0-9]+ bytes with a 135-byte limit")

    def test_excessive_record_count_fails_closed(self):
        self.write_raw(self.initialize, {"ScenarioFinished": {"safe": True}})
        with patch.object(sut, "MAX_NDJSON_RECORDS", 1):
            self.assert_clean_refusal("raw report exceeds bounded input: more than 1 records")

    def test_sanitized_output_expansion_cannot_create_unbounded_artifact(self):
        self.write_raw(self.initialize, {"ScenarioFinished": {"text": "\u2603" * 60}})
        with patch.object(sut, "MAX_SAFE_NDJSON_BYTES", 140):
            self.assert_clean_refusal("sanitized report exceeds bounded output")

    def test_non_utf8_event_rejected_without_persistent_receipt(self):
        self.raw.write_bytes(b'{"Initialize":' + b"\xff" + b"}\n")
        self.assert_clean_refusal("raw report has invalid UTF-8")

    def test_execution_evidence_counts_real_declared_responses(self):
        self.evidence.write_text(json.dumps({"event": "response", "method": "GET",
            "operation": "GET /api/auth/me", "role": "alpha-owner", "status": 200}) + "\n",
            encoding="utf-8")
        self.assertEqual((1, 0, ["GET /api/auth/me"]),
            sut.parse_evidence(self.evidence, "alpha-owner", {"GET /api/auth/me"}))

    def test_response_observation_preserves_distinct_requests_and_all_failures(self):
        # Exercise the actual producer with multiple registrations as in the CLI.
        hook = SOURCE.with_name("schemathesis_hooks.py")
        fake = SimpleNamespace(hook=lambda fn: fn, check=lambda fn: fn)
        role = "alpha-owner"
        env = {"COGLATAS_SECURITY_SCHEMATHESIS_ROLE": role,
               "COGLATAS_SECURITY_SCHEMATHESIS_EVIDENCE_FILE": str(self.evidence)}
        with patch.dict(os.environ, env), patch.dict(sys.modules, {"schemathesis": fake}), \
                patch.object(sys, "path", sys.path.copy()):
            registrations = []
            for index in range(4):
                source = importlib.util.spec_from_file_location(f"native_hooks_{index}", hook)
                module = importlib.util.module_from_spec(source)
                source.loader.exec_module(module)
                registrations.append(module)
            operation = "GET /api/auth/me"
            case = SimpleNamespace(method="GET", operation=SimpleNamespace(label=operation),
                                   media_type=None, headers=None)
            for _ in range(2):
                response = SimpleNamespace(status_code=200)
                for module in registrations:
                    module.after_call(None, case, response)
            self.assertEqual((2, 0, [operation]), sut.parse_evidence(self.evidence, role, {operation}))
            response.status_code = 500
            with self.assertRaisesRegex(RuntimeError, "Inconsistent"):
                module.after_call(None, case, response)
            with patch.object(module, "_load_auth", return_value={"headers": {}}):
                module.before_call(None, case, {})
            module.after_call(None, case, response)
            self.assertEqual((3, 0, [operation]), sut.parse_evidence(self.evidence, role, {operation}))
            module.after_network_error(None, case, None)
            with self.assertRaisesRegex(SystemExit, "network errors"):
                sut.parse_evidence(self.evidence, role, {operation})

    def test_execution_evidence_oversize_and_unsafe_method_remain_rejected(self):
        self.evidence.write_text(json.dumps({"event": "response", "method": "GET",
            "operation": "GET /api/auth/me", "role": "alpha-owner", "status": 200}) + "\n",
            encoding="utf-8")
        with patch.object(sut, "MAX_EXECUTION_NDJSON_BYTES", 24):
            with self.assertRaisesRegex(SystemExit, "execution evidence exceeds bounded input"):
                sut.parse_evidence(self.evidence, "alpha-owner", {"GET /api/auth/me"})
        self.evidence.write_text(json.dumps({"event": "response", "method": "BAD\\nCOOKIE",
            "operation": "GET /api/auth/me", "role": "alpha-owner", "status": 200}) + "\n",
            encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "HTTP method is invalid"):
            sut.parse_evidence(self.evidence, "alpha-owner", {"GET /api/auth/me"})


if __name__ == "__main__":
    unittest.main()
