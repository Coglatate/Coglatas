import json
from pathlib import Path
import subprocess
import sys
import unittest


SCRIPT = Path(__file__).with_name("reconcile-azure-deployment.py")
SHA = "a" * 40
DIGEST = "b" * 64
IMAGE = "sha256:" + "c" * 64
ACK = {"sha": SHA, "bundleDigest": DIGEST, "observedAt": "2026-12-20T12:01:00Z"}


def capture(**changes):
    return {
        "sha": SHA, "bundleDigest": DIGEST, "imageId": IMAGE, "request": "recorded",
        "observedRevision": SHA, "observedImageId": IMAGE, "readiness": "pass", "restore": "pass",
        "asOf": "2026-12-20T12:04:00Z", "acknowledgementDeadline": "2026-12-20T12:02:00Z",
        "acknowledgements": [ACK],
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
            ({"readiness": "fail"}, "readiness", "fail"),
            ({"observedImageId": None}, "observedRevision", "unknown"),
            ({"observedImageId": "sha256:" + "e" * 64}, "observedRevision", "mismatch"),
            ({"restore": "fail"}, "restore", "fail"),
            ({"request": "unknown"}, "request", "unknown"),
        ]:
            with self.subTest(changes=changes):
                report = self.report(**changes)
                self.assertEqual(report["acknowledgement"], "matched")
                self.assertEqual(report[field], expected)
                self.assertFalse(report["evidenceComplete"])

    def test_no_deployment_request_after_gate_failure(self):
        report = self.report(request="not-sent", acknowledgements=[], observedRevision=None)
        self.assertFalse(report["evidenceComplete"])
        self.assertFalse(report["readOnlyReconciliationRequired"])
        self.assertTrue(self.report(request="not-sent")["readOnlyReconciliationRequired"])


if __name__ == "__main__":
    unittest.main()
