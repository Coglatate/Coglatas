"""Synthetic OpenGrep controls. The optional engine must be checksum verified first."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from verify_opengrep import ENGINE, RULES, validate, verify_revision


class ScanControls(unittest.TestCase):
    def setUp(self):
        self.paths = ["src/a.cs", "frontend/src/b.ts", "frontend/public/c.js"]
        self.native = {"version": ENGINE, "errors": [], "skipped_rules": [],
                       "paths": {"scanned": list(self.paths)}, "results": []}
        self.run = {"tool": {"driver": {"name": "Opengrep", "semanticVersion": ENGINE,
                                        "rules": [{"id": "demo"}]}},
                    "invocations": [{"executionSuccessful": True, "toolExecutionNotifications": []}],
                    "results": []}
        self.sarif = {"version": "2.1.0", "runs": [self.run]}

    def check(self):
        return validate(self.native, self.sarif, set(self.paths), expected_rules=1)

    def test_clean(self):
        self.assertEqual([], self.check()["runs"][0]["results"])

    def test_failures_are_not_clean(self):
        for key, value in (("errors", [{"type": "Timeout"}]), ("skipped_rules", ["demo"]),
                           ("paths", {"scanned": ["unsupported.unknown"]}),
                           ("paths", {"scanned": self.paths[1:]}), ("version", "0")):
            with self.subTest(key=key):
                previous = self.native[key]
                self.native[key] = value
                self.assertRaises(ValueError, self.check)
                self.native[key] = previous
        self.run["invocations"][0]["executionSuccessful"] = False
        self.assertRaises(ValueError, self.check)
        self.run["invocations"][0]["executionSuccessful"] = True
        self.run["tool"]["driver"]["rules"] = []
        self.assertRaises(ValueError, self.check)

    def test_wrong_revision(self):
        verify_revision("a" * 40, "a" * 40, RULES)
        self.assertRaises(ValueError, verify_revision, "a" * 40, "b" * 40, RULES)
        self.assertRaises(ValueError, verify_revision, "a" * 40, "a" * 40, "c" * 40)

    def test_finding_integrity(self):
        fingerprint = "1" * 128 + "_0"
        row = {"check_id": "demo", "path": self.paths[0], "start": {"line": 1, "col": 2},
               "end": {"line": 1, "col": 3}, "extra": {"is_ignored": False, "fingerprint": fingerprint}}
        region = {"startLine": 1, "startColumn": 2, "endLine": 1, "endColumn": 3,
                  "snippet": {"text": "PRIVATE"}}
        finding = {"fingerprints": {"matchBasedId/v1": fingerprint}, "ruleId": "demo",
                   "message": {"text": "PRIVATE"},
                   "locations": [{"physicalLocation": {
                       "artifactLocation": {"uri": self.paths[0]}, "region": region}}]}
        self.native["results"].append(row)
        self.assertRaises(ValueError, self.check)
        self.run["results"].append(finding)
        self.assertNotIn("PRIVATE", json.dumps(self.check()))
        row["extra"]["is_ignored"] = True
        self.assertRaises(ValueError, self.check)
        finding["suppressions"] = [{"kind": "inSource"}]
        self.assertTrue(self.check()["runs"][0]["results"][0]["suppressions"])
        region["startLine"] = 4
        self.assertRaises(ValueError, self.check)
        region["startLine"] = 1
        self.native["results"].append(row)
        self.assertRaises(ValueError, self.check)
        self.native["results"].pop()
        self.run["results"].append(finding)
        self.assertRaises(ValueError, self.check)

    @unittest.skipUnless(os.environ.get("OPENGREP_BINARY"), "requires pinned engine")
    def test_pinned_engine(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "marker.cs").write_text(
                'class Marker { static void Run() {\nConsole.WriteLine("match");\n'
                'Console.WriteLine("different");\n} }\n', encoding="utf-8")
            config = root / "rule.yml"
            config.write_text("rules:\n  - id: marker\n    languages: [csharp]\n"
                              '    message: Synthetic\n    severity: INFO\n'
                              '    pattern: Console.WriteLine("match");\n', encoding="utf-8")
            command = [os.environ["OPENGREP_BINARY"], "scan", "--strict", "--config", "rule.yml",
                       "--sarif", "--output", "test.sarif", "--json-output", "test.json", "marker.cs"]

            def execute():
                return subprocess.run(command, cwd=root, capture_output=True, timeout=60, check=False).returncode

            self.assertEqual(0, execute())
            report = json.loads((root / "test.json").read_bytes())
            self.assertEqual([2], [row["start"]["line"] for row in report["results"]])
            self.assertEqual(ENGINE, report["version"])
            config.write_text("rules: [", encoding="utf-8")
            self.assertNotEqual(0, execute())
            config.unlink()
            self.assertNotEqual(0, execute())


if __name__ == "__main__":
    unittest.main()
