#!/usr/bin/env python3
"""Positive and refusal controls using only synthetic wheel/advisory data."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

from pip._vendor.packaging.tags import Tag
import inventory_python_sast_review as review
import inspect_native_libyaml as native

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


class StevedoreSourceTests(unittest.TestCase):
    prefix = "stevedore-5.10.0"
    wheel_prefix = prefix + ".dist-info/licenses/"
    payloads = {"AUTHORS": b"synthetic authors\n", "LICENSE": b"synthetic license\n",
                "PKG-INFO": b"Name: stevedore\nVersion: 5.10.0\n\n"}

    def fixture(self, payloads=None, extra=None):
        payloads = self.payloads if payloads is None else payloads
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode="w") as archive:
            for name, content in payloads.items():
                member = tarfile.TarInfo(self.prefix + "/" + name)
                member.size = len(content)
                archive.addfile(member, io.BytesIO(content))
            if extra is not None:
                archive.addfile(extra)
        raw = gzip.compress(stream.getvalue())
        source = {"filename": self.prefix + ".tar.gz", "bytes": len(raw),
                  "sha256": hashlib.sha256(raw).hexdigest()}
        notices = [{"path": self.wheel_prefix + name, "bytes": len(self.payloads[name]),
                    "sha256": hashlib.sha256(self.payloads[name]).hexdigest()}
                   for name in ("AUTHORS", "LICENSE")]
        return raw, source, notices

    def test_source_notice_hashes_match_without_extraction(self):
        result = review.inspect_stevedore_source(*self.fixture())
        self.assertEqual(result["matchedNoticeCount"], 2)
        self.assertEqual(result["sourceBuildProvenance"], "NOT_EVALUATED")
        self.assertTrue(all(row["matchesFrozenWheelNotice"] for row in result["notices"]))
        self.assertNotIn("synthetic authors", json.dumps(result))

    def test_source_notice_mismatch_is_not_approval(self):
        result = review.inspect_stevedore_source(*self.fixture(
            {**self.payloads, "AUTHORS": b"different\n"}))
        self.assertEqual(result["matchedNoticeCount"], 1)
        self.assertFalse(result["notices"][0]["matchesFrozenWheelNotice"])
        self.assertEqual(result["status"], "SOURCE_NOTICE_COMPARISON_COMPLETE_REVIEW_PENDING")

    def test_source_digest_and_size_drift_refused(self):
        raw, source, notices = self.fixture()
        for changed in ({**source, "sha256": "0" * 64}, {**source, "bytes": len(raw) - 1}):
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, "bytes differ"):
                review.inspect_stevedore_source(raw, changed, notices)

    def test_source_traversal_link_and_duplicate_refused(self):
        traversal = tarfile.TarInfo(self.prefix + "/../outside")
        link = tarfile.TarInfo(self.prefix + "/alias")
        link.type = tarfile.SYMTYPE
        link.linkname = "AUTHORS"
        duplicate = tarfile.TarInfo(self.prefix + "/AUTHORS")
        for member in (traversal, link, duplicate):
            with self.subTest(path=member.name), self.assertRaisesRegex(ValueError, "archive member"):
                review.inspect_stevedore_source(*self.fixture(extra=member))

    def test_missing_notice_and_wrong_metadata_refused(self):
        with self.assertRaisesRegex(ValueError, "Missing stevedore source notice"):
            review.inspect_stevedore_source(*self.fixture(
                {name: data for name, data in self.payloads.items() if name != "AUTHORS"}))
        with self.assertRaisesRegex(ValueError, "metadata identity"):
            review.inspect_stevedore_source(*self.fixture(
                {**self.payloads, "PKG-INFO": b"Name: other\nVersion: 5.10.0\n\n"}))

    def test_expanded_budget_is_enforced_before_tar_inspection(self):
        args = self.fixture()
        with patch.object(review, "SOURCE_EXPANDED_LIMIT", 128):
            with self.assertRaisesRegex(ValueError, "expanded budget"):
                review.inspect_stevedore_source(*args)

    def release_fixture(self):
        wheel_name = self.prefix + "-py3-none-any.whl"
        wheel_url = "https://files.pythonhosted.org/packages/01/ab/" + wheel_name
        wheel = {"name": "stevedore", "version": "5.10.0", "filename": wheel_name,
                 "bytes": 42, "sha256": "a" * 64, "url": wheel_url}
        source = {"filename": self.prefix + ".tar.gz", "packagetype": "sdist",
                  "yanked": False, "size": 64, "digests": {"sha256": "b" * 64},
                  "url": "https://files.pythonhosted.org/packages/01/ab/" + self.prefix + ".tar.gz"}
        release = {"info": {"name": "stevedore", "version": "5.10.0"}, "urls": [
            {"filename": wheel_name, "packagetype": "bdist_wheel", "yanked": False,
             "size": 42, "digests": {"sha256": "a" * 64}, "url": wheel_url}, source]}
        return wheel, release, source

    def test_source_metadata_binds_exact_frozen_wheel_release(self):
        wheel, release, source = self.release_fixture()
        result = review.select_stevedore_source(wheel, release)
        self.assertEqual(result["sha256"], source["digests"]["sha256"])
        self.assertEqual(result["identityStatus"], "PUBLISHER_METADATA_OBSERVED_NOT_FROZEN")
        with self.assertRaises(ValueError):
            review.select_stevedore_source({**wheel, "sha256": "c" * 64}, release)

    def test_source_wrong_origin_yanked_oversize_and_ambiguity_refused(self):
        wheel, release, source = self.release_fixture()
        for changed in ({**source, "url": "https://example.invalid/" + source["filename"]},
                        {**source, "yanked": True},
                        {**source, "size": review.SOURCE_LIMIT + 1}):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                review.select_stevedore_source(wheel, {**release, "urls": [release["urls"][0], changed]})
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            review.select_stevedore_source(wheel, {**release, "urls": [*release["urls"], source]})


class NativeLibyamlTests(unittest.TestCase):
    candidate = {"name": "libyaml", "candidateVersion": "0.2.6",
                 "candidateCommit": "fc96aa689026e314f2177e69a2903ef045aec571"}

    def elf(self, linked=False):
        strings = b"\0libc.so.6\0libyaml-0.so.2\0yaml_get_version\0yaml_parser_initialize\0"
        symbols = native.SYMBOL.pack(0, 0, 0, 0, 0, 0)
        for name in (b"yaml_get_version", b"yaml_parser_initialize"):
            symbols += native.SYMBOL.pack(strings.index(name), 18, 0, 0 if linked else 4, 0, 0)
        dynamic = native.DYNAMIC.pack(1, 1)
        if linked:
            dynamic += native.DYNAMIC.pack(1, strings.index(b"libyaml"))
        dynamic += native.DYNAMIC.pack(0, 0)
        ident = b"\x7fELF\x02\x01\x01" + b"\0" * 9
        data = bytearray(b"\0" * native.ELF_HEADER.size)
        sections = [(0,) * 10]
        for kind, flags, content, link, entsize in (
                (3, 0, strings, 0, 0), (11, 0, symbols, 1, native.SYMBOL.size),
                (6, 0, dynamic, 1, native.DYNAMIC.size), (1, 6, b"\0", 0, 0)):
            sections.append((0, kind, flags, 0, len(data), len(content), link, 0, 1, entsize))
            data.extend(content)
        shoff = len(data)
        for section in sections:
            data.extend(native.SECTION.pack(*section))
        data[:native.ELF_HEADER.size] = native.ELF_HEADER.pack(
            ident, 3, 62, 1, 0, 0, shoff, 0, 64, 0, 0, 64, len(sections), 0)
        return bytes(data)

    def test_defined_symbols_are_observations_not_build_provenance(self):
        result = native.inspect_elf_metadata(self.elf())
        self.assertEqual(result["selectedLibyamlDefinedSymbols"],
                         ["yaml_get_version", "yaml_parser_initialize"])
        self.assertEqual(result["selectedLibyamlUndefinedSymbols"], [])
        self.assertFalse(result["directLibyamlNeeded"])
        self.assertEqual(result["directNeededLibraries"], ["libc.so.6"])
        self.assertEqual(result["binarySourceProvenance"], "NOT_EVALUATED")

    def test_linked_symbols_and_needed_libraries_remain_distinct(self):
        result = native.inspect_elf_metadata(self.elf(linked=True))
        self.assertEqual(result["selectedLibyamlDefinedSymbols"], [])
        self.assertEqual(result["selectedLibyamlUndefinedSymbols"],
                         ["yaml_get_version", "yaml_parser_initialize"])
        self.assertTrue(result["directLibyamlNeeded"])

    def test_truncated_wrong_architecture_and_invalid_string_link_refused(self):
        raw = self.elf()
        bad_machine = bytearray(raw)
        struct.pack_into("<H", bad_machine, 18, 183)
        bad_link = bytearray(raw)
        shoff = struct.unpack_from("<Q", raw, 40)[0]
        struct.pack_into("<I", bad_link, shoff + 2 * 64 + 40, 99)
        for altered in (raw[:63], raw[:-1], bytes(bad_machine), bytes(bad_link)):
            with self.subTest(length=len(altered)), self.assertRaises(ValueError):
                native.inspect_elf_metadata(altered)

    def test_invalid_dynamic_string_offset_refused(self):
        raw = bytearray(self.elf())
        shoff = struct.unpack_from("<Q", raw, 40)[0]
        offset = struct.unpack_from("<Q", raw, shoff + 3 * 64 + 24)[0]
        struct.pack_into("<Q", raw, offset + 8, len(raw))
        with self.assertRaisesRegex(ValueError, "string offset"):
            native.inspect_elf_metadata(bytes(raw))

    def test_native_review_refuses_changed_member_or_wheel_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            raw = self.elf()
            member = {"path": "yaml/native.so", "bytes": len(raw), "kind": "ELF",
                      "sha256": hashlib.sha256(raw).hexdigest()}
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr(member["path"], raw)
            candidate = {**self.candidate, "pyyamlVersion": "6.0.4",
                         "wheelSha256": review.digest(path), "nativeMember": member,
                         "binaryProvenance": "NOT_EVALUATED"}
            package = {"name": "pyyaml", "version": "6.0.4",
                       "wheelSha256": candidate["wheelSha256"], "nativeMembers": [member]}
            result = review.observe_native_libyaml(path, package, candidate)
            self.assertEqual(result["actualLinkedVersion"], "NOT_EVALUATED")
            changed = {**member, "sha256": "0" * 64}
            with self.assertRaisesRegex(ValueError, "member digest"):
                review.observe_native_libyaml(path, {**package, "nativeMembers": [changed]},
                                              {**candidate, "nativeMember": changed})
            with self.assertRaisesRegex(ValueError, "identity differs"):
                review.observe_native_libyaml(path, package, {**candidate, "wheelSha256": "0" * 64})

    def test_source_advisory_transport_only_sends_public_commit(self):
        opener = Mock()
        opener.open.return_value = io.BytesIO(b'{"results":[{}]}')
        with patch.object(review, "build_opener", return_value=opener):
            result = review.observe_libyaml_source_advisories(self.candidate)
        request = opener.open.call_args.args[0]
        self.assertEqual(json.loads(request.data), {"queries": [
            {"commit": self.candidate["candidateCommit"]}]})
        self.assertEqual(result["distinctMatchedAdvisoryCount"], 0)
        self.assertEqual(result["binaryVersionAdvisoryReview"], "NOT_EVALUATED")
        with self.assertRaisesRegex(ValueError, "source coordinate"):
            review.observe_libyaml_source_advisories({**self.candidate, "candidateCommit": "0" * 40})

    def test_source_advisory_partial_result_refused(self):
        with patch.object(review, "fetch_advisory_response",
                          return_value=({"results": [{"next_page_token": "more"}]}, {})):
            with self.assertRaisesRegex(ValueError, "paginated"):
                review.observe_libyaml_source_advisories(self.candidate)

    def test_frozen_source_identity_refuses_publisher_drift(self):
        source = {"filename": "stevedore-5.10.0.tar.gz", "url": "fixture",
                  "bytes": 64, "sha256": "a" * 64}
        observed = {**source, "identityStatus": "PUBLISHER_METADATA_OBSERVED_NOT_FROZEN"}
        self.assertEqual(review.bind_stevedore_source(observed, source)["identityStatus"],
                         "EXACT_FROZEN_SOURCE_REPLAY")
        for field, changed in (("bytes", 65), ("sha256", "b" * 64), ("url", "other")):
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "frozen identity"):
                review.bind_stevedore_source({**observed, field: changed}, source)


class NativeNoticeAdvisoryTests(unittest.TestCase):
    notice = b"Synthetic separate component copyright\nSynthetic permission notice\n"

    def fixture(self, path, members):
        with zipfile.ZipFile(path, "w") as archive:
            for name, data in members:
                archive.writestr(name, data)
        return {"noticeBytes": len(self.notice),
                "noticeSha256": hashlib.sha256(self.notice).hexdigest(),
                "noticeGitBlobSha1": review.git_blob_sha1(self.notice),
                "wheelSha256": review.digest(path)}

    def test_complete_embedded_and_crlf_matches_are_distinguished(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            members = [("LICENSE", self.notice), ("native.bin", b"\0" + self.notice + b"\0"),
                       ("OTHER", self.notice.replace(b"\n", b"\r\n")),
                       ("unrelated", b"Synthetic permission notice\n")]
            candidate = self.fixture(path, members)
            result = review.inspect_libyaml_notice(path, candidate, self.notice)
            self.assertEqual(result["inspectedRegularMemberCount"], 4)
            self.assertEqual(result["inspectedExpandedBytes"], sum(len(data) for _, data in members))
            self.assertEqual(result["exactMatchCount"], 2)
            self.assertEqual(result["lineEndingVariationCount"], 1)
            self.assertEqual([m["match"] for m in result["matches"]],
                             ["EXACT_COMPLETE_MEMBER", "CRLF_VARIATION", "EXACT_EMBEDDED_BYTES"])
            self.assertEqual(result["licenseApproval"], "NOT_EVALUATED")
            self.assertNotIn(self.notice.decode().strip(), json.dumps(result))

    def test_partial_notice_never_qualifies_as_complete(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            candidate = self.fixture(path, [("LICENSE", self.notice.splitlines()[0])])
            result = review.inspect_libyaml_notice(path, candidate, self.notice)
            self.assertEqual(result["matches"], [])
            self.assertEqual(result["noticeReconciliation"], "PENDING")

    def test_notice_digest_blob_and_wheel_drift_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            candidate = self.fixture(path, [("LICENSE", self.notice)])
            for key, value in (("noticeBytes", len(self.notice) - 1),
                               ("noticeSha256", "0" * 64), ("noticeGitBlobSha1", "0" * 40),
                               ("wheelSha256", "0" * 64)):
                with self.subTest(key=key), self.assertRaisesRegex(ValueError, "identity differs"):
                    review.inspect_libyaml_notice(path, {**candidate, key: value}, self.notice)

    def test_unsafe_archive_path_refused_before_comparison(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.whl"
            candidate = self.fixture(path, [("../LICENSE", self.notice)])
            with self.assertRaisesRegex(ValueError, "Unsafe"):
                review.inspect_libyaml_notice(path, candidate, self.notice)

    def test_unexpected_source_url_refused_without_network(self):
        with patch.object(review, "build_opener") as opener:
            with self.assertRaisesRegex(ValueError, "notice pin"):
                review.observe_libyaml_notice(Path("unused"), {
                    "name": "libyaml",
                    "candidateCommit": "fc96aa689026e314f2177e69a2903ef045aec571",
                    "noticeSourceUrl": "https://example.invalid/License"})
            opener.assert_not_called()

    def test_source_advisory_identities_retained_without_approval(self):
        payload = {"results": [{"vulns": [
            {"id": "TEST-B", "modified": "2026-01-01T00:00:00Z", "details": "not retained"},
            {"id": "TEST-A", "modified": "2026-01-01T00:00:00.123Z"}]}]}
        with patch.object(review, "fetch_advisory_response", return_value=(payload, {})):
            result = review.observe_libyaml_source_advisories(NativeLibyamlTests.candidate)
        self.assertEqual(result["matchedSourceAdvisories"], [
            {"id": "TEST-A", "modified": "2026-01-01T00:00:00.123Z"},
            {"id": "TEST-B", "modified": "2026-01-01T00:00:00Z"}])
        self.assertEqual(result["distinctMatchedAdvisoryCount"], 2)
        self.assertEqual(result["sourceAdvisoryDisposition"], "MATCHED_SOURCE_ADVISORIES_REVIEW_REQUIRED")
        self.assertEqual(result["binaryVersionAdvisoryReview"], "NOT_EVALUATED")

    def test_source_advisory_invalid_timestamp_refused(self):
        for value in ("private text", "2026-01-01T00:00:00", "2026-13-01T00:00:00Z"):
            payload = {"results": [{"vulns": [{"id": "TEST-A", "modified": value}]}]}
            with self.subTest(value=value), patch.object(
                    review, "fetch_advisory_response", return_value=(payload, {})):
                with self.assertRaises(ValueError):
                    review.observe_libyaml_source_advisories(NativeLibyamlTests.candidate)

    def test_source_advisory_identity_budget_refused(self):
        payload = {"results": [{"vulns": [
            {"id": "TEST-" + str(index), "modified": "2026-01-01T00:00:00Z"}
            for index in range(129)]}]}
        with patch.object(review, "fetch_advisory_response", return_value=(payload, {})):
            with self.assertRaisesRegex(ValueError, "identities exceed"):
                review.observe_libyaml_source_advisories(NativeLibyamlTests.candidate)


class NativeCandidateHoldTests(unittest.TestCase):
    def fixture(self):
        candidate = {"candidateCommit": "a" * 40, "nativeMember": {"sha256": "b" * 64},
                     "wheelSha256": "c" * 64, "noticeSha256": "d" * 64}
        policy = {"nativeLibyamlCandidate": candidate,
                  "unresolvedNativeSourceAdvisories": [
                      {"id": "TEST-OLD", "sourceCommit": candidate["candidateCommit"],
                       "disposition": "UNRESOLVED", "artifactId": 123,
                       "archiveSha256": "e" * 64, "advisoryReceiptSha256": "f" * 64}]}
        native = {"candidate": candidate, "nativeMember": candidate["nativeMember"],
                  "status": "NATIVE_METADATA_OBSERVED_PROVENANCE_PENDING",
                  "actualLinkedVersion": "NOT_EVALUATED"}
        advisory = {"sourceCommit": candidate["candidateCommit"],
                    "status": "CANDIDATE_SOURCE_COMMIT_ADVISORY_METADATA_OBSERVED",
                    "binaryVersionAdvisoryReview": "NOT_EVALUATED",
                    "matchedSourceAdvisories": [], "distinctMatchedAdvisoryCount": 0}
        notice = {"wheelSha256": candidate["wheelSha256"],
                  "sourceNoticeSha256": candidate["noticeSha256"],
                  "status": "NATIVE_NOTICE_BYTES_COMPARED_REVIEW_PENDING",
                  "noticeReconciliation": "PENDING", "matches": [],
                  "exactMatchCount": 0, "lineEndingVariationCount": 0}
        return policy, native, advisory, notice

    def test_zero_current_matches_cannot_erase_historical_hold(self):
        result = review.native_candidate_hold(*self.fixture())
        self.assertEqual(result["status"], "CANDIDATE_ADOPTION_HOLD")
        self.assertEqual(result["historicalUnresolvedSourceAdvisoryIds"], ["TEST-OLD"])
        self.assertEqual(result["currentObservedSourceAdvisoryIds"], [])
        self.assertEqual(result["unresolvedSourceAdvisoryIds"], ["TEST-OLD"])
        self.assertIn("EXACT_NATIVE_NOTICE_NOT_FOUND", result["blockers"])
        self.assertIs(result["activationAllowed"], False)

    def test_current_and_historical_advisory_union_is_retained(self):
        policy, native, advisory, notice = self.fixture()
        advisory.update({"matchedSourceAdvisories": [
            {"id": name, "modified": "2026-01-01T00:00:00Z"}
            for name in ("TEST-OLD", "TEST-NEW")], "distinctMatchedAdvisoryCount": 2})
        result = review.native_candidate_hold(policy, native, advisory, notice)
        self.assertEqual(result["unresolvedSourceAdvisoryIds"], ["TEST-NEW", "TEST-OLD"])

    def test_exact_notice_match_does_not_grant_approval(self):
        policy, native, advisory, notice = self.fixture()
        notice.update({"matches": [{"match": "EXACT_COMPLETE_MEMBER"}], "exactMatchCount": 1})
        result = review.native_candidate_hold(policy, native, advisory, notice)
        self.assertNotIn("EXACT_NATIVE_NOTICE_NOT_FOUND", result["blockers"])
        self.assertIn("NATIVE_NOTICE_TERMS_REVIEW_REQUIRED", result["blockers"])
        self.assertEqual(result["licenseApproval"], "NOT_EVALUATED")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")
        self.assertIs(result["activationAllowed"], False)

    def test_missing_historical_or_wrong_native_identity_refused(self):
        policy, native, advisory, notice = self.fixture()
        with self.assertRaisesRegex(ValueError, "historical"):
            review.native_candidate_hold({**policy, "unresolvedNativeSourceAdvisories": []},
                                         native, advisory, notice)
        with self.assertRaisesRegex(ValueError, "identity or state"):
            review.native_candidate_hold(policy, native, {**advisory, "sourceCommit": "other"}, notice)
        with self.assertRaisesRegex(ValueError, "identity or state"):
            review.native_candidate_hold(policy, native, advisory, {**notice, "wheelSha256": "other"})

    def test_duplicate_or_inconsistent_advisory_counts_refused(self):
        policy, native, advisory, notice = self.fixture()
        record = {"id": "TEST-NEW", "modified": "2026-01-01T00:00:00Z"}
        for records, count in (([record, record], 2), ([record], 0)):
            with self.subTest(count=count), self.assertRaisesRegex(ValueError, "identities differ"):
                review.native_candidate_hold(policy, native,
                    {**advisory, "matchedSourceAdvisories": records,
                     "distinctMatchedAdvisoryCount": count}, notice)

    def test_invalid_notice_counts_refused(self):
        policy, native, advisory, notice = self.fixture()
        with self.assertRaisesRegex(ValueError, "notice observation counts"):
            review.native_candidate_hold(policy, native, advisory, {**notice, "exactMatchCount": 1})


if __name__ == "__main__":
    unittest.main()
