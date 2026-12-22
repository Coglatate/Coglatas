#!/usr/bin/env python3
"""Exercise supported response layouts and fail-closed receipt controls."""

import json
from pathlib import Path
import subprocess
import sys
import unittest

SCRIPT = Path(__file__).with_name("verify-run-command.py")
SHA = "a" * 40
DIGEST = "b" * 64
MARKER = f"AQ_DEPLOY_OK {SHA} {DIGEST}"
OTHER = f"AQ_DEPLOY_OK {'c' * 40} {DIGEST}"


def entry(code, message, level="Info"):
    return {"code": code, "message": message, "level": level}


def combined(stdout=MARKER, stderr="", newline="\n", code="ProvisioningState/succeeded"):
    return {"value": [entry(code, newline.join(
        ["Enable succeeded: ", "[stdout]", stdout, "", "[stderr]", stderr]
    ))]}


def split(stdout=MARKER, stderr=""):
    return {"value": [
        entry("ComponentStatus/StdOut/succeeded", stdout),
        entry("ComponentStatus/StdErr/succeeded", stderr),
    ]}


class ReceiptTests(unittest.TestCase):
    def run_verifier(self, response, sha=SHA, digest=DIGEST, raw=False):
        return subprocess.run(
            [sys.executable, str(SCRIPT), sha, digest],
            input=response if raw else json.dumps(response),
            text=True, capture_output=True, check=False,
        )

    def test_linux_combined_stdout_receipt(self):
        self.assertEqual(self.run_verifier(combined()).returncode, 0)

    def test_crlf(self):
        self.assertEqual(self.run_verifier(combined(newline="\r\n")).returncode, 0)

    def test_split_stdout_receipt(self):
        self.assertEqual(self.run_verifier(split(MARKER + "\r\n")).returncode, 0)

    def test_stdout_only(self):
        self.assertEqual(self.run_verifier({"value": [split()["value"][0]]}).returncode, 0)

    def test_case_insensitive_code(self):
        self.assertEqual(self.run_verifier(combined(code="PROVISIONINGSTATE/SUCCEEDED")).returncode, 0)

    def test_negative_responses(self):
        invalid = [
            combined(""),
            combined(OTHER),
            combined(MARKER + " suffix"),
            combined(MARKER + "\n" + MARKER),
            combined(MARKER + "\n" + OTHER),
            combined("", MARKER),
            combined(MARKER, "remote failure"),
            combined(code="ProvisioningState/failed"),
            split("", MARKER),
            split(MARKER, MARKER),
            {"value": [entry("ComponentStatus/StdOut/failed", MARKER)]},
            {"value": [entry("ProvisioningState/succeeded", MARKER)]},
            {"value": [entry("ProvisioningState/succeeded",
                             "Enable succeeded:\n[stderr]\n[stdout]\n" + MARKER)]},
            {"value": combined()["value"] + split()["value"]},
            {"value": split()["value"] + [entry("ComponentStatus/StdErr/failed", "")]},
            {"value": split()["value"] + [split()["value"][0]]},
            {"value": [entry("ComponentStatus/StdOut/succeeded", MARKER, "Error")]},
            {"value": [entry("ComponentStatus/StdOut/succeeded", None)]},
            {"value": []},
            {"value": "invalid"},
            [],
        ]
        for i, response in enumerate(invalid):
            with self.subTest(i=i):
                self.assertNotEqual(self.run_verifier(response).returncode, 0)

    def test_malformed_json(self):
        self.assertNotEqual(self.run_verifier("{", raw=True).returncode, 0)

    def test_invalid_expected_identity(self):
        self.assertNotEqual(self.run_verifier(combined(), sha="a").returncode, 0)
        self.assertNotEqual(self.run_verifier(combined(), digest="b").returncode, 0)

    def test_acknowledgement_must_match_the_requested_image_digest(self):
        acknowledgement = combined()
        self.assertEqual(self.run_verifier(acknowledgement).returncode, 0)
        self.assertNotEqual(self.run_verifier(acknowledgement, digest="d" * 64).returncode, 0)

    def test_diagnostics_do_not_echo_remote_text(self):
        secret_like_marker = "PRIVATE_TEST_REMOTE_CONTENT"
        result = self.run_verifier(combined("", secret_like_marker))
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(secret_like_marker, result.stderr + result.stdout)


if __name__ == "__main__":
    unittest.main()
