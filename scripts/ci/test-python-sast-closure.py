#!/usr/bin/env python3
"""Synthetic closure, marker, archive and origin refusal controls."""
import copy
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
import zipfile

from pip._vendor.packaging.tags import Tag
from inventory_python_sast_closure import (
    inspect_wheel, verify_graph, verify_release, validate_frozen,
    verify_frozen_bytes, require_frozen_record, download_frozen,
)
import hashlib
from unittest.mock import Mock, patch

import inventory_python_sast_closure as closure

ENV = {"python_version": "3.13", "python_full_version": "3.13.11",
       "platform_system": "Linux", "sys_platform": "linux"}


def row(version="1", requires=(), extras=()):
    return {"version": version, "requiresDist": list(requires), "providesExtra": list(extras)}


class ClosureTests(unittest.TestCase):
    def test_markers_and_transitive_extras(self):
        records = {"bandit": row(requires=["a[fast]>=1", "windows; platform_system == 'Windows'",
                                           "unused; extra == 'test'"]),
                   "a": row(requires=["b>=2; extra == 'fast'"], extras=["fast"]), "b": row("2")}
        result = verify_graph(records, "bandit", ENV)
        self.assertEqual(result["activeExtras"], {"a": ["fast"], "b": [], "bandit": []})
        self.assertEqual(len(result["edges"]), 2)

    def test_missing_dependency_refused(self):
        with self.assertRaisesRegex(ValueError, "Missing active"):
            verify_graph({"bandit": row(requires=["a"])}, "bandit", ENV)

    def test_unsatisfied_version_refused(self):
        with self.assertRaisesRegex(ValueError, "Unsatisfied"):
            verify_graph({"bandit": row(requires=["a>=2"]), "a": row()}, "bandit", ENV)

    def test_unreachable_dependency_refused(self):
        with self.assertRaisesRegex(ValueError, "unreachable"):
            verify_graph({"bandit": row(), "a": row()}, "bandit", ENV)

    def test_unknown_extra_refused(self):
        with self.assertRaisesRegex(ValueError, "extra absent"):
            verify_graph({"bandit": row(requires=["a[fast]"]), "a": row()}, "bandit", ENV)

    def test_cycle_terminates(self):
        self.assertEqual(len(verify_graph({"bandit": row(requires=["a"]),
                                          "a": row(requires=["bandit"])}, "bandit", ENV)["edges"]), 2)

    def test_direct_url_refused(self):
        with self.assertRaisesRegex(ValueError, "Direct-reference"):
            verify_graph({"bandit": row(requires=["a @ https://example.invalid/a.whl"])}, "bandit", ENV)

    def release(self):
        filename = "a-1-py3-none-any.whl"
        record = {"name": "a", "version": "1", "filename": filename, "sha256": "a" * 64, "bytes": 123}
        release = {"info": {"name": "a", "version": "1"}, "urls": [
            {"filename": filename, "sha256": "a" * 64, "size": 123, "digests": {"sha256": "a" * 64},
             "packagetype": "bdist_wheel", "yanked": False,
             "url": "https://files.pythonhosted.org/packages/ab/" + filename}]}
        return record, release

    def test_exact_pypi_wheel_matches(self):
        record, release = self.release()
        self.assertTrue(verify_release(record, release).endswith(record["filename"]))

    def test_wrong_digest_yanked_or_origin_refused(self):
        for key, value in (("digests", {"sha256": "0" * 64}), ("yanked", True),
                           ("url", "https://example.invalid/a-1-py3-none-any.whl")):
            with self.subTest(key=key):
                record, release = self.release()
                release["urls"][0][key] = value
                with self.assertRaisesRegex(ValueError, "mismatch"):
                    verify_release(record, release)

    def wheel(self, directory, *, name="a", license_header="License-Expression: MIT\n",
              notice=True):
        path = Path(directory) / "a-1-py3-none-any.whl"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("a-1.dist-info/METADATA",
                             f"Metadata-Version: 2.4\nName: {name}\nVersion: 1\n"
                             f"Requires-Python: >=3.10\n{license_header}"
                             + ("License-File: LICENSE\n" if notice else "") + "\n")
            archive.writestr("a-1.dist-info/WHEEL", "Wheel-Version: 1.0\nTag: py3-none-any\n")
            if notice:
                archive.writestr("a-1.dist-info/licenses/LICENSE", "Synthetic license")
        return path

    def test_wheel_notice_recorded_not_approved(self):
        with tempfile.TemporaryDirectory() as directory:
            record = inspect_wheel(self.wheel(directory), {Tag("py3", "none", "any")}, "3.13.11")
            self.assertEqual(record["licenseEvidence"]["state"], "REVIEW_PENDING")
            self.assertEqual(len(record["licenseEvidence"]["notices"]), 1)

    def test_missing_license_evidence_stays_pending(self):
        with tempfile.TemporaryDirectory() as directory:
            record = inspect_wheel(self.wheel(directory, license_header="", notice=False),
                                   {Tag("py3", "none", "any")}, "3.13.11")
            self.assertTrue(record["licenseEvidence"]["missingDeclarationAndClassifier"])
            self.assertTrue(record["licenseEvidence"]["missingRecognizedNotice"])

    def test_mismatched_wheel_name_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "identities differ"):
                inspect_wheel(self.wheel(directory, name="b"), {Tag("py3", "none", "any")}, "3.13.11")

    def frozen(self):
        record, release = self.release()
        record.update(metadataSha256="b" * 64, url=release["urls"][0]["url"])
        return {"frozenWheels": [record], "maxWheels": 2, "maxDownloadBytes": 1024,
                "root": {"name": "a", "version": "1", "wheelSha256": record["sha256"]}}

    def test_exact_frozen_wheel_identity(self):
        policy = self.frozen()
        self.assertEqual(validate_frozen(policy, {Tag("py3", "none", "any")}),
                         {"a": policy["frozenWheels"][0]})

    def test_duplicate_frozen_identity_refused(self):
        policy = self.frozen()
        policy["frozenWheels"] *= 2
        with self.assertRaisesRegex(ValueError, "duplicate"):
            validate_frozen(policy, {Tag("py3", "none", "any")})

    def test_frozen_url_origin_refused(self):
        policy = self.frozen()
        policy["frozenWheels"][0]["url"] = "https://example.invalid/a-1-py3-none-any.whl"
        with self.assertRaisesRegex(ValueError, "identity"):
            validate_frozen(policy, {Tag("py3", "none", "any")})

    def test_frozen_root_mismatch_refused(self):
        policy = self.frozen()
        policy["root"]["wheelSha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "root differs"):
            validate_frozen(policy, {Tag("py3", "none", "any")})

    def test_frozen_byte_identity(self):
        entry = {"bytes": 3, "sha256": hashlib.sha256(b"abc").hexdigest()}
        verify_frozen_bytes(b"abc", entry)
        for data in (b"abd", b"abcd"):
            with self.assertRaisesRegex(ValueError, "bytes differ"):
                verify_frozen_bytes(data, entry)

    def test_frozen_metadata_drift_refused(self):
        entry = self.frozen()["frozenWheels"][0]
        self.assertEqual(require_frozen_record(dict(entry), {"a": entry}), entry)
        with self.assertRaisesRegex(ValueError, "metadata"):
            require_frozen_record(dict(entry, metadataSha256="0" * 64), {"a": entry})

    def test_replay_refuses_changed_release_url_before_acquisition(self):
        entry = self.frozen()["frozenWheels"][0]
        with tempfile.TemporaryDirectory() as directory, patch(
            "inventory_python_sast_closure.fetch_release", return_value={}
        ), patch("inventory_python_sast_closure.verify_release", return_value=entry["url"] + ".changed"):
            folder = Path(directory) / "closure"
            with self.assertRaisesRegex(ValueError, "URL differs"):
                download_frozen(Path(directory) / entry["filename"], folder, {"a": entry}, "a")
            self.assertEqual(list(folder.iterdir()), [])

    def test_incompatible_tag_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "Incompatible"):
                inspect_wheel(self.wheel(directory), {Tag("cp313", "cp313", "win_amd64")}, "3.13.11")


class ReleaseTransportTests(unittest.TestCase):
    def test_version_specific_request_and_bounded_read(self):
        opener = Mock()
        opener.open.return_value = io.BytesIO(b'{"info":{},"urls":[]}')
        with patch.object(closure, "build_opener", return_value=opener):
            self.assertEqual(closure.fetch_release("fixture-dep", "1"), {"info": {}, "urls": []})
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://pypi.org/pypi/fixture-dep/1/json")
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(opener.open.call_args.kwargs, {"timeout": 30})

    def test_noncanonical_project_or_version_refused_before_request(self):
        with patch.object(closure, "build_opener") as opener:
            for name, version in (("Fixture", "1"), ("fixture/other", "1"), ("fixture", "01")):
                with self.subTest(name=name, version=version), self.assertRaises(ValueError):
                    closure.fetch_release(name, version)
        opener.assert_not_called()

    def test_release_duplicate_keys_and_nonobject_refused(self):
        for raw, message in ((b'{"info":{"version":"1","version":"2"}}', "Duplicate PyPI"),
                             (b'[]', "Invalid PyPI release metadata")):
            opener = Mock()
            opener.open.return_value = io.BytesIO(raw)
            with self.subTest(raw=raw), patch.object(closure, "build_opener", return_value=opener):
                with self.assertRaisesRegex(ValueError, message):
                    closure.fetch_release("fixture", "1")

    def test_release_budget_and_redirect_refused(self):
        opener = Mock()
        opener.open.return_value = io.BytesIO(b'{"info":{}}')
        with patch.object(closure, "LIMIT", 4), patch.object(closure, "build_opener", return_value=opener):
            with self.assertRaisesRegex(ValueError, "exceeds budget"):
                closure.fetch_release("fixture", "1")
        with self.assertRaisesRegex(ValueError, "redirect"):
            closure.NoRedirect().redirect_request(None, None, 302, "", {}, "https://example.invalid/")


class FrozenReplayTests(unittest.TestCase):
    """Real Git, ZIP, metadata and receipt processing; network is synthetic.

    No candidate module is imported, installed or executed.
    """
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "repo"
        self.root.mkdir()
        self.runner = self.home / "runner"
        self.runner.mkdir()
        self.downloads = self.runner / "closure"
        self.input = self.runner / "input"
        self.input.mkdir()
        self.supported = {Tag("py3", "none", "any")}
        self.root_wheel = self.make_wheel("bandit", "1.9.4", ["fixture-dep>=1"])
        self.dependency = self.make_wheel("fixture_dep", "1", [])
        self.records = [closure.inspect_wheel(path, self.supported, "3.13.11")
                        for path in (self.root_wheel, self.dependency)]
        entries = []
        self.wheel_bytes = {}
        self.releases = {}
        for path, record in zip((self.root_wheel, self.dependency), self.records):
            url = "https://files.pythonhosted.org/packages/ab/" + path.name
            entry = {key: record[key] for key in ("name", "version", "filename", "bytes",
                                                  "sha256", "metadataSha256")}
            entry["url"] = url
            entries.append(entry)
            self.wheel_bytes[url] = path.read_bytes()
            self.releases[record["name"]] = {
                "info": {"name": record["name"], "version": record["version"]},
                "urls": [{"filename": path.name, "url": url, "size": record["bytes"],
                          "digests": {"sha256": record["sha256"]},
                          "packagetype": "bdist_wheel", "yanked": False}],
            }
        self.policy = {
            "schemaVersion": 1, "status": "FROZEN_METADATA_ONLY_NOT_APPROVED",
            "root": {"name": "bandit", "version": "1.9.4",
                     "wheelSha256": entries[0]["sha256"], "extras": []},
            "environment": {"implementation": "CPython", "pythonMajorMinor": "3.13",
                            "system": "Linux", "machine": "x86_64"},
            "index": "https://pypi.org/simple", "maxWheels": 2, "maxDownloadBytes": 1000000,
            "sourceEvidence": {"closureSha256": "c" * 64},
            "frozenWheels": entries,
        }
        self.write(closure.POLICY, self.policy)
        self.write(closure.ROOT_POLICY, {"wheel": {"sha256": entries[0]["sha256"]}})
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("add", ".")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", "synthetic frozen policy")
        self.sha = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.receipt = {
            "sourceSha": self.sha, "treeSha": self.tree, "runId": "123", "attempt": "1",
            "wheelSha256": entries[0]["sha256"], "status": "WHEEL_METADATA_INSPECTED",
            "policySha256": closure.digest(self.root / closure.ROOT_POLICY),
            "executed": False, "installed": False, "publisherLicenseBlobMatched": True,
            "licenseApproval": "NOT_EVALUATED", "declaredRequiresDist": ["fixture-dep>=1"],
        }
        self.write(closure.ROOT_RECEIPT, self.receipt)
        self.output = self.root / "artifacts/python-sast-wheel/closure.json"
        self.events = []
        self.opener = Mock()
        self.opener.open.side_effect = self.open_wheel
        for context in (
            patch.object(closure, "ROOT", self.root),
            patch.object(closure, "platform", SimpleNamespace(python_implementation=lambda: "CPython",
                         system=lambda: "Linux", machine=lambda: "x86_64")),
            patch.object(closure, "sys", SimpleNamespace(version_info=(3, 13, 11))),
            patch.object(closure, "default_environment", return_value=ENV),
            patch.object(closure, "sys_tags", return_value=list(self.supported)),
            patch.object(closure, "fetch_release", side_effect=self.fetch_release),
            patch.object(closure, "build_opener", return_value=self.opener),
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

    def make_wheel(self, name, version, requires):
        path = self.input / f"{name}-{version}-py3-none-any.whl"
        dist = f"{name}-{version}.dist-info"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr(dist + "/METADATA",
                             f"Metadata-Version: 2.4\nName: {name}\nVersion: {version}\n"
                             "Requires-Python: >=3.10\nLicense-Expression: MIT\nLicense-File: LICENSE\n"
                             + "".join(f"Requires-Dist: {requirement}\n" for requirement in requires) + "\n")
            archive.writestr(dist + "/WHEEL", "Wheel-Version: 1.0\nTag: py3-none-any\n")
            archive.writestr(dist + "/licenses/LICENSE", "Synthetic notice")
        return path

    def fetch_release(self, name, version):
        self.events.append(("metadata", name))
        self.assertEqual(self.releases[name]["info"]["version"], version)
        return self.releases[name]

    def open_wheel(self, request, timeout):
        self.assertEqual(timeout, 30)
        self.events.append(("wheel", request.full_url))
        return io.BytesIO(self.wheel_bytes[request.full_url])

    def execute(self, *, wheel=None, folder=None, output=None):
        args = ["inventory_python_sast_closure.py", "--wheel", str(wheel or self.root_wheel),
                "--download-dir", str(folder or self.downloads),
                "--output", str(output or self.output)]
        with patch.object(sys, "argv", args):
            closure.main()

    def test_exact_frozen_replay_binds_real_bytes_and_graph(self):
        self.execute()
        result = closure.load_json(self.output)
        self.assertEqual(result["status"], "CANDIDATE_WHEEL_CLOSURE_INSPECTED")
        self.assertEqual(result["sourceSha"], self.sha)
        self.assertEqual(result["treeSha"], self.tree)
        self.assertEqual(result["runId"], "123")
        self.assertEqual(result["attempt"], "1")
        self.assertEqual(result["policySha256"], closure.digest(self.root / closure.POLICY))
        self.assertEqual(result["rootReceiptSha256"], closure.digest(self.root / closure.ROOT_RECEIPT))
        self.assertEqual(result["wheelCount"], 2)
        self.assertEqual([row["name"] for row in result["wheels"]], ["bandit", "fixture-dep"])
        self.assertEqual(result["activeExtras"], {"bandit": [], "fixture-dep": []})
        self.assertEqual(len(result["edges"]), 1)
        self.assertEqual(result["edges"][0]["to"], "fixture-dep")
        self.assertEqual([kind for kind, _ in self.events], ["metadata", "metadata", "wheel"])
        self.assertEqual((self.downloads / self.dependency.name).read_bytes(), self.dependency.read_bytes())
        self.assertEqual((self.downloads / self.root_wheel.name).read_bytes(), self.root_wheel.read_bytes())
        self.assertIs(result["installed"], False)
        self.assertIs(result["executed"], False)
        self.assertEqual(result["licenseApproval"], "NOT_EVALUATED")
        self.assertEqual(result["releaseAdmission"], "NOT_EVALUATED")

    def test_dirty_policy_refused_before_acquisition(self):
        self.write(closure.POLICY, {**self.policy, "status": "APPROVED"})
        with self.assertRaisesRegex(ValueError, "Candidate policy differs"):
            self.execute()
        self.assertEqual(self.events, [])
        self.assertFalse(self.output.exists())

    def test_stale_or_nonboolean_root_receipt_refused(self):
        for key, value in (("attempt", "2"), ("sourceSha", "a" * 40),
                           ("installed", 0), ("executed", 0), ("licenseApproval", "PASS")):
            self.write(closure.ROOT_RECEIPT, {**self.receipt, key: value})
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "current-run root"):
                self.execute()
            self.assertFalse(self.output.exists())
        self.assertEqual(self.events, [])

    def test_root_wheel_byte_change_refused(self):
        self.root_wheel.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Root wheel differs"):
            self.execute()
        self.assertEqual(self.events, [])
        self.assertFalse(self.output.exists())

    def test_download_outside_runner_temp_refused(self):
        with self.assertRaises(ValueError):
            self.execute(folder=self.home / "outside")
        self.assertEqual(self.events, [])
        self.assertFalse(self.output.exists())

    def test_metadata_mismatch_prevents_any_wheel_download(self):
        self.releases["fixture-dep"]["urls"][0]["yanked"] = True
        with self.assertRaisesRegex(ValueError, "availability mismatch"):
            self.execute()
        self.assertTrue(all(kind == "metadata" for kind, _ in self.events))
        self.assertEqual(list(self.downloads.iterdir()), [])
        self.assertFalse(self.output.exists())

    def test_downloaded_dependency_bytes_must_match(self):
        entry = self.policy["frozenWheels"][1]
        self.wheel_bytes[entry["url"]] = b"changed"
        with self.assertRaisesRegex(ValueError, "Frozen wheel bytes differ"):
            self.execute()
        self.assertFalse(self.output.exists())

    def test_root_dependency_declarations_must_match_receipt(self):
        self.write(closure.ROOT_RECEIPT, {**self.receipt, "declaredRequiresDist": []})
        with self.assertRaisesRegex(ValueError, "Root dependency declarations differ"):
            self.execute()
        self.assertFalse(self.output.exists())

    def test_existing_receipt_is_never_overwritten(self):
        self.output.write_text("prior evidence", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            self.execute()
        self.assertEqual(self.output.read_text(encoding="utf-8"), "prior evidence")


if __name__ == "__main__":
    unittest.main()
