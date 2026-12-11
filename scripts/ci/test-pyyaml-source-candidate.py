#!/usr/bin/env python3
"""Synthetic source-candidate inspection controls; never build a package."""
import copy
import gzip
import hashlib
import io
import tarfile
import unittest
from unittest.mock import patch

import inspect_pyyaml_source_candidate as source
from inspect_python_sast_wheel import git_blob_sha1


class SourceCandidateTests(unittest.TestCase):
    def setUp(self):
        self.environment = {"platform_python_implementation": "CPython", "python_version": "3.13",
                            "python_full_version": "3.13.11", "sys_platform": "linux",
                            "platform_machine": "x86_64"}
        self.files = {
            "LICENSE": b"synthetic notice\n",
            "setup.py": b"# synthetic build source, never executed\n",
            "packaging/_pyyaml_pep517.py": b"# synthetic backend\n",
            "lib/yaml/__init__.py": b"# synthetic package\n",
            "PKG-INFO": b"Name: PyYAML\nVersion: 6.0.4\n\n",
            "pyproject.toml": b"""[build-system]
requires = ["setuptools", "Cython; python_version < '3.13'", "Cython>=3.0; python_version >= '3.13'"]
backend-path = ["packaging"]
build-backend = "_pyyaml_pep517"
""",
        }
        self.policy = {"schemaVersion": 1, "status": "SOURCE_INSPECTION_ONLY_NOT_APPROVED",
                       "name": "pyyaml", "version": "6.0.4", "filename": "pyyaml-6.0.4.tar.gz",
                       "url": "https://files.pythonhosted.org/packages/ab/pyyaml-6.0.4.tar.gz",
                       "publisherSourceCommit": "a" * 40,
                       "heldNativeWheelSha256": "b" * 64,
                       "unresolvedHistoricalSourceAdvisory": "TEST-OLD",
                       "activationAllowed": False,
                       "sourceFiles": {name: git_blob_sha1(self.files[name])
                                       for name in source.REQUIRED_FILES},
                       "license": {"expression": "MIT", "bytes": len(self.files["LICENSE"]),
                                   "sha256": hashlib.sha256(self.files["LICENSE"]).hexdigest()},
                       "buildSystem": {"requires": ["setuptools", "Cython; python_version < '3.13'",
                                                   "Cython>=3.0; python_version >= '3.13'"],
                                       "backend-path": ["packaging"], "build-backend": "_pyyaml_pep517"},
                       "environment": {key: self.environment[key] for key in (
                           "platform_python_implementation", "python_version",
                           "sys_platform", "platform_machine")}}

    def fixture(self, changes=None, extra=None):
        data = self.files if changes is None else changes
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode="w") as archive:
            for name, content in data.items():
                member = tarfile.TarInfo("pyyaml-6.0.4/" + name)
                member.size = len(content)
                archive.addfile(member, io.BytesIO(content))
            if extra is not None:
                archive.addfile(extra)
        raw = gzip.compress(stream.getvalue())
        policy = {**self.policy, "sha256": hashlib.sha256(raw).hexdigest(), "exactBytes": len(raw)}
        distribution = {key: policy[key] for key in ("filename", "url", "sha256")}
        distribution["bytes"] = len(raw)
        return raw, distribution, policy

    def test_exact_source_and_active_build_requirements(self):
        result = source.inspect_source(*self.fixture(), self.environment)
        self.assertEqual(len(result["verifiedSourceFiles"]), 5)
        self.assertEqual(result["buildSystem"]["activeBuildRequirements"],
                         ["setuptools", "Cython>=3.0; python_version >= '3.13'"])
        self.assertEqual(result["buildSystem"]["dynamicBackendRequirements"], "NOT_EVALUATED")
        self.assertEqual(result["buildSystem"]["buildDependencyClosure"], "NOT_RESOLVED_NOT_APPROVED")
        self.assertEqual(result["nativeFreeBuiltWheel"], "NOT_EVALUATED")
        self.assertFalse(result["built"])
        self.assertIs(result["activationAllowed"], False)

    def test_archive_digest_and_length_drift_refused(self):
        raw, distribution, policy = self.fixture()
        for changed in ({**distribution, "bytes": len(raw) - 1},
                        {**distribution, "sha256": "0" * 64}):
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, "archive bytes"):
                source.inspect_source(raw, changed, policy, self.environment)

    def test_source_file_identity_and_notice_drift_refused(self):
        for path in ("setup.py", "LICENSE", "packaging/_pyyaml_pep517.py"):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "Git blob"):
                source.inspect_source(*self.fixture({**self.files, path: b"changed"}),
                                      self.environment)

    def test_missing_metadata_and_wrong_identity_refused(self):
        for files in ({key: value for key, value in self.files.items() if key != "PKG-INFO"},
                      {**self.files, "PKG-INFO": b"Name: other\nVersion: 6.0.4\n\n"}):
            with self.subTest(files=list(files)), self.assertRaises(ValueError):
                source.inspect_source(*self.fixture(files), self.environment)

    def test_traversal_duplicate_and_link_refused(self):
        traversal = tarfile.TarInfo("pyyaml-6.0.4/../outside")
        duplicate = tarfile.TarInfo("pyyaml-6.0.4/LICENSE")
        link = tarfile.TarInfo("pyyaml-6.0.4/alias")
        link.type = tarfile.SYMTYPE
        link.linkname = "LICENSE"
        for member in (traversal, duplicate, link):
            with self.subTest(path=member.name), self.assertRaisesRegex(ValueError, "Unsafe"):
                source.inspect_source(*self.fixture(extra=member), self.environment)

    def test_expansion_budget_refused(self):
        args = self.fixture()
        with patch.object(source, "EXPANDED_LIMIT", 128):
            with self.assertRaisesRegex(ValueError, "expanded budget"):
                source.inspect_source(*args, self.environment)

    def test_native_binary_in_source_is_observed_not_approved(self):
        result = source.inspect_source(*self.fixture(
            {**self.files, "fixture.bin": b"\x7fELFsynthetic"}), self.environment)
        self.assertEqual(result["nativeBinaryCandidates"][0]["kind"], "ELF")
        self.assertIs(result["activationAllowed"], False)

    def test_build_system_and_environment_drift_refused(self):
        raw, distribution, policy = self.fixture()
        changed = copy.deepcopy(policy)
        changed["buildSystem"]["requires"].append("other")
        with self.assertRaisesRegex(ValueError, "build-system"):
            source.inspect_source(raw, distribution, changed, self.environment)
        with self.assertRaisesRegex(ValueError, "environment"):
            source.inspect_source(raw, distribution, policy,
                                  {**self.environment, "python_version": "3.12"})

    def test_release_metadata_pins_source_and_lists_pure_tags_without_clearance(self):
        _, distribution, policy = self.fixture()
        wheel_name = "pyyaml-6.0.4-cp313-cp313-manylinux_2_17_x86_64.whl"
        wheel_url = "https://files.pythonhosted.org/packages/ab/" + wheel_name
        wheel = {"name": "pyyaml", "version": "6.0.4", "filename": wheel_name,
                 "url": wheel_url, "bytes": 42, "sha256": policy["heldNativeWheelSha256"]}
        wheel_file = {"filename": wheel_name, "url": wheel_url, "size": 42,
                      "digests": {"sha256": wheel["sha256"]},
                      "packagetype": "bdist_wheel", "yanked": False}
        item = {"filename": distribution["filename"], "url": distribution["url"],
                "size": distribution["bytes"], "digests": {"sha256": distribution["sha256"]},
                "packagetype": "sdist", "yanked": False}
        release = {"info": {"name": "PyYAML", "version": "6.0.4"}, "urls": [
            wheel_file, item, {"filename": "pyyaml-6.0.4-py3-none-any.whl",
                               "packagetype": "bdist_wheel", "yanked": False}]}
        result = source.select_distribution(policy, wheel, release)
        self.assertEqual(result["publishedPureTagWheelNames"], ["pyyaml-6.0.4-py3-none-any.whl"])
        self.assertTrue(result["pureTagIsNotNativeFreeProof"])
        for changed in ({**item, "url": "https://example.invalid/pyyaml-6.0.4.tar.gz"},
                        {**item, "yanked": True}, {**item, "size": source.SOURCE_LIMIT + 1}):
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, "publisher identity"):
                source.select_distribution(policy, wheel, {**release, "urls": [wheel_file, changed]})
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            source.select_distribution(policy, wheel, {**release, "urls": [wheel_file, item, item]})

    def test_current_hold_must_preserve_history_and_denial(self):
        _, _, policy = self.fixture()
        identity = {"sourceSha": "a" * 40, "treeSha": "b" * 40, "runId": "123", "attempt": "1"}
        hold = {**identity, "status": "CANDIDATE_ADOPTION_HOLD", "activationAllowed": False,
                "installed": False, "executed": False, "releaseAdmission": "NOT_EVALUATED",
                "policySha256": "c" * 64, "closureSha256": "d" * 64,
                "wheelSha256": policy["heldNativeWheelSha256"],
                "unresolvedSourceAdvisoryIds": ["TEST-OLD"]}
        source.bind_current_hold(hold, identity, policy, "c" * 64, "d" * 64)
        for key, value in (("activationAllowed", True), ("attempt", "2"),
                           ("unresolvedSourceAdvisoryIds", []), ("policySha256", "0" * 64)):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "candidate hold"):
                source.bind_current_hold({**hold, key: value}, identity, policy, "c" * 64, "d" * 64)


if __name__ == "__main__":
    unittest.main()
