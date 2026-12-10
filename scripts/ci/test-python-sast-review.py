#!/usr/bin/env python3
"""Positive and refusal controls using only synthetic wheel/advisory data."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

from pip._vendor.packaging.tags import Tag
import inventory_python_sast_review as review

from inventory_python_sast_review import (
    advisory_queries, archive_inventory, check_notices, native_kind, parse_advisories,
)


class ReviewTests(unittest.TestCase):
    def test_exact_notice_identity(self):
        notices = [{"path": "a/LICENSE", "bytes": 3, "sha256": "a" * 64}]
        check_notices(notices, notices)
        for actual in ([], [{"path": "a/LICENSE", "bytes": 4, "sha256": "a" * 64}],
                       notices + notices):
            with self.assertRaisesRegex(ValueError, "notice inventory differs"):
                check_notices(actual, notices)

    def test_archive_inventory_without_executing_members(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            native = b"\x7fELF" + b"synthetic"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("a/__init__.py", "synthetic")
                archive.writestr("a/native.so", native)
                archive.writestr("a/LICENSE", "test")
            result = archive_inventory(path)
            self.assertEqual(result["archiveFileCount"], 3)
            self.assertEqual(result["pythonSourceFileCount"], 1)
            self.assertEqual(result["nativeMembers"][0]["sha256"], hashlib.sha256(native).hexdigest())
            self.assertEqual(result["nativeComponentReview"], "PENDING")
            self.assertEqual(result["wholeWheelLicenseApproval"], "NOT_EVALUATED")

    def test_native_magic_and_suffix(self):
        self.assertEqual(native_kind("data.bin", b"\x7fELF"), "ELF")
        self.assertEqual(native_kind("x.so.1", b"unknown"), "NATIVE_SUFFIX_REVIEW")
        self.assertEqual(native_kind("x.a", b"!<arch>\n"), "STATIC_ARCHIVE")
        self.assertIsNone(native_kind("a.py", b"synthetic"))

    def test_only_public_coordinates_are_sent(self):
        query = advisory_queries({"a": {"version": "1", "private": "never sent"}})
        self.assertEqual(query, [{"package": {"ecosystem": "PyPI", "name": "a"}, "version": "1"}])

    def test_zero_matches_never_approves(self):
        queries = advisory_queries({"a": {"version": "1"}})
        result = parse_advisories({"results": [{}]}, queries)
        self.assertEqual(result["distinctMatchedAdvisoryCount"], 0)
        self.assertEqual(result["dependencyVulnerabilityReview"], "PENDING")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")

    def test_shared_advisory_counts_once_across_packages(self):
        queries = advisory_queries({"a": {"version": "1"}, "b": {"version": "2"}})
        record = {"id": "SYNTHETIC-1", "modified": "2026-01-01T00:00:00Z"}
        result = parse_advisories({"results": [{"vulns": [record]}, {"vulns": [record]}]}, queries)
        self.assertEqual(result["distinctMatchedAdvisoryCount"], 1)
        self.assertEqual([p["matchedAdvisoryCount"] for p in result["packages"]], [1, 1])

    def test_incomplete_response_refused(self):
        queries = advisory_queries({"a": {"version": "1"}})
        for data in ({}, {"results": []}, {"results": [{"next_page_token": "more"}]},
                     {"results": [{"vulns": None}]}, {"results": [{"error": "fixture"}]}):
            with self.subTest(data=data), self.assertRaises(ValueError):
                parse_advisories(data, queries)

    def test_duplicate_advisory_refused(self):
        queries = advisory_queries({"a": {"version": "1"}})
        record = {"id": "SYNTHETIC-1", "modified": "2026-01-01T00:00:00Z"}
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            parse_advisories({"results": [{"vulns": [record, record]}]}, queries)


class AdvisoryTransportTests(unittest.TestCase):
    def observe(self, raw, frozen=None):
        opener = Mock()
        opener.open.return_value = io.BytesIO(raw)
        if frozen is None:
            frozen = {"fixture-dep": {"version": "1", "private": "never sent"}}
        with patch.object(review, "build_opener", return_value=opener):
            result = review.observe_advisories(frozen)
        return result, opener.open.call_args.args[0]

    def test_request_contains_public_coordinates_and_binds_response(self):
        raw = b'{"results":[{}]}'
        result, request = self.observe(raw)
        self.assertEqual(request.full_url, review.OSV)
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(json.loads(request.data), {"queries": [
            {"package": {"ecosystem": "PyPI", "name": "fixture-dep"}, "version": "1"}]})
        self.assertEqual(result["requestSha256"], hashlib.sha256(request.data).hexdigest())
        self.assertEqual(result["responseSha256"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(result["distinctMatchedAdvisoryCount"], 0)
        self.assertEqual(result["dependencyVulnerabilityReview"], "PENDING")

    def test_duplicate_response_keys_refused(self):
        with self.assertRaisesRegex(ValueError, "Duplicate OSV"):
            self.observe(b'{"results":[{"vulns":[],"vulns":[]}]}')

    def test_response_budget_refused(self):
        with patch.object(review, "LIMIT", 4), self.assertRaisesRegex(ValueError, "exceeds"):
            self.observe(b'{"results":[{}]}')

    def test_nonempty_or_malformed_pagination_refused(self):
        queries = advisory_queries({"a": {"version": "1"}})
        for token in ("more", None, False, 0, [], {}):
            with self.subTest(token=token), self.assertRaisesRegex(ValueError, "paginated"):
                parse_advisories({"results": [{"next_page_token": token}]}, queries)
        self.assertEqual(parse_advisories({"results": [{"next_page_token": ""}]}, queries)
                         ["distinctMatchedAdvisoryCount"], 0)

    def test_native_member_magic_and_suffix_are_only_classification(self):
        self.assertEqual(native_kind("fixture.bin", b"MZfixture"), "PE_CANDIDATE")
        self.assertEqual(native_kind("fixture.bin", b"\xcf\xfa\xed\xfe"), "MACH_O")
        self.assertEqual(native_kind("fixture.pyd", b"fixture"), "NATIVE_SUFFIX_REVIEW")


class ReviewReceiptTests(unittest.TestCase):
    """Reconcile real synthetic wheel bytes, Git and receipts without executing a package."""
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "repo"
        self.root.mkdir()
        self.runner = self.home / "runner"
        self.runner.mkdir()
        self.folder = self.runner / "closure"
        self.folder.mkdir()
        self.wheel = self.folder / "bandit-1.9.4-py3-none-any.whl"
        dist = "bandit-1.9.4.dist-info"
        with zipfile.ZipFile(self.wheel, "w") as archive:
            archive.writestr(dist + "/METADATA",
                             "Metadata-Version: 2.4\nName: bandit\nVersion: 1.9.4\n"
                             "License-Expression: MIT\nLicense-File: LICENSE\n\n")
            archive.writestr(dist + "/WHEEL", "Wheel-Version: 1.0\nTag: py3-none-any\n")
            archive.writestr(dist + "/licenses/LICENSE", "Synthetic notice")
        self.supported = {Tag("py3", "none", "any")}
        record = review.inspect_wheel(self.wheel, self.supported, "3.13.11")
        entry = {k: record[k] for k in ("name", "version", "filename", "bytes", "sha256", "metadataSha256")}
        entry["url"] = "https://files.pythonhosted.org/packages/ab/" + self.wheel.name
        self.frozen = {"status": "FROZEN_METADATA_ONLY_NOT_APPROVED",
                       "root": {"name": "bandit", "version": "1.9.4", "wheelSha256": entry["sha256"]},
                       "maxWheels": 2, "maxDownloadBytes": 1000000, "frozenWheels": [entry]}
        self.policy = {"schemaVersion": 1, "status": "REVIEW_EVIDENCE_ONLY_NOT_APPROVED",
                       "advisoryService": {"url": review.OSV, "ecosystem": "PyPI",
                                           "responseLimitBytes": review.LIMIT},
                       "observedNotices": {"bandit": record["licenseEvidence"]["notices"]}}
        self.write(review.FROZEN, self.frozen)
        self.write(review.POLICY, self.policy)
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("add", ".")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic review policy")
        self.sha = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.closure = {"schemaVersion": 1, "sourceSha": self.sha, "treeSha": self.tree,
                        "runId": "123", "attempt": "1", "status": "CANDIDATE_WHEEL_CLOSURE_INSPECTED",
                        "acquisitionMode": "EXACT_FROZEN_WHEEL_REPLAY",
                        "policySha256": review.digest(self.root / review.FROZEN),
                        "installed": False, "executed": False, "licenseApproval": "NOT_EVALUATED",
                        "releaseAdmission": "NOT_EVALUATED",
                        "environment": {"python_full_version": "3.13.11"},
                        "wheels": [{**record, "url": entry["url"]}]}
        self.write(review.CLOSURE, self.closure)
        self.component = self.root / review.REVIEW
        self.advisory = self.component.with_name("dependency-advisories.json")
        self.observation = parse_advisories({"results": [{}]}, advisory_queries({"bandit": entry}))
        self.observe = Mock(return_value=self.observation)
        for context in (
            patch.object(review, "ROOT", self.root),
            patch.object(review, "sys_tags", return_value=list(self.supported)),
            patch.object(review, "observe_advisories", self.observe),
            patch.dict(os.environ, {"GITHUB_SHA": self.sha, "GITHUB_RUN_ID": "123",
                                    "GITHUB_RUN_ATTEMPT": "1", "RUNNER_TEMP": str(self.runner)}),
        ):
            context.start()
            self.addCleanup(context.stop)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def write(self, relative, value):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")

    def execute(self, folder=None):
        with patch.object(sys, "argv", ["inventory_python_sast_review.py", "--wheel-dir",
                                         str(folder or self.folder)]):
            review.main()

    def test_component_and_advisory_receipts_bind_current_source_and_bytes(self):
        self.execute()
        component = review.load_json(self.component)
        advisory = review.load_json(self.advisory)
        self.assertEqual(component["sourceSha"], self.sha)
        self.assertEqual(component["treeSha"], self.tree)
        self.assertEqual(component["status"], "WHEEL_COMPONENT_EVIDENCE_COMPLETE")
        self.assertEqual(component["closureSha256"], review.digest(self.root / review.CLOSURE))
        self.assertEqual(component["noticeCount"], 1)
        self.assertEqual(component["nativeMemberCount"], 0)
        self.assertEqual(advisory["componentReviewSha256"], review.digest(self.component))
        self.assertEqual(advisory["distinctMatchedAdvisoryCount"], 0)
        self.assertEqual(advisory["dependencyVulnerabilityReview"], "PENDING")
        self.assertEqual(component["licenseApproval"], "NOT_EVALUATED")
        self.assertEqual(component["releaseAdmission"], "NOT_EVALUATED")
        self.assertIs(component["executed"], False)

    def test_advisory_failure_preserves_only_component_receipt(self):
        self.observe.side_effect = ValueError("Synthetic service failure")
        with self.assertRaisesRegex(ValueError, "Synthetic service failure"):
            self.execute()
        self.assertEqual(review.load_json(self.component)["status"], "WHEEL_COMPONENT_EVIDENCE_COMPLETE")
        self.assertFalse(self.advisory.exists())

    def test_stale_or_approved_closure_refused(self):
        for key, value in (("attempt", "2"), ("installed", 0), ("executed", True),
                           ("licenseApproval", "PASS"), ("policySha256", "a" * 64)):
            self.write(review.CLOSURE, {**self.closure, key: value})
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "current-run frozen"):
                self.execute()
            self.assertFalse(self.component.exists())
        self.observe.assert_not_called()

    def test_changed_review_policy_refused(self):
        self.write(review.POLICY, {**self.policy, "status": "APPROVED"})
        with self.assertRaisesRegex(ValueError, "policy differs from Git"):
            self.execute()
        self.observe.assert_not_called()

    def test_unexpected_wheel_directory_member_refused(self):
        (self.folder / "extra.txt").write_text("synthetic", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "directory contents"):
            self.execute()
        self.observe.assert_not_called()

    def test_closure_metadata_mismatch_refused(self):
        value = dict(self.closure)
        value["wheels"] = [{**self.closure["wheels"][0], "requiresDist": ["other"]}]
        self.write(review.CLOSURE, value)
        with self.assertRaisesRegex(ValueError, "differs from closure receipt"):
            self.execute()
        self.observe.assert_not_called()

    def test_frozen_notice_mismatch_refused(self):
        self.policy["observedNotices"]["bandit"] = [{"path": "unknown", "bytes": 1, "sha256": "a" * 64}]
        self.write(review.POLICY, self.policy)
        self.git("add", review.POLICY)
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic notice mismatch")
        sha, tree = self.git("rev-parse", "HEAD"), self.git("rev-parse", "HEAD^{tree}")
        self.write(review.CLOSURE, {**self.closure, "sourceSha": sha, "treeSha": tree})
        with patch.dict(os.environ, {"GITHUB_SHA": sha}), self.assertRaisesRegex(ValueError, "notice inventory differs"):
            self.execute()
        self.observe.assert_not_called()


if __name__ == "__main__":
    unittest.main()
