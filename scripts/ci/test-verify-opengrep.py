"""Synthetic OpenGrep controls. The optional engine must be checksum verified first."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from verify_opengrep import ENGINE, RULES, failure_counts, validate, verify_revision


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

    def test_invocation_contradictions(self):
        invocation = self.run["invocations"][0]
        for key, value in (("exitCode", 3), ("exitSignalName", "TERM"), ("exitSignalNumber", 9),
                           ("toolConfigurationNotifications", [{"level": "error"}]),
                           ("processStartFailureMessage", "failed")):
            with self.subTest(key=key):
                invocation[key] = value
                self.assertRaises(ValueError, self.check)
                del invocation[key]

    def test_failures_are_redacted(self):
        self.assertEqual({"PartialParsing": 1, "Timeout": 1, "other": 1}, failure_counts({
            "errors": [{"type": ["PartialParsing", ["PRIVATE"]]}, {"type": "Timeout"},
                       {"type": "PRIVATE"}]}))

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

    def finding(self):
        fingerprint = "1" * 128 + "_0"
        region = {"startLine": 1, "startColumn": 2, "endLine": 1, "endColumn": 3,
                  "snippet": {"text": "PRIVATE"}}
        return {"fingerprints": {"matchBasedId/v1": fingerprint}, "ruleId": "demo",
                "message": {"text": "PRIVATE"},
                "locations": [{"physicalLocation": {
                    "artifactLocation": {"uri": self.paths[0]}, "region": region}}]}

    def test_finding_integrity(self):
        finding = self.finding()
        fingerprint = finding["fingerprints"]["matchBasedId/v1"]
        region = finding["locations"][0]["physicalLocation"]["region"]
        row = {"check_id": "demo", "path": self.paths[0], "start": {"line": 1, "col": 2},
               "end": {"line": 1, "col": 3}, "extra": {"is_ignored": False, "fingerprint": fingerprint}}
        self.native["results"].append(row)
        self.assertRaises(ValueError, self.check)
        self.run["results"].append(finding)
        self.assertNotIn("PRIVATE", json.dumps(self.check()))
        self.run["tool"]["driver"]["rules"][0]["defaultConfiguration"] = {"level": "note"}
        self.assertEqual("note", self.check()["runs"][0]["results"][0]["level"])
        finding["level"] = "error"
        self.assertEqual("error", self.check()["runs"][0]["results"][0]["level"])
        finding["level"] = "private"
        self.assertRaises(ValueError, self.check)
        del finding["level"]
        region["startColumn"] = row["start"]["col"] = 4
        self.assertRaises(ValueError, self.check)
        region["startColumn"] = row["start"]["col"] = 2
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

    def test_sarif_only_finding_requires_valid_in_source_suppression(self):
        finding = self.finding()
        self.run["results"].append(finding)
        self.assertRaises(ValueError, self.check)
        for suppression in (None, [{"kind": "external"}], [{"kind": "inSource", "status": "rejected"}]):
            with self.subTest(suppression=suppression):
                finding["suppressions"] = suppression
                self.assertRaises(ValueError, self.check)

        finding["suppressions"] = [{"kind": "inSource"}]
        published, = self.check()["runs"][0]["results"]
        self.assertEqual([{"kind": "inSource"}], published["suppressions"])
        self.assertNotIn("PRIVATE", json.dumps(published))

        physical = finding["locations"][0]["physicalLocation"]
        for target, key, value in (
            (finding, "ruleId", "unknown"),
            (finding["fingerprints"], "matchBasedId/v1", "invalid"),
            (physical["artifactLocation"], "uri", "src/untracked.cs"),
            (physical["region"], "startLine", 0),
            (physical["region"], "startLine", True),
            (physical["region"], "startColumn", 4),
        ):
            with self.subTest(field=key, value=value):
                prior = target[key]
                target[key] = value
                self.assertRaises(ValueError, self.check)
                target[key] = prior
        self.run["results"].append(finding)
        self.assertRaises(ValueError, self.check)

    @unittest.skipUnless(os.environ.get("OPENGREP_BINARY"), "requires pinned engine")
    def test_pinned_engine(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            marker = ('class Marker { static void Run() {\nConsole.WriteLine("match");\n'
                      'Console.WriteLine("different");\n} }\n')
            source_path = "src/marker.cs"
            fixture = {
                source_path: marker,
                "frontend/src/control.ts": "const marker: number = 1;\n",
                "frontend/public/control.js": "const marker = 1;\n",
            }
            for path, content in fixture.items():
                target = root / path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content, encoding="utf-8")
            subprocess.run(["git", "init", "--quiet"], cwd=root, capture_output=True, timeout=30, check=True)
            subprocess.run(["git", "add", "--", *fixture], cwd=root, capture_output=True, timeout=30, check=True)
            tracked = set(subprocess.check_output(["git", "ls-files", "-z"], cwd=root, text=True,
                                                 timeout=30).rstrip("\0").split("\0"))
            config = root / "rule.yml"
            config.write_text("rules:\n  - id: marker\n    languages: [csharp]\n"
                              '    message: Synthetic\n    severity: INFO\n'
                              '    pattern: Console.WriteLine("match");\n'
                              '  - id: web-marker\n    languages: [javascript, typescript]\n'
                              '    message: Synthetic\n    severity: INFO\n'
                              '    pattern: console.log("match");\n', encoding="utf-8")
            command = [os.environ["OPENGREP_BINARY"], "scan", "--strict", "--config", "rule.yml",
                       "--sarif", "--output", "test.sarif", "--json-output", "test.json", *fixture]

            def execute():
                return subprocess.run(command, cwd=root, capture_output=True, timeout=60, check=False).returncode

            self.assertEqual(0, execute())
            report = json.loads((root / "test.json").read_bytes())
            self.assertEqual([2], [row["start"]["line"] for row in report["results"]])
            self.assertEqual(ENGINE, report["version"])
            self.assertEqual("INFO", report["results"][0]["extra"]["severity"])
            self.assertIs(False, report["results"][0]["extra"]["is_ignored"])
            run, = json.loads((root / "test.sarif").read_bytes())["runs"]
            rule, = (rule for rule in run["tool"]["driver"]["rules"] if rule["id"] == "marker")
            self.assertEqual("note", rule["defaultConfiguration"]["level"])
            self.assertEqual(report["results"][0]["extra"]["fingerprint"],
                             run["results"][0]["fingerprints"]["matchBasedId/v1"])
            suppressed_source = marker.replace('Console.WriteLine("match");',
                                               'Console.WriteLine("match"); // nosemgrep: marker')
            (root / source_path).write_text(suppressed_source, encoding="utf-8")
            self.assertEqual(0, execute())
            report = json.loads((root / "test.json").read_bytes())
            self.assertEqual([], report["results"])
            sarif = json.loads((root / "test.sarif").read_bytes())
            run, = sarif["runs"]
            finding, = run["results"]
            self.assertEqual([{"kind": "inSource"}], finding["suppressions"])
            self.assertEqual(2, finding["locations"][0]["physicalLocation"]["region"]["startLine"])
            with self.subTest("Linux native output validation"):
                if os.name == "nt":
                    self.skipTest("the Windows engine emits native separators outside the Linux publication contract")
                publication = validate(report, sarif, tracked, expected_rules=2)
                published, = publication["runs"][0]["results"]
                self.assertEqual([{"kind": "inSource"}], published["suppressions"])
                self.assertEqual(source_path, published["locations"][0]["physicalLocation"]["artifactLocation"]["uri"])
                self.assertEqual(finding["fingerprints"]["matchBasedId/v1"],
                                 published["fingerprints"]["matchBasedId/v1"])
            config.write_text("rules: [", encoding="utf-8")
            self.assertNotEqual(0, execute())
            config.unlink()
            self.assertNotEqual(0, execute())


if __name__ == "__main__":
    unittest.main()
