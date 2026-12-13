"""Run the AQ diagnostic receipt contract through existing performance CI."""

from copy import deepcopy
from datetime import timedelta
from hashlib import sha256
import importlib.util
import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VALIDATOR = ROOT / "scripts" / "performance" / "aq-loopback" / "verify-phase-receipt.py"


LOOPBACK = ROOT / "scripts" / "performance" / "aq-loopback"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


collector = load("aq_route_collector", LOOPBACK / "collect-queue-observation.py")
fixtures = load("aq_route_fixtures", LOOPBACK / "verify-comparison.py")
phase = load("aq_phase_receipt_validator", VALIDATOR)


def encode(value):
    return json.dumps(value, separators=(",", ":")).encode()


class AqRouteReceiptContractTests(unittest.TestCase):
    def test_offline_closed_route_observation_contract(self) -> None:
        completed = subprocess.run(
            [sys.executable, "-B", str(VALIDATOR)],
            cwd=ROOT,
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(0, completed.returncode, completed.stderr)
        self.assertIn("Offline closed provider-phase aggregation contract passed.", completed.stdout)

    def test_closed_phase_json_rejects_duplicate_and_nonfinite_fields(self):
        for raw in (
            '{"at":"first","at":"second"}',
            '{"metrics":{"metric":{},"metric":{}}}',
            '{"metrics":{"metric":{"Count":1,"Count":2}}}',
            '{"metrics":{"metric":{"Sum":NaN}}}',
            '{"metrics":{"metric":{"Max":Infinity}}}',
            '{"metrics":{"metric":{"Max":-Infinity}}}',
        ):
            with self.subTest(raw=raw):
                with self.assertRaises(ValueError):
                    phase.decode_window(raw)

    def test_closed_phase_requires_json_objects_and_typed_bounds(self):
        name = "coglatas.aq.synthetic_submission.direct"
        valid = {
            "at": "2026-01-01T00:00:00+00:00", "elapsedMs": 2000,
            "durationBucketUpperSeconds": list(phase.BUCKETS),
            "metrics": {name: {"Count": 1, "Sum": 1, "Max": 1,
                               "DurationBuckets": [0] * (len(phase.BUCKETS) + 1)}},
        }
        self.assertEqual({name: 1}, phase.validate(phase.decode_window(encode(valid))))
        malformed = deepcopy(valid)
        malformed["durationBucketUpperSeconds"][phase.BUCKETS.index(1)] = True
        for window in (
            [], None, malformed, {**valid, "at": None}, {**valid, "metrics": []},
            {**valid, "metrics": {name: []}},
            {**valid, "metrics": {name: {**valid["metrics"][name], "DurationBuckets": None}}},
        ):
            with self.subTest(window=window):
                with self.assertRaises(ValueError):
                    phase.validate(window)


class AqRouteCaptureCollectionTests(unittest.TestCase):
    def setUp(self):
        original = fixtures.plan()
        self.plan = {
            "schemaVersion": 1, "treatment": "2435", "binary": original["control"],
            "driverSha256": original["driverSha256"], "fixtureArtifactSha256": original["fixtureArtifactSha256"],
            "normalizedConfigSha256": "3" * 64,
        }
        self.rows = fixtures.receipt(original, 0, "control")
        self.raw = fixtures.ndjson(self.rows)
        phases = self.rows[0]["phases"]
        self.offered = collector.utc(phases["offersStartedUtc"])
        self.drained = collector.utc(phases["drainCompletedUtc"])
        self.empty = {"count": 0, "firstUtc": None, "lastUtc": None}
        self.active = {"count": 10000, "firstUtc": (self.offered + timedelta(seconds=1)).isoformat(),
                       "lastUtc": (self.drained - timedelta(seconds=1)).isoformat()}
        self.runtime = {
            "schemaVersion": 1, "measurementSha256": sha256(self.raw).hexdigest(),
            "binary": self.plan["binary"], "normalizedConfigSha256": self.plan["normalizedConfigSha256"],
            "environmentName": "Test", "browserSmokeSeedEnabled": True,
            "queueFlagEnabled": True, "queueRegistered": True, "routeObservationEnabled": True,
        }
        self.route = {
            "schemaVersion": 2,
            "captureStartedUtc": (collector.utc(phases["setupStartedUtc"]) - timedelta(seconds=1)).isoformat(),
            "captureCompletedUtc": (collector.utc(self.rows[-1]["completedUtc"]) + timedelta(seconds=1)).isoformat(),
            "clockOrderValid": True, "invalidMeasurements": 0,
            "runtimeRegistration": {
                "observedAtUtc": (collector.utc(phases["setupStartedUtc"]) - timedelta(milliseconds=500)).isoformat(),
                "queueRegistered": True,
            },
            "direct": deepcopy(self.empty), "queueAcquisition": deepcopy(self.active),
        }

    def collect(self, enabled=True):
        return collector.collect(self.plan, self.raw, encode(self.runtime), encode(self.route), enabled)

    def test_actual_sidecar_counts_bind_to_exact_bytes_for_both_modes(self):
        result = self.collect()
        self.assertEqual(result["directAdmissionEntries"], 0)
        self.assertEqual(result["queueAcquisitions"], 10000)
        self.assertEqual(result["routeEvidenceSha256"], sha256(encode(self.route)).hexdigest())
        self.assertEqual(result["runtimeEvidenceSha256"], sha256(encode(self.runtime)).hexdigest())
        self.runtime.update(queueFlagEnabled=False, queueRegistered=False)
        self.route["runtimeRegistration"]["queueRegistered"] = False
        self.route.update(direct=deepcopy(self.active), queueAcquisition=deepcopy(self.empty))
        result = self.collect(False)
        self.assertEqual(result["directAdmissionEntries"], 10000)
        self.assertEqual(result["queueAcquisitions"], 0)

    def test_capture_must_span_whole_setup_and_reconciliation(self):
        for key, value in (
            ("captureStartedUtc", self.rows[0]["phases"]["setupStartedUtc"]),
            ("captureCompletedUtc", self.rows[-1]["completedUtc"]),
            ("captureCompletedUtc", self.drained.isoformat()),
            ("captureStartedUtc", "2025-12-31T23:59:59-01:00"),
        ):
            with self.subTest(key=key, value=value):
                original = self.route[key]
                self.route[key] = value
                with self.assertRaises(ValueError):
                    self.collect()
                self.route[key] = original

    def test_ambiguous_boundary_or_outside_activity_is_never_clipped(self):
        for key, value in (
            ("firstUtc", self.offered.isoformat()),
            ("firstUtc", (self.offered - timedelta(microseconds=1)).isoformat()),
            ("lastUtc", self.drained.isoformat()),
            ("lastUtc", (self.drained + timedelta(microseconds=1)).isoformat()),
        ):
            with self.subTest(key=key, value=value):
                self.route["queueAcquisition"] = {**self.active, key: value}
                with self.assertRaisesRegex(ValueError, "boundary"):
                    self.collect()

    def test_invalid_capture_and_empty_bucket_shapes_fail_closed(self):
        for key, value in (("clockOrderValid", False), ("invalidMeasurements", 1),
                           ("invalidMeasurements", True), ("schemaVersion", True)):
            with self.subTest(key=key):
                original = self.route[key]
                self.route[key] = value
                with self.assertRaises(ValueError):
                    self.collect()
                self.route[key] = original
        self.route["direct"]["firstUtc"] = self.active["firstUtc"]
        with self.assertRaisesRegex(ValueError, "Empty"):
            self.collect()

    def test_inactive_route_and_wrong_counts_are_rejected(self):
        self.route["direct"] = {**self.active, "count": 1, "lastUtc": self.active["firstUtc"]}
        with self.assertRaises(ValueError):
            self.collect()
        self.route["direct"] = deepcopy(self.empty)
        for count in (0, 9999, 10001, True):
            with self.subTest(count=count):
                self.route["queueAcquisition"] = {**self.active, "count": count}
                with self.assertRaises(ValueError):
                    self.collect()

    def test_runtime_evidence_is_not_synthesized(self):
        for key, value in (("routeObservationEnabled", False), ("measurementSha256", "0" * 64),
                           ("queueRegistered", False), ("environmentName", "Production"),
                           ("normalizedConfigSha256", "0" * 64)):
            with self.subTest(key=key):
                original = self.runtime[key]
                self.runtime[key] = value
                with self.assertRaises(ValueError):
                    self.collect()
                self.runtime[key] = original

    def test_runtime_registration_is_required_and_must_match_the_planned_arm_before_setup(self):
        valid = deepcopy(self.route["runtimeRegistration"])
        for registration in (
            None, {},
            {**valid, "queueRegistered": False},
            {**valid, "queueRegistered": 1},
            {**valid, "observedAtUtc": self.rows[0]["phases"]["setupStartedUtc"]},
            {**valid, "observedAtUtc": self.route["captureStartedUtc"]},
            {**valid, "rawConfiguration": "forbidden"},
        ):
            with self.subTest(registration=registration):
                self.route["runtimeRegistration"] = registration
                with self.assertRaises(ValueError):
                    self.collect()
        self.route["runtimeRegistration"] = valid
        self.route["schemaVersion"] = 1
        with self.assertRaises(ValueError):
            self.collect()

    def test_truncated_or_open_evidence_is_rejected(self):
        for raw in (b"", encode(self.route)[:-1], encode({**self.route, "rawIdentity": "forbidden"})):
            with self.subTest(raw=raw[:20]):
                with self.assertRaises(ValueError):
                    collector.collect(self.plan, self.raw, encode(self.runtime), raw, True)


if __name__ == "__main__":
    unittest.main()
