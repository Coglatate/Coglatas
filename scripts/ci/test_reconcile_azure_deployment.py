import json
from pathlib import Path
import subprocess
import sys
import unittest


SCRIPT = Path(__file__).with_name("reconcile-azure-deployment.py")
SHA = "a" * 40
DIGEST = "b" * 64
IMAGE = "sha256:" + "c" * 64
ACK = {"sha": SHA, "bundleDigest": DIGEST, "observedAt": "2026-12-20T12:01:00Z",
       "runId": 101, "attempt": 2}
STAGE = {**ACK, "imageId": IMAGE, "observedAt": "2026-12-20T12:03:00Z"}
OBSERVATIONS = {"revision": STAGE, "readiness": {**STAGE, "status": "pass"},
                "restore": {**STAGE, "status": "pass", "runId": 88, "attempt": 1, "observedAt": "2026-12-20T11:45:00Z"}}


def capture(**changes):
    return {
        "sha": SHA, "bundleDigest": DIGEST, "imageId": IMAGE, "request": "recorded",
        "observedRevision": SHA, "observedImageId": IMAGE, "readiness": "pass", "restore": "pass",
        "asOf": "2026-12-20T12:04:00Z", "acknowledgementDeadline": "2026-12-20T12:02:00Z",
        "runId": 101, "attempt": 2, "requestedAt": "2026-12-20T12:00:00Z",
        "acknowledgements": [ACK],
        "observations": OBSERVATIONS,
        **changes,
    }


class DeploymentEvidenceTests(unittest.TestCase):
    def report(self, **changes):
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPT)], input=json.dumps(capture(**changes)),
            encoding="utf-8", capture_output=True, check=True,
        )
        return json.loads(result.stdout)

    def test_complete_synthetic_evidence(self):
        self.assertTrue(self.report()["evidenceComplete"])

    def test_legacy_status_strings_do_not_qualify_unattributed_observations(self):
        report = self.report(observations={})
        self.assertEqual(report["acknowledgement"], "matched")
        self.assertEqual(report["observationAttribution"], dict.fromkeys(OBSERVATIONS, "unattributed"))
        self.assertFalse(report["evidenceComplete"])
        self.assertTrue(report["readOnlyReconciliationRequired"])

    def test_verification_observations_are_bound_to_the_observed_attempt_or_restored_candidate(self):
        for stage, changes, expected in [
            ("revision", {"observedAt": "2026-12-20T11:59:59Z"}, "stale"),
            ("readiness", {"attempt": 1}, "attempt-mismatch"),
            ("readiness", {"observedAt": "2026-12-20T12:04:01Z"}, "after-capture"),
            ("restore", {"sha": "d" * 40}, "identity-mismatch"),
            ("restore", {"imageId": "sha256:" + "e" * 64}, "identity-mismatch"),
            ("restore", {"status": "fail"}, "result-mismatch"),
        ]:
            with self.subTest(stage=stage, expected=expected):
                observations = {**OBSERVATIONS, stage: {**OBSERVATIONS[stage], **changes}}
                report = self.report(observations=observations)
                self.assertEqual(report["observationAttribution"][stage], expected)
                self.assertFalse(report["evidenceComplete"])
                self.assertEqual(report["readOnlyReconciliationRequired"], stage != "restore")

    def test_identical_candidate_receipt_cannot_substitute_for_this_attempt(self):
        for changes, expected in [
            ({"acknowledgements": [{**ACK, "attempt": 1}]}, "attempt-mismatch"),
            ({"acknowledgements": [{**ACK, "runId": 100}]}, "attempt-mismatch"),
            ({"acknowledgements": [{**ACK, "observedAt": "2026-12-20T11:59:59Z"}]}, "stale"),
            ({"runId": None, "attempt": None, "requestedAt": None}, "unattributed"),
            ({"requestedAt": None}, "unattributed"),
        ]:
            with self.subTest(changes=changes):
                report = self.report(**changes)
                self.assertEqual(report["acknowledgement"], expected)
                self.assertFalse(report["evidenceComplete"])
                self.assertTrue(report["readOnlyReconciliationRequired"])

    def test_fake_delivery_observations(self):
        for acknowledgements, expected in [
            ([], "missing"),
            ([{**ACK, "observedAt": "2026-12-20T12:03:00Z"}], "late"),
            ([{**ACK, "observedAt": "2026-12-20T12:05:00Z"}], "missing"),
            ([ACK, ACK], "duplicate"),
            ([{**ACK, "sha": "d" * 40}], "identity-mismatch"),
            ([{**ACK, "bundleDigest": "d" * 64}], "identity-mismatch"),
        ]:
            with self.subTest(expected=expected, acknowledgements=acknowledgements):
                report = self.report(acknowledgements=acknowledgements)
                self.assertEqual(report["acknowledgement"], expected)
                self.assertFalse(report["evidenceComplete"])
                self.assertTrue(report["readOnlyReconciliationRequired"])

    def test_acknowledgement_cannot_supply_readiness_revision_or_restore(self):
        for changes, field, expected in [
            ({"readiness": "fail", "observations": {**OBSERVATIONS, "readiness": {**STAGE, "status": "fail"}}},
             "readiness", "fail"),
            ({"observedImageId": None}, "observedRevision", "unknown"),
            ({"observedImageId": "sha256:" + "e" * 64}, "observedRevision", "mismatch"),
            ({"restore": "fail", "observations": {**OBSERVATIONS, "restore": {**OBSERVATIONS["restore"], "status": "fail"}}},
             "restore", "fail"),
            ({"request": "unknown", "requestedAt": None}, "request", "unknown"),
        ]:
            with self.subTest(changes=changes):
                report = self.report(**changes)
                self.assertEqual(report["acknowledgement"], "unattributed" if field == "request" else "matched")
                self.assertEqual(report[field], expected)
                self.assertFalse(report["evidenceComplete"])

    def test_no_deployment_request_after_gate_failure(self):
        report = self.report(request="not-sent", requestedAt=None, acknowledgements=[], observedRevision=None)
        self.assertFalse(report["evidenceComplete"])
        self.assertFalse(report["readOnlyReconciliationRequired"])
        self.assertTrue(self.report(request="not-sent", requestedAt=None)["readOnlyReconciliationRequired"])


if __name__ == "__main__":
    unittest.main()
