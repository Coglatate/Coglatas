#!/usr/bin/env python3
"""Synthetic build-tool metadata controls."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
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
                            "sha256": "b" * 64, "bytes": 42,
                            "url": "https://files.pythonhosted.org/packages/ab/" + name + "-" + version + "-py3-none-any.whl",
                            "metadataSha256": "c" * 64, "componentInventorySha256": "d" * 64,
                            "sourceNotice": {"repository": review.SOURCE_NOTICE_PATHS[name][0],
                                             "path": review.SOURCE_NOTICE_PATHS[name][1],
                                             "commit": "a" * 40, "gitBlobSha1": "b" * 40, "bytes": 42},
                            "launcherGitBlobs": {}}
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


    def test_frozen_replay_checks_metadata_and_order_independent_components(self):
        pin = self.policy()["wheels"][0]
        record = {**pin, "nativeMembers": [],
                  "noticeLikeMembers": [{"path": "b"}, {"path": "a"}],
                  "nestedDistributionMetadata": [], "vendorPathMemberCount": 0,
                  "vendorPathInventorySha256": "e" * 64, "archiveFileCount": 2,
                  "pythonSourceFileCount": 0}
        pin["componentInventorySha256"] = review.component_inventory_digest(record)
        review.require_replay(pin, record)
        review.require_replay(pin, {**record, "noticeLikeMembers": list(reversed(record["noticeLikeMembers"]))})
        for change in ({"metadataSha256": "f" * 64}, {"noticeLikeMembers": []},
                       {"archiveFileCount": 3}, {"url": "other"}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "inventory differs"):
                review.require_replay(pin, {**record, **change})

    def test_source_notice_complete_embedded_and_crlf_distinguished(self):
        notice = b"Synthetic notice\n"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("LICENSE", notice)
                archive.writestr("other.txt", b"prefix " + notice)
                archive.writestr("crlf.txt", notice.replace(b"\n", b"\r\n"))
                archive.writestr("partial.txt", notice[:-1])
            pin = {"sha256": review.digest(path),
                   "sourceNotice": {"gitBlobSha1": review.git_blob_sha1(notice), "bytes": len(notice)}}
            result = review.compare_source_notice(path, pin, notice)
            self.assertEqual(result["exactMatchCount"], 2)
            self.assertEqual(result["lineEndingVariationCount"], 1)
            self.assertEqual(result["licenseApproval"], "NOT_EVALUATED")
            with self.assertRaisesRegex(ValueError, "notice bytes"):
                review.compare_source_notice(path, pin, b"changed")

    def test_missing_source_notice_remains_pending(self):
        notice = b"Synthetic notice\n"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("package.py", b"pass\n")
            pin = {"sha256": review.digest(path),
                   "sourceNotice": {"gitBlobSha1": review.git_blob_sha1(notice), "bytes": len(notice)}}
            result = review.compare_source_notice(path, pin, notice)
            self.assertEqual(result["matches"], [])
            self.assertEqual(result["noticeTermsReview"], "PENDING")
            self.assertEqual(result["licenseApproval"], "NOT_EVALUATED")

    def test_launcher_comparison_does_not_execute_or_prove_build(self):
        name, raw = "setuptools/cli.exe", b"MZ synthetic fixture"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr(name, raw)
            member = {"path": name, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
            record = {"nativeMembers": [member]}
            pin = {"sha256": review.digest(path), "launcherGitBlobs": {
                name: {"gitBlobSha1": review.git_blob_sha1(raw), "bytes": len(raw)}}}
            result = review.compare_launcher_blobs(path, pin, record)
            self.assertTrue(result[0]["matchesTaggedBlob"])
            self.assertEqual(result[0]["binaryBuildProvenance"], "NOT_EVALUATED")
            changed = {**pin, "launcherGitBlobs": {
                name: {"gitBlobSha1": "0" * 40, "bytes": len(raw)}}}
            self.assertFalse(review.compare_launcher_blobs(path, changed, record)[0]["matchesTaggedBlob"])
            with self.assertRaisesRegex(ValueError, "member set"):
                review.compare_launcher_blobs(path, pin, {"nativeMembers": []})

    def test_vendored_coordinates_and_notice_associations_are_closed(self):
        row = {"name": "inner", "version": "1.2", "path": "setuptools/_vendor/inner-1.2.dist-info/METADATA",
               "sha256": "a" * 64}
        notice_path = row["path"].rsplit("/", 1)[0] + "/LICENSE"
        wheel = {"name": "setuptools", "nestedDistributionMetadata": [row],
                 "noticeLikeMembers": [{"path": notice_path}, {"path": "outer/LICENSE"}]}
        coordinates, associations = review.vendored_coordinates([wheel])
        self.assertEqual(coordinates, {"inner": {"version": "1.2"}})
        self.assertEqual(associations[0]["associatedNoticePaths"], [notice_path])
        self.assertEqual(associations[0]["sourceCodeEquivalence"], "NOT_EVALUATED")
        with self.assertRaisesRegex(ValueError, "duplicate"):
            review.vendored_coordinates([wheel, wheel])

    def test_vendored_public_query_preserves_advisory_ids(self):
        coordinates = {"inner": {"version": "1.2"}}
        payload = {"results": [{"vulns": [{"id": "TEST-1", "modified": "2026-01-01T00:00:00Z",
                                          "details": "not retained"}]}]}
        with patch.object(review, "fetch_advisory_response", return_value=(payload, {})) as request:
            result = review.observe_vendored_advisories(coordinates)
        request.assert_called_once_with([{"package": {"ecosystem": "PyPI", "name": "inner"}, "version": "1.2"}])
        self.assertEqual(result["packages"][0]["matchedAdvisories"],
                         [{"id": "TEST-1", "modified": "2026-01-01T00:00:00Z"}])
        self.assertEqual(result["distinctMatchedAdvisoryCount"], 1)
        self.assertEqual(result["vendoredCodeAdvisoryDisposition"], "PENDING")
        self.assertNotIn("not retained", json.dumps(result))

    def test_vendored_paginated_response_refused(self):
        with patch.object(review, "fetch_advisory_response",
                          return_value=({"results": [{"next_page_token": "more"}]}, {})):
            with self.assertRaisesRegex(ValueError, "paginated"):
                review.observe_vendored_advisories({"inner": {"version": "1.2"}})


if __name__ == "__main__":
    unittest.main()
