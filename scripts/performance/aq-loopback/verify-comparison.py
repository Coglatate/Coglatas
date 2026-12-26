#!/usr/bin/env python3
"""Network-free controls for the original-rate receipt comparison evaluator."""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

MODULE_PATH = Path(__file__).with_name("compare-receipts.py")
SPEC = importlib.util.spec_from_file_location("aq_receipt_comparison", MODULE_PATH)
aq = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(aq)

QUEUE_PATH = Path(__file__).with_name("compare-queue-receipts.py")
QUEUE_SPEC = importlib.util.spec_from_file_location("aq_queue_comparison", QUEUE_PATH)
queue = importlib.util.module_from_spec(QUEUE_SPEC)
QUEUE_SPEC.loader.exec_module(queue)


def encode(value):
    return json.dumps(value, separators=(",", ":")).encode()


def plan(treatment="2394"):
    return {
        "schemaVersion": 1, "treatment": treatment,
        "control": {"productSha": "a" * 40, "productTree": "b" * 40, "applicationArtifactSha256": "c" * 64},
        "candidate": {"productSha": "d" * 40, "productTree": "e" * 40, "applicationArtifactSha256": "f" * 64},
        "driverSha256": "1" * 64, "fixtureArtifactSha256": "2" * 64,
    }


def receipt(pinned, index, arm, submission=1000, summary=800, submissions=10_000, summaries=2_000):
    """Synthetic counts only; no API, database or timing operation is performed."""
    start = datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(minutes=11 * index)
    identity = pinned["control" if arm == "control" else "candidate"]
    times = [(start + timedelta(seconds=seconds)).isoformat() for seconds in (0, 30, 530, 531, 540)]
    outcomes = {}
    for name, successes, p95 in (("submission", submissions, submission), ("summary", summaries, summary)):
        planned, code, _ = aq.STREAMS[name]
        counts = {code: successes}
        if successes < planned:
            counts["client_not_started"] = planned - successes
        outcomes[name] = {"outcomes": counts, "p95Ms": p95, "p99Ms": p95 + 100}
    q, r = divmod(submissions, 100)
    targets = [{"position": i, "acknowledged": q + int(i <= r), "summary": q + int(i <= r),
                "counter": q + int(i <= r)} for i in range(1, 101)]
    return [
        {"event": "measurement", "arm": arm, **aq.WORKLOAD,
         "productSha": identity["productSha"], "productTree": identity["productTree"], "durationSeconds": 501,
         "provenance": {"driverSha256": pinned["driverSha256"],
                        "declaredApplicationArtifactSha256": identity["applicationArtifactSha256"],
                        "declaredFixtureArtifactSha256": pinned["fixtureArtifactSha256"]},
         "phases": dict(zip(aq.PHASES, times[:4], strict=True)), "postgresReconciliationEnabled": True,
         "outcomes": outcomes, "duplicateReceipts": 0, "provisionalP95LimitsMs": {"submission": 2000, "summary": 3000},
         "withinP95Limits": submission <= 2000 and summary <= 3000},
        {"event": "api_reconciliation", "campaignCounter": submissions, "targets": targets, "sameCounts": True},
        {"event": "postgres_reconciliation", "campaignCounter": submissions, "targetCount": 100,
         "sameCounts": True, "sameReceipts": True},
        {"event": "reconciliation_completed", "completedUtc": times[4]},
    ]


def ndjson(rows):
    return b"\n".join(encode(row) for row in rows) + b"\n"


def cohort(pinned):
    t = pinned["treatment"]
    return [receipt(pinned, i, arm, s, m) for i, (arm, s, m) in enumerate([
        ("control", 1000, 800), ("control", 1040, 820), ("control", 1020, 800), ("control", 1050, 810),
        ("control", 1000, 800), (t, 930, 810), (t, 920, 810), ("control", 990, 800),
    ])]


def evaluate(pinned, rows):
    return aq.evaluate(pinned, [ndjson(row) for row in rows])


class ComparisonTests(unittest.TestCase):
    def setUp(self):
        self.plan = plan()
        self.rows = cohort(self.plan)

    def test_both_orders_pass_with_strict_margin(self):
        result = evaluate(self.plan, self.rows)
        self.assertTrue(result["repeatabilityEstablished"])
        self.assertEqual(result["repeatabilityMarginsMs"], {"submission": 40, "summary": 20})
        self.assertTrue(result["numericalImprovement"])
        self.assertTrue(result["allRecordedWorkloadCriteriaMet"])
        self.assertEqual(result["performanceQualification"], "NOT_EVALUATED")
        self.assertEqual(result["releaseDisposition"], "RELEASE_NO_GO")
        self.assertEqual(len(result["arms"]), 8)
        self.assertEqual(result["arms"][0]["streams"]["submission"]["p99Ms"], 1100)

    def test_four_control_prequalification_does_not_require_treatment_execution(self):
        result = evaluate(self.plan, self.rows[:4])
        self.assertEqual(result["stage"], "repeatability")
        self.assertTrue(result["repeatabilityEstablished"])
        self.assertEqual(result["repeatabilityMarginsMs"], {"submission": 40, "summary": 20})
        self.assertEqual(result["comparisons"], [])
        self.assertIsNone(result["numericalImprovement"])
        self.assertIsNone(result["treatmentWorkloadCriteriaMet"])
        self.assertEqual(result["performanceQualification"], "NOT_EVALUATED")

    def test_four_control_failure_cannot_produce_a_repeatability_margin(self):
        self.rows[1] = receipt(self.plan, 1, "control", 1300, 800)
        result = evaluate(self.plan, self.rows[:4])
        self.assertFalse(result["repeatabilityEstablished"])
        self.assertIsNone(result["repeatabilityMarginsMs"])
        self.assertIsNone(result["numericalImprovement"])

    def test_margin_equality_is_not_improvement(self):
        self.rows[6] = receipt(self.plan, 6, "2394", 950, 810)
        result = evaluate(self.plan, self.rows)
        self.assertTrue(result["comparisons"][0]["improved"])
        self.assertFalse(result["comparisons"][1]["improved"])
        self.assertFalse(result["numericalImprovement"])
        self.assertTrue(result["treatmentWorkloadCriteriaMet"])

    def test_secondary_stream_within_margin_inclusive(self):
        self.rows[5] = receipt(self.plan, 5, "2394", 930, 820)
        self.assertTrue(evaluate(self.plan, self.rows)["numericalImprovement"])
        self.rows[5] = receipt(self.plan, 5, "2394", 930, 820.001)
        self.assertFalse(evaluate(self.plan, self.rows)["numericalImprovement"])

    def test_completion_loss_blocks_even_faster_treatment(self):
        self.rows[5] = receipt(self.plan, 5, "2394", 930, 810, summaries=1999)
        result = evaluate(self.plan, self.rows)
        self.assertFalse(result["comparisons"][0]["noCompletionLoss"])
        self.assertFalse(result["numericalImprovement"])
        self.assertFalse(result["treatmentWorkloadCriteriaMet"])

    def test_2430_uses_summary_as_primary(self):
        pinned = plan("2430")
        rows = cohort(pinned)
        rows[5] = receipt(pinned, 5, "2430", 1010, 750)
        rows[6] = receipt(pinned, 6, "2430", 1000, 740)
        result = evaluate(pinned, rows)
        self.assertEqual(result["primaryStream"], "summary")
        self.assertTrue(result["numericalImprovement"])

    def test_2525_uses_submission_as_primary(self):
        pinned = plan("2525")
        self.assertTrue(evaluate(pinned, cohort(pinned))["numericalImprovement"])

    def test_repeatability_percentage_point_boundary_uses_planned_offers(self):
        self.rows[0] = receipt(self.plan, 0, "control", 1000, 800, submissions=9700)
        self.rows[1] = receipt(self.plan, 1, "control", 1040, 820, submissions=9500)
        result = evaluate(self.plan, self.rows)
        self.assertTrue(result["repeatabilityEstablished"])
        self.assertEqual(result["repeatability"][0]["streams"]["submission"]["completionDifferencePercentagePoints"], 2)
        self.assertFalse(result["allRecordedWorkloadCriteriaMet"])
        self.rows[1] = receipt(self.plan, 1, "control", 1040, 820, submissions=9499)
        result = evaluate(self.plan, self.rows)
        self.assertFalse(result["repeatabilityEstablished"])
        self.assertIsNone(result["numericalImprovement"])
        self.assertIsNone(result["repeatabilityMarginsMs"])
        self.assertEqual(result["comparisons"], [])

    def test_repeatability_latency_boundary_inclusive(self):
        self.rows[0] = receipt(self.plan, 0, "control", 950, 800)
        self.rows[1] = receipt(self.plan, 1, "control", 1050, 820)
        self.assertTrue(evaluate(self.plan, self.rows)["repeatabilityEstablished"])
        self.rows[1] = receipt(self.plan, 1, "control", 1050.001, 820)
        self.assertFalse(evaluate(self.plan, self.rows)["repeatabilityEstablished"])

    def test_same_workload_result_required_even_within_tolerance(self):
        self.rows[0] = receipt(self.plan, 0, "control", 2000, 3000)
        self.rows[1] = receipt(self.plan, 1, "control", 2000.001, 3000)
        result = evaluate(self.plan, self.rows)
        self.assertFalse(result["repeatability"][0]["sameWorkloadResult"])
        self.assertFalse(result["repeatabilityEstablished"])

    def test_repeatable_workload_failure_can_only_provide_comparative_diagnosis(self):
        for i, arm in enumerate(["control"] * 5 + ["2394", "2394", "control"]):
            self.rows[i] = receipt(self.plan, i, arm, 3000 if arm == "control" else 2500, 800)
        result = evaluate(self.plan, self.rows)
        self.assertTrue(result["repeatabilityEstablished"])
        self.assertTrue(result["numericalImprovement"])
        self.assertFalse(result["treatmentWorkloadCriteriaMet"])
        self.assertEqual(result["performanceQualification"], "NOT_EVALUATED")

    def test_original_latency_thresholds_are_inclusive(self):
        row = receipt(self.plan, 0, "control", 2000, 3000)
        self.assertTrue(aq.read_arm(ndjson(row), self.plan, "control")["workloadCriteriaMet"])

    def test_failure_attempts_are_kept_as_outcomes(self):
        row = receipt(self.plan, 0, "control", submissions=9998)
        row[0]["outcomes"]["submission"]["outcomes"] = {"201": 9998, "500": 1, "timeout": 1}
        result = aq.read_arm(ndjson(row), self.plan, "control")
        self.assertEqual(result["streams"]["submission"]["outcomes"]["500"], 1)
        self.assertFalse(result["workloadCriteriaMet"])

    def test_missing_and_duplicate_receipts_are_rejected(self):
        with self.assertRaises(ValueError):
            evaluate(self.plan, self.rows[:-1])
        self.rows[1] = deepcopy(self.rows[0])
        with self.assertRaisesRegex(ValueError, "reused"):
            evaluate(self.plan, self.rows)

    def test_wrong_arm_order_is_rejected(self):
        self.rows[5], self.rows[7] = self.rows[7], self.rows[5]
        with self.assertRaisesRegex(ValueError, "arm order"):
            evaluate(self.plan, self.rows)

    def test_overlapping_phases_are_rejected(self):
        self.rows[1][0]["phases"]["setupStartedUtc"] = self.rows[0][0]["phases"]["setupStartedUtc"]
        with self.assertRaisesRegex(ValueError, "overlap"):
            evaluate(self.plan, self.rows)

    def test_invalid_timezone_and_phase_order_rejected(self):
        for value in ("2026-01-01T00:00:00", "2026-01-01T10:00:00+00:00"):
            with self.subTest(value=value):
                row = deepcopy(self.rows[0])
                row[0]["phases"]["offersStartedUtc"] = value
                with self.assertRaises(ValueError):
                    aq.read_arm(ndjson(row), self.plan, "control")

    def test_changed_workload_and_limits_rejected(self):
        for key, value in (("submissionOffers", 9999), ("maximumPending", 129), ("requestDeadlineSeconds", 31),
                           ("provisionalP95LimitsMs", {"submission": 2001, "summary": 3000})):
            with self.subTest(key=key):
                row = deepcopy(self.rows[0])
                row[0][key] = value
                with self.assertRaises(ValueError):
                    aq.read_arm(ndjson(row), self.plan, "control")

    def test_invalid_outcomes_rejected(self):
        for outcomes in ({"201": 9999}, {"201": 10001}, {"201": 9999, "missed": 1},
                         {"201": 9999, "timeout": True}, {"201": 10001, "500": -1}, {"client_not_started": 10000}):
            with self.subTest(outcomes=outcomes):
                row = deepcopy(self.rows[0])
                row[0]["outcomes"]["submission"]["outcomes"] = outcomes
                with self.assertRaises(ValueError):
                    aq.read_arm(ndjson(row), self.plan, "control")

    def test_missing_or_inconsistent_percentiles_rejected(self):
        for p95, p99 in ((None, 1200), (1000, None), (1000, 999), (-1, 1200), (True, 1200),
                         (1000.0001, 1200), (float("nan"), 1200), (1000, float("inf"))):
            with self.subTest(p95=p95, p99=p99):
                row = deepcopy(self.rows[0])
                row[0]["outcomes"]["submission"].update(p95Ms=p95, p99Ms=p99)
                with self.assertRaises(ValueError):
                    aq.read_arm(ndjson(row), self.plan, "control")

    def test_latency_flag_cannot_override_values(self):
        self.rows[0][0]["withinP95Limits"] = False
        with self.assertRaisesRegex(ValueError, "latency result"):
            evaluate(self.plan, self.rows)

    def test_missing_reconciliation_cannot_pass(self):
        for rows in (self.rows[0][:2], [self.rows[0][0], self.rows[0][1], self.rows[0][3]],
                     [self.rows[0][0], self.rows[0][2], self.rows[0][1], self.rows[0][3]]):
            with self.subTest(events=[row["event"] for row in rows]):
                with self.assertRaises(ValueError):
                    aq.read_arm(ndjson(rows), self.plan, "control")

    def test_api_totals_are_independently_recalculated(self):
        for change in (lambda row: row[1].update(campaignCounter=9999),
                       lambda row: row[1]["targets"][0].update(summary=99),
                       lambda row: row[1]["targets"][0].update(position=2),
                       lambda row: row[1]["targets"][0].update(acknowledged=99, summary=99, counter=99),
                       lambda row: row[1]["targets"].pop()):
            row = deepcopy(self.rows[0])
            change(row)
            with self.assertRaises(ValueError):
                aq.read_arm(ndjson(row), self.plan, "control")

    def test_postgres_evidence_and_duplicate_receipts_fail_closed(self):
        for change in (lambda row: row[0].update(postgresReconciliationEnabled=False),
                       lambda row: row[0].update(duplicateReceipts=1),
                       lambda row: row[2].update(sameReceipts=False),
                       lambda row: row[2].update(sameCounts=False),
                       lambda row: row[2].update(campaignCounter=9999),
                       lambda row: row[2].update(targetCount=99)):
            row = deepcopy(self.rows[0])
            change(row)
            with self.assertRaises(ValueError):
                aq.read_arm(ndjson(row), self.plan, "control")

    def test_revision_and_declared_artifact_mismatches_rejected(self):
        for key in ("productSha", "productTree"):
            row = deepcopy(self.rows[0])
            row[0][key] = "0" * 40
            with self.assertRaises(ValueError):
                aq.read_arm(ndjson(row), self.plan, "control")
        for key in self.rows[0][0]["provenance"]:
            row = deepcopy(self.rows[0])
            row[0]["provenance"][key] = None
            with self.assertRaises(ValueError):
                aq.read_arm(ndjson(row), self.plan, "control")

    def test_duplicate_json_keys_rejected(self):
        raw = ndjson(self.rows[0]).replace(b'"arm":"control"', b'"arm":"control","arm":"control"')
        with self.assertRaisesRegex(ValueError, "Duplicate JSON"):
            aq.read_arm(raw, self.plan, "control")

    def test_plan_digest_and_distinct_revisions_required(self):
        raw = encode(self.plan)
        self.assertEqual(aq.load_plan(raw, sha256(raw).hexdigest()), self.plan)
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            aq.load_plan(raw, "0" * 64)
        self.plan["candidate"] = self.plan["control"].copy()
        raw = encode(self.plan)
        with self.assertRaisesRegex(ValueError, "distinct"):
            aq.load_plan(raw, sha256(raw).hexdigest())

    def test_2435_requires_separate_flag_and_route_evidence(self):
        raw = encode(plan("2435"))
        with self.assertRaisesRegex(ValueError, "2435"):
            aq.load_plan(raw, sha256(raw).hexdigest())

    def test_cli_success_is_arithmetic_only_and_invalid_digest_fails(self):
        with TemporaryDirectory() as root:
            root = Path(root)
            raw = encode(self.plan)
            plan_path = root / "plan.json"
            plan_path.write_bytes(raw)
            paths = []
            for index, row in enumerate(self.rows):
                path = root / f"receipt-{index}.ndjson"
                path.write_bytes(ndjson(row))
                paths.append(str(path))
            def run(digest, selected_paths=paths):
                return subprocess.run([sys.executable, str(MODULE_PATH), "--plan", str(plan_path),
                                       "--plan-sha256", digest, *selected_paths], capture_output=True, text=True, check=False)
            aa_only = run(sha256(raw).hexdigest(), paths[:4])
            self.assertEqual(aa_only.returncode, 0, aa_only.stderr)
            self.assertIsNone(json.loads(aa_only.stdout)["numericalImprovement"])
            incomplete = run(sha256(raw).hexdigest(), paths[:5])
            self.assertEqual(incomplete.returncode, 2)
            good = run(sha256(raw).hexdigest())
            self.assertEqual(good.returncode, 0, good.stderr)
            result = json.loads(good.stdout)
            self.assertEqual(result["performanceQualification"], "NOT_EVALUATED")
            self.assertEqual(result["planSha256"], sha256(raw).hexdigest())
            invalid = run("0" * 64)
            self.assertEqual(invalid.returncode, 2)
            self.assertEqual(invalid.stdout, "")
            self.assertNotIn(str(root), invalid.stderr)



class QueueComparisonTests(unittest.TestCase):
    def setUp(self):
        original = plan()
        self.plan = {
            "schemaVersion": 1, "treatment": "2435", "binary": original["control"],
            "driverSha256": original["driverSha256"],
            "fixtureArtifactSha256": original["fixtureArtifactSha256"],
            "normalizedConfigSha256": "3" * 64,
        }
        self.rows = [receipt(original, i, "control", 930 if enabled else 1000, 800)
                     for i, enabled in enumerate(queue.ORDER)]
        self.raw = [ndjson(row) for row in self.rows]
        self.observations = [self.observation(i, enabled) for i, enabled in enumerate(queue.ORDER)]

    def observation(self, index, enabled):
        return {
            "schemaVersion": 1, "measurementSha256": sha256(self.raw[index]).hexdigest(),
            "binary": self.plan["binary"].copy(),
            "normalizedConfigSha256": self.plan["normalizedConfigSha256"],
            "environmentName": "Test", "browserSmokeSeedEnabled": True,
            "queueFlagEnabled": enabled, "queueRegistered": enabled,
            "directAdmissionEntries": 0 if enabled else 10000,
            "queueAcquisitions": 10000 if enabled else 0,
            "runtimeEvidenceSha256": sha256(f"runtime-{index}".encode()).hexdigest(),
            "routeEvidenceSha256": sha256(f"route-{index}".encode()).hexdigest(),
        }

    def evaluate(self, size=8):
        return queue.evaluate(self.plan, self.raw[:size],
                              [encode(row) for row in self.observations[:size]])

    def test_same_binary_both_orders_and_control_only(self):
        result = self.evaluate()
        self.assertTrue(result["repeatabilityEstablished"])
        self.assertTrue(result["numericalImprovement"])
        self.assertTrue(result["allRecordedWorkloadCriteriaMet"])
        self.assertEqual(result["arms"][5]["arm"], "queue_enabled")
        self.assertEqual(result["arms"][7]["arm"], "queue_disabled")
        self.assertEqual(result["performanceQualification"], "NOT_EVALUATED")
        self.assertEqual(result["releaseDisposition"], "RELEASE_NO_GO")
        self.assertIsNone(self.evaluate(4)["numericalImprovement"])

    def test_reviewed_plan_digest_and_closed_schema(self):
        raw = encode(self.plan)
        self.assertEqual(queue.load_plan(raw, sha256(raw).hexdigest()), self.plan)
        with self.assertRaises(ValueError):
            queue.load_plan(raw, "0" * 64)
        for change in ({"treatment": "2394"}, {"schemaVersion": True}, {"extra": False}):
            changed = encode({**self.plan, **change})
            with self.assertRaises(ValueError):
                queue.load_plan(changed, sha256(changed).hexdigest())

    def test_observation_requires_exact_binary_and_normalized_configuration(self):
        for key, value in (("binary", {**self.plan["binary"], "applicationArtifactSha256": "9" * 64}),
                           ("normalizedConfigSha256", "9" * 64), ("measurementSha256", "9" * 64)):
            with self.subTest(key=key):
                row = {**self.observations[5], key: value}
                with self.assertRaises(ValueError):
                    queue.read_arm(self.raw[5], encode(row), self.plan, True)

    def test_effective_fixture_flag_and_registration_fail_closed(self):
        for key, value in (("environmentName", "Production"), ("browserSmokeSeedEnabled", False),
                           ("queueFlagEnabled", False), ("queueRegistered", False),
                           ("queueFlagEnabled", 1), ("schemaVersion", True)):
            with self.subTest(key=key):
                row = {**self.observations[5], key: value}
                with self.assertRaises(ValueError):
                    queue.read_arm(self.raw[5], encode(row), self.plan, True)
        row = {**self.observations[0], "queueRegistered": True}
        with self.assertRaises(ValueError):
            queue.read_arm(self.raw[0], encode(row), self.plan, False)

    def test_route_observation_counts_are_not_inferred_from_successes(self):
        for index, enabled, key, value in (
            (5, True, "queueAcquisitions", 9999), (5, True, "directAdmissionEntries", 1),
            (5, True, "queueAcquisitions", 10001), (5, True, "queueAcquisitions", True),
            (0, False, "queueAcquisitions", 1), (0, False, "directAdmissionEntries", 0),
            (0, False, "directAdmissionEntries", -1)):
            with self.subTest(index=index, key=key, value=value):
                row = {**self.observations[index], key: value}
                with self.assertRaises(ValueError):
                    queue.read_arm(self.raw[index], encode(row), self.plan, enabled)

    def test_missing_or_reused_independent_evidence_rejected(self):
        for key in ("runtimeEvidenceSha256", "routeEvidenceSha256"):
            row = {**self.observations[5], key: None}
            with self.assertRaises(ValueError):
                queue.read_arm(self.raw[5], encode(row), self.plan, True)
        self.observations[1]["routeEvidenceSha256"] = self.observations[0]["routeEvidenceSha256"]
        with self.assertRaisesRegex(ValueError, "reused"):
            self.evaluate()
        with self.assertRaises(ValueError):
            queue.evaluate(self.plan, self.raw[:4], [encode(self.observations[0])])

    def test_original_workload_and_reconciliation_cannot_be_weakened(self):
        self.rows[0][0]["submissionOffers"] = 9999
        self.raw[0] = ndjson(self.rows[0])
        self.observations[0] = self.observation(0, False)
        with self.assertRaisesRegex(ValueError, "workload"):
            self.evaluate(4)
        self.rows[0][0]["submissionOffers"] = 10000
        self.rows[0][2]["sameReceipts"] = False
        self.raw[0] = ndjson(self.rows[0])
        self.observations[0] = self.observation(0, False)
        with self.assertRaisesRegex(ValueError, "PostgreSQL"):
            self.evaluate(4)

    def test_reverse_order_and_receipt_binding_are_required(self):
        self.observations[5], self.observations[7] = self.observations[7], self.observations[5]
        with self.assertRaisesRegex(ValueError, "bound"):
            self.evaluate()

    def test_queue_arithmetic_does_not_override_workload_failure(self):
        original = plan()
        self.rows[5] = receipt(original, 5, "control", 930, 800, submissions=9999)
        self.raw[5] = ndjson(self.rows[5])
        self.observations[5] = self.observation(5, True)
        self.observations[5]["queueAcquisitions"] = 9999
        result = self.evaluate()
        self.assertFalse(result["numericalImprovement"])
        self.assertFalse(result["treatmentWorkloadCriteriaMet"])
        self.assertEqual(result["performanceQualification"], "NOT_EVALUATED")


if __name__ == "__main__":
    unittest.main(verbosity=2)
