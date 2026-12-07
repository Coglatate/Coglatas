#!/usr/bin/env python3
"""Wheel metadata inspection controls; fixtures are not real packages."""
import hashlib
from pathlib import Path
import tempfile
import unittest
import zipfile

from inspect_python_sast_wheel import inspect

DIST = "bandit-1.9.4.dist-info/"
META = ("Metadata-Version: 2.4\nName: bandit\nVersion: 1.9.4\n"
        "Requires-Python: >=3.10\nLicense-Expression: Apache-2.0\n"
        "License-File: LICENSE\nRequires-Dist: synthetic-dependency>=1\n\n")


class WheelTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "bandit-1.9.4-py3-none-any.whl"
        self.members = {DIST + "METADATA": META,
                        DIST + "WHEEL": "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
                        DIST + "licenses/LICENSE": "Synthetic Apache License Version 2.0 fixture",
                        DIST + "entry_points.txt": "[bandit.plugins]\nfixture = bandit.fixture:check\n"
                                                  "[bandit.blacklists]\nfixture = bandit.fixture:check\n"}
        self.policy = {"schemaVersion": 1, "state": "INSPECTION_ONLY_NOT_APPROVED",
                       "name": "bandit", "version": "1.9.4", "licenseExpression": "Apache-2.0",
                       "requiresPython": ">=3.10", "wheel": {"filename": self.path.name}}

    def build(self):
        with zipfile.ZipFile(self.path, "w") as archive:
            for name, value in self.members.items():
                archive.writestr(name, value)
        self.policy["wheel"]["sha256"] = hashlib.sha256(self.path.read_bytes()).hexdigest()

    def test_inspection_never_approves_or_executes(self):
        self.build()
        result = inspect(self.path, self.policy)
        self.assertFalse(result["executed"])
        self.assertFalse(result["installed"])
        self.assertEqual(result["dependencyClosureReview"], "PENDING")
        self.assertEqual(result["licenseApproval"], "NOT_EVALUATED")
        self.assertEqual(result["declaredRequiresDist"], ["synthetic-dependency>=1"])

    def test_digest_mismatch_refused(self):
        self.build()
        self.policy["wheel"]["sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "digest"):
            inspect(self.path, self.policy)

    def test_different_license_refused(self):
        self.members[DIST + "METADATA"] = META.replace("Apache-2.0", "other")
        self.build()
        with self.assertRaisesRegex(ValueError, "license expression"):
            inspect(self.path, self.policy)

    def test_wrong_version_refused(self):
        self.members[DIST + "METADATA"] = META.replace("Version: 1.9.4", "Version: 1.9.3")
        self.build()
        with self.assertRaisesRegex(ValueError, "identity mismatch"):
            inspect(self.path, self.policy)

    def test_missing_notice_refused(self):
        del self.members[DIST + "licenses/LICENSE"]
        self.build()
        with self.assertRaisesRegex(ValueError, "license notice"):
            inspect(self.path, self.policy)

    def test_path_traversal_refused(self):
        self.members["../outside.txt"] = "fixture"
        self.build()
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            inspect(self.path, self.policy)

    def test_missing_plugins_refused(self):
        self.members[DIST + "entry_points.txt"] = "[unrelated]\nfixture = example:check\n"
        self.build()
        with self.assertRaisesRegex(ValueError, "plugin inventory"):
            inspect(self.path, self.policy)

    def test_admission_policy_refused(self):
        self.build()
        self.policy["state"] = "APPROVED"
        with self.assertRaisesRegex(ValueError, "candidate policy"):
            inspect(self.path, self.policy)


if __name__ == "__main__":
    unittest.main()
