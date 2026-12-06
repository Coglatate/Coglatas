#!/usr/bin/env python3
"""Positive and refusal controls for evaluated SDK analyzer identity."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "sdk_probe", Path(__file__).with_name("qualify-sdk-security-analyzers.py")
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class AnalyzerIdentityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.sdk = Path(self.temp.name) / "sdk"
        self.root = self.sdk / "Sdks/Microsoft.NET.Sdk/analyzers"
        self.root.mkdir(parents=True)
        self.items = []
        for name in module.EXPECTED_ANALYZERS:
            path = self.root / name
            path.write_bytes(name.encode())
            self.items.append({"Identity": str(path), "FullPath": str(path)})

    def evaluate(self):
        return module.selected_analyzers(self.sdk, json.dumps({"Items": {"Analyzer": self.items}}))

    def test_evaluated_files_owned_by_sdk(self):
        result = self.evaluate()
        self.assertEqual(set(result), set(module.EXPECTED_ANALYZERS))
        for name, entry in result.items():
            self.assertEqual(entry["path"], f"Sdks/Microsoft.NET.Sdk/analyzers/{name}")
            self.assertEqual(len(entry["sha256"]), 64)

    def test_alternative_layout_inside_sdk(self):
        path = Path(self.items[0]["FullPath"])
        alternate = self.root / "nested" / path.name
        alternate.parent.mkdir()
        path.rename(alternate)
        self.items[0]["FullPath"] = str(alternate)
        self.assertIn("/nested/", self.evaluate()[path.name]["path"])

    def test_absent_analyzer_refused(self):
        self.items.pop()
        with self.assertRaisesRegex(ValueError, "exactly one"):
            self.evaluate()

    def test_duplicate_analyzer_refused(self):
        self.items.append(self.items[0].copy())
        with self.assertRaisesRegex(ValueError, "exactly one"):
            self.evaluate()

    def test_outside_sdk_refused(self):
        outside = Path(self.temp.name) / module.EXPECTED_ANALYZERS[0]
        outside.write_bytes(b"not SDK")
        self.items[0]["FullPath"] = str(outside)
        with self.assertRaisesRegex(ValueError, "not owned"):
            self.evaluate()

    def test_symlink_outside_sdk_refused(self):
        path = Path(self.items[0]["FullPath"])
        outside = Path(self.temp.name) / path.name
        outside.write_bytes(b"not SDK")
        path.unlink()
        path.symlink_to(outside)
        with self.assertRaisesRegex(ValueError, "not owned"):
            self.evaluate()

    def test_relative_path_refused(self):
        self.items[0]["FullPath"] = module.EXPECTED_ANALYZERS[0]
        with self.assertRaisesRegex(ValueError, "Non-absolute"):
            self.evaluate()

    def test_empty_file_refused(self):
        Path(self.items[0]["FullPath"]).write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "Empty or invalid"):
            self.evaluate()


if __name__ == "__main__":
    unittest.main()
