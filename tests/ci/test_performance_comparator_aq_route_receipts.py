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
from tempfile import TemporaryDirectory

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


class AqRetainedEvidenceComparisonTests(unittest.TestCase):
    def setUp(self):
        original = fixtures.plan()
        self.plan = {
            "schemaVersion": 1, "treatment": "2435", "binary": original["control"],
            "driverSha256": original["driverSha256"], "fixtureArtifactSha256": original["fixtureArtifactSha256"],
            "normalizedConfigSha256": "3" * 64,
        }
        self.receipts, self.observations, self.runtimes, self.routes = [], [], [], []
        for i, enabled in enumerate(collector.queue.ORDER):
            rows = fixtures.receipt(original, i, "control", 930 if enabled else 1000)
            raw = fixtures.ndjson(rows)
            phases = rows[0]["phases"]
            setup = collector.utc(phases["setupStartedUtc"])
            offered = collector.utc(phases["offersStartedUtc"])
            drained = collector.utc(phases["drainCompletedUtc"])
            completed = collector.utc(rows[-1]["completedUtc"])
            empty = {"count": 0, "firstUtc": None, "lastUtc": None}
            active = {"count": 10000, "firstUtc": (offered + timedelta(seconds=1)).isoformat(),
                      "lastUtc": (drained - timedelta(seconds=1)).isoformat()}
            runtime = encode({
                "schemaVersion": 1, "measurementSha256": sha256(raw).hexdigest(),
                "binary": self.plan["binary"], "normalizedConfigSha256": self.plan["normalizedConfigSha256"],
                "environmentName": "Test", "browserSmokeSeedEnabled": True,
                "queueFlagEnabled": enabled, "queueRegistered": enabled, "routeObservationEnabled": True,
            })
            route = encode({
                "schemaVersion": 2, "captureStartedUtc": (setup - timedelta(seconds=1)).isoformat(),
                "captureCompletedUtc": (completed + timedelta(seconds=1)).isoformat(),
                "clockOrderValid": True, "invalidMeasurements": 0,
                "runtimeRegistration": {
                    "observedAtUtc": (setup - timedelta(milliseconds=500)).isoformat(),
                    "queueRegistered": enabled,
                },
                "direct": empty if enabled else active,
                "queueAcquisition": active if enabled else empty,
            })
            observation = encode(collector.collect(self.plan, raw, runtime, route, enabled))
            self.receipts.append(raw)
            self.observations.append(observation)
            self.runtimes.append(runtime)
            self.routes.append(route)

    def evaluate(self, size=8):
        return collector.queue.evaluate_retained(
            self.plan, self.receipts[:size], self.observations[:size],
            self.runtimes[:size], self.routes[:size])

    def test_complete_evidence_in_both_comparison_stages(self):
        aa = self.evaluate(4)
        self.assertEqual(aa["retainedEvidenceConsistency"], "PASS")
        self.assertTrue(aa["repeatabilityEstablished"])
        self.assertIsNone(aa["numericalImprovement"])
        result = self.evaluate()
        self.assertTrue(result["numericalImprovement"])
        self.assertEqual(result["retainedEvidenceConsistency"], "PASS")
        self.assertEqual(result["performanceQualification"], "NOT_EVALUATED")
        self.assertEqual(result["releaseDisposition"], "RELEASE_NO_GO")

    def test_raw_byte_changes_and_missing_evidence_are_rejected(self):
        for records in (self.runtimes, self.routes):
            with self.subTest(records=records is self.runtimes):
                original = records[0]
                records[0] += b" "
                with self.assertRaisesRegex(ValueError, "differs"):
                    self.evaluate()
                records[0] = original
        with self.assertRaises(ValueError):
            collector.queue.evaluate_retained(
                self.plan, self.receipts, self.observations, self.runtimes[:-1], self.routes)

    def test_rehashed_invalid_route_still_fails_reconstruction(self):
        route = json.loads(self.routes[0])
        route["direct"]["firstUtc"] = json.loads(self.receipts[0].splitlines()[0])["phases"]["offersStartedUtc"]
        self.routes[0] = encode(route)
        observation = json.loads(self.observations[0])
        observation["routeEvidenceSha256"] = sha256(self.routes[0]).hexdigest()
        self.observations[0] = encode(observation)
        with self.assertRaisesRegex(ValueError, "boundary"):
            self.evaluate()

    def test_swapped_runtime_and_route_evidence_are_rejected(self):
        for records in (self.runtimes, self.routes):
            records[0], records[1] = records[1], records[0]
            with self.assertRaises(ValueError):
                self.evaluate()
            records[0], records[1] = records[1], records[0]

    def test_cli_requires_raw_evidence_and_emits_no_report_on_mismatch(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            plan_path = root / "plan.json"
            plan_raw = encode(self.plan)
            plan_path.write_bytes(plan_raw)
            groups = {}
            for flag, records in (("--receipts", self.receipts), ("--observations", self.observations),
                                  ("--runtime-records", self.runtimes), ("--route-sidecars", self.routes)):
                paths = []
                for index, raw in enumerate(records[:4]):
                    path = root / f"{flag[2:]}-{index}"
                    path.write_bytes(raw)
                    paths.append(str(path))
                groups[flag] = paths

            def run(omitted=None):
                args = [sys.executable, "-B", str(LOOPBACK / "compare-queue-receipts.py"),
                        "--plan", str(plan_path), "--plan-sha256", sha256(plan_raw).hexdigest()]
                for flag, paths in groups.items():
                    if flag != omitted:
                        args.extend([flag, *paths])
                return subprocess.run(args, cwd=ROOT, capture_output=True, text=True, check=False, timeout=30)

            good = run()
            self.assertEqual(good.returncode, 0, good.stderr)
            self.assertEqual(json.loads(good.stdout)["retainedEvidenceConsistency"], "PASS")
            for flag in ("--runtime-records", "--route-sidecars"):
                missing = run(flag)
                self.assertEqual(missing.returncode, 2)
                self.assertEqual(missing.stdout, "")
            Path(groups["--route-sidecars"][0]).write_bytes(self.routes[0] + b" ")
            mismatch = run()
            self.assertEqual(mismatch.returncode, 2)
            self.assertEqual(mismatch.stdout, "")
            self.assertNotIn(str(root), mismatch.stderr)


if __name__ == "__main__":
    unittest.main()
