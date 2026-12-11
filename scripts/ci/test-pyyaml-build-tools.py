#!/usr/bin/env python3
"""Synthetic build-tool metadata controls."""
import hashlib
from pathlib import Path
import tempfile
import unittest
import zipfile

import inspect_pyyaml_build_tools as review


class BuildToolTests(unittest.TestCase):
    requirements = ["setuptools", "Cython>=3.0; python_version >= '3.13'"]
    environment = {"python_version": "3.13"}

    def policy(self):
        return {"schemaVersion": 1, "status": "BUILD_TOOL_METADATA_ONLY_NOT_APPROVED",
                "sourceDistributionSha256": "a" * 64, "sourceDistributionBytes": 42,
                "activationAllowed": False, "activeRequirements": self.requirements,
                "wheels": [{"name": name, "version": version,
                            "filename": name + "-" + version + "-py3-none-any.whl",
                            "sha256": "b" * 64}
                           for name, version in (("setuptools", "84.2.1"), ("cython", "3.3.2"))]}

    def test_exact_pure_tag_candidate_set(self):
        policy = self.policy()
        self.assertEqual(set(review.validate_policy(policy)), {"setuptools", "cython"})
        for change in ({"activationAllowed": True}, {"wheels": policy["wheels"][:1]},
                       {"sourceDistributionBytes": True}):
            with self.assertRaises(ValueError):
                review.validate_policy({**policy, **change})

    def test_publisher_selection_and_refusals(self):
        pin = self.policy()["wheels"][0]
        url = "https://files.pythonhosted.org/packages/ab/" + pin["filename"]
        file = {"filename": pin["filename"], "url": url, "size": 42, "yanked": False,
                "packagetype": "bdist_wheel", "digests": {"sha256": pin["sha256"]}}
        release = {"info": {"name": pin["name"], "version": pin["version"]}, "urls": [file]}
        self.assertEqual(review.select_wheel(pin, release)["url"], url)
        for change in ({"yanked": True}, {"url": "https://example.invalid/" + pin["filename"]},
                       {"digests": {"sha256": "0" * 64}}, {"size": review.LIMIT + 1}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                review.select_wheel(pin, {**release, "urls": [{**file, **change}]})
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            review.select_wheel(pin, {**release, "urls": [file, file]})

    def test_vendor_notices_and_nested_metadata_are_observed(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            data = b"synthetic notice"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("outer.dist-info/LICENSE", data)
                archive.writestr("setuptools/_vendor/inner.dist-info/LICENSE", data)
                archive.writestr("setuptools/_vendor/inner.dist-info/METADATA",
                                 "Name: Inner\nVersion: 1.2\nLicense-Expression: MIT\n\n")
            result = review.inspect_bundled_metadata(path)
            self.assertEqual(len(result["noticeLikeMembers"]), 2)
            self.assertEqual(result["noticeLikeMembers"][0]["sha256"], hashlib.sha256(data).hexdigest())
            self.assertEqual(result["nestedDistributionMetadata"][0]["name"], "inner")
            self.assertEqual(result["vendorPathMemberCount"], 2)
            self.assertEqual(result["vendoredComponentReview"], "PENDING")

    def test_unsafe_member_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("../LICENSE", "synthetic")
            with self.assertRaisesRegex(ValueError, "Unsafe"):
                review.inspect_bundled_metadata(path)

    def records(self):
        return {name: {"version": version, "requiresDist": [], "providesExtra": []}
                for name, version in (("setuptools", "84.2.1"), ("cython", "3.3.2"))}

    def test_static_graph_keeps_dynamic_requirements_pending(self):
        records = self.records()
        records["setuptools"]["requiresDist"] = ["ignored; extra == 'doc'"]
        result = review.static_graph(records, self.requirements, self.environment)
        self.assertEqual(result["status"], "STATIC_DECLARED_REQUIREMENTS_RECONCILED_REVIEW_PENDING")
        self.assertEqual(result["dynamicBackendRequirements"], "NOT_EVALUATED")
        self.assertEqual(len(result["edges"]), 2)

    def test_missing_or_unsatisfied_dependency_not_resolved(self):
        for requirement in ("missing>=1", "cython>=4"):
            records = self.records()
            records["setuptools"]["requiresDist"] = [requirement]
            result = review.static_graph(records, self.requirements, self.environment)
            self.assertEqual(result["status"], "STATIC_BUILD_REQUIREMENTS_UNRESOLVED")

    def test_current_source_identity_and_denial_required(self):
        policy = self.policy()
        identity = {"sourceSha": "a" * 40, "treeSha": "b" * 40, "runId": "123", "attempt": "1"}
        receipt = {**identity, "status": "SOURCE_METADATA_INSPECTED_BUILD_NOT_APPROVED",
                   "policySha256": "c" * 64, "heldCandidateReceiptSha256": "d" * 64,
                   "sourceDistribution": {"sha256": policy["sourceDistributionSha256"], "bytes": 42},
                   "buildSystem": {"activeBuildRequirements": self.requirements,
                                   "dynamicBackendRequirements": "NOT_EVALUATED"},
                   "built": False, "installed": False, "executed": False, "activationAllowed": False,
                   "releaseAdmission": "NOT_EVALUATED"}
        review.bind_source_receipt(receipt, identity, policy, "c" * 64, "d" * 64)
        for change in ({"activationAllowed": True}, {"attempt": "2"}, {"built": True},
                       {"heldCandidateReceiptSha256": "0" * 64}):
            with self.assertRaisesRegex(ValueError, "source receipt"):
                review.bind_source_receipt({**receipt, **change}, identity, policy, "c" * 64, "d" * 64)


if __name__ == "__main__":
    unittest.main()
