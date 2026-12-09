#!/usr/bin/env python3
"""Positive and refusal controls using only synthetic wheel/advisory data."""
import hashlib
from pathlib import Path
import tempfile
import unittest
import zipfile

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


if __name__ == "__main__":
    unittest.main()
