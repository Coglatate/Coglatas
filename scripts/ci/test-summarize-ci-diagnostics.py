import json
import runpy
import tempfile
import unittest
from pathlib import Path

summarize = runpy.run_path(str(Path(__file__).with_name("summarize-ci-diagnostics.py")))["summarize"]
REVISION = "a" * 40
SOURCE = "src/Tracked.cs"


class DiagnosticsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def report(self, kind, number=1, **fields):
        return {"revision": REVISION, "runId": 1, "attempt": 1, "jobId": number,
                "step": 2, "kind": kind, "conclusion": "failure", **fields}

    def write(self, name, text):
        path = self.root / name
        path.write_text(text, encoding="utf-8")
        return str(path)

    def summarize(self, entries):
        return summarize(entries, lambda _: {SOURCE}, {"KnownRule"})

    def test_compiler_groups_matching_locations_within_attempt(self):
        path = self.write("compiler", f"{SOURCE}(3,5): error CS1002: private message")
        another_path = self.write("compiler-other", f"{SOURCE}(4,5): error CS1002: bad")
        entries = [
            self.report("compiler", path=path),
            self.report("compiler", 2, path=path),
            self.report("compiler", 3, path=another_path),
            self.report("compiler", 4, path=path, attempt=2),
        ]
        result = self.summarize(entries)
        self.assertEqual(result, self.summarize(reversed(entries)))
        groups = result["diagnostics"]
        self.assertEqual([(g["attempt"], g["line"]) for g in groups], [(1, 3), (1, 4), (2, 3)])
        self.assertEqual([o["jobId"] for o in groups[0]["occurrences"]], [1, 2])
        self.assertNotIn("private", json.dumps(result))

    def test_sarif_redacts_unknown_rules_paths_and_messages(self):
        def physical(uri, line, base="solutionDir"):
            return {"physicalLocation": {
                "artifactLocation": {"uri": uri, "uriBaseId": base}, "region": {"startLine": line},
            }}

        path = self.write("sarif", json.dumps({"runs": [{
            "tool": {"driver": {"name": "QDNETC"}},
            "originalUriBaseIds": {"solutionDir": {"uri": "file:///data/project/"}},
            "results": [
            {"ruleId": "KnownRule", "message": {"text": "private message"},
             "locations": [physical(SOURCE, 8), physical("/private/path.cs", 9)]},
            {"ruleId": "private rule", "locations": [physical(SOURCE, 10)]},
            ],
        }]}))
        result = self.summarize([self.report("sarif", path=path), self.report("sarif", 2, path=path)])
        self.assertEqual(result["reports"][0]["omittedRuleCount"], 1)
        self.assertEqual([(row["path"], row["line"], len(row["occurrences"]))
                          for row in result["diagnostics"]],
                         [(None, None, 1), (None, None, 1), (SOURCE, 8, 2)])
        self.assertNotIn("private", json.dumps(result))

    def test_test_reports_and_scanner_exit_keep_distinct_states(self):
        trx = self.write("tests.trx", """
            <TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
              <Results><UnitTestResult testName="private" outcome="NotExecuted"/></Results>
            </TestRun>""")
        junit = self.write("tests.xml", """
            <testsuites><testsuite><testcase name="private"><failure>private</failure></testcase>
            <testcase name="private"><skipped/></testcase></testsuite></testsuites>""")
        empty = self.write("empty.xml", '<testsuite tests="0"/>')
        crafted = self.write("doctype.xml", '<!DOCTYPE testsuite><testsuite/>')
        entries = [
            self.report("trx", path=trx), self.report("junit", 2, path=junit),
            self.report("junit", 3, path=empty),
            self.report("junit", 4, path=crafted),
            self.report("junit", 5, conclusion="skipped", path=junit),
            self.report("junit", 6, conclusion="cancelled"), self.report("trx", 7),
            self.report("opengrep-exit", 8, exitCode=3),
        ]
        result = self.summarize(entries)
        reports = result["reports"]
        self.assertEqual(reports[0]["counts"], {"skipped": 1})
        self.assertEqual(reports[1]["counts"], {"failed": 1, "skipped": 1})
        self.assertEqual(reports[2]["category"], "zero-discovery")
        self.assertEqual([r["evidence"] for r in reports[3:7]],
                         ["invalid", "not-applicable", "not-applicable", "missing"])
        self.assertEqual(reports[7]["category"], "incomplete-scan")
        self.assertEqual(result["diagnostics"], [])
        self.assertNotIn("private", json.dumps(result))


if __name__ == "__main__":
    unittest.main()
