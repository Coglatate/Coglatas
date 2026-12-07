#!/usr/bin/env python3
"""Synthetic closure, marker, archive and origin refusal controls."""
from pathlib import Path
import tempfile
import unittest
import zipfile

from pip._vendor.packaging.tags import Tag
from inventory_python_sast_closure import inspect_wheel, verify_graph, verify_release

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

    def test_incompatible_tag_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "Incompatible"):
                inspect_wheel(self.wheel(directory), {Tag("cp313", "cp313", "win_amd64")}, "3.13.11")


if __name__ == "__main__":
    unittest.main()
