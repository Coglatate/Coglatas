import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

CLI = Path(__file__).with_name("summarize-ci-diagnostics.py")
summarize = runpy.run_path(str(CLI))["summarize"]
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
        return summarize(entries, lambda _: {SOURCE: "b" * 40}, {"KnownRule"})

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
        self.assertEqual(result["schemaVersion"], 1)
        self.assertEqual(groups[0]["confidence"], "location-match")
        self.assertEqual(groups[0]["rootCause"], "unresolved")
        self.assertEqual(len({g["fingerprint"] for g in groups}), 3)
        self.assertNotIn("private", json.dumps(result))

    def test_compiler_handles_typescript_locations_and_unlocated_restore_failures(self):
        path = self.write("build", "\n".join([
            f"{SOURCE}:3:5 - error TS2322: private",
            "application.csproj : error NU1301: private registry",
            "error NETSDK1004: private path",
        ]))
        result = self.summarize([self.report("compiler", path=path), self.report("compiler", 2, path=path)])
        groups = result["diagnostics"]
        self.assertEqual([g["rule"] for g in groups], ["NETSDK1004", "NETSDK1004", "NU1301", "NU1301", "TS2322"])
        self.assertEqual([g["confidence"] for g in groups], ["step-only"] * 4 + ["location-match"])
        self.assertEqual(groups[-1]["column"], 5)
        self.assertNotIn("private", json.dumps(result))

    def test_eslint_and_postgresql_keep_reviewed_evidence_only(self):
        path = self.write("eslint.json", json.dumps([{
            "filePath": f"/private/workspace/{SOURCE}", "messages": [
                {"ruleId": "no-unused-vars", "severity": 1, "line": 3, "column": 4,
                 "message": "private"},
                {"ruleId": None, "fatal": True, "severity": 2, "line": 7},
                {"ruleId": "private-rule", "severity": 2, "line": 1},
            ],
        }]))
        result = self.summarize([
            self.report("eslint", path=path, sourceRoot="/private/workspace"),
            self.report("postgresql", 2, sqlState="23514", query="private"),
            self.report("postgresql", 3, sqlState="private"),
        ])
        reports = result["reports"]
        self.assertEqual(reports[0]["omittedRuleCount"], 1)
        self.assertEqual([row["rule"] for row in result["diagnostics"]], ["no-unused-vars", "parse-error"])
        self.assertEqual([row["path"] for row in result["diagnostics"]], [SOURCE, SOURCE])
        self.assertEqual(reports[1]["category"], "check-violation")
        self.assertEqual(reports[1]["rootCause"], "unresolved")
        self.assertEqual(reports[2]["evidence"], "unclassified")
        self.assertNotIn("private", json.dumps(result))

    def test_cross_run_similarity_requires_the_same_git_blob_and_location(self):
        path = self.write("compiler", f"{SOURCE}(3,5): error CS1002: private")
        entries = [
            self.report("compiler", path=path, runId=10),
            self.report("compiler", path=path, runId=11),
            self.report("compiler", path=path, runId=12, revision="c" * 40),
        ]
        result = summarize(entries, lambda revision: {SOURCE: revision}, set())
        fingerprints = [row["fingerprint"] for row in result["diagnostics"] if row["runId"] != 12]
        self.assertEqual(result["similarAcrossRuns"], [{
            "confidence": "same-source-location",
            "rootCause": "unresolved",
            "fingerprints": sorted(fingerprints),
        }])
        self.assertEqual(result, summarize(reversed(entries), lambda revision: {SOURCE: revision}, set()))

    def test_workspace_conflict_preserves_run_attempt_and_contract_evidence(self):
        historical = {
            "operation": "workspace-restore", "actualStatus": 409,
            "declaredStatuses": [200, 404], "workflowId": 10, "pullRequest": 3865,
            "prRelationship": "candidate", "jobConclusion": "failure",
            "message": "private request data",
        }
        admitted = {**historical, "declaredStatuses": [409, 200, 404]}
        update = {**historical, "operation": "workspace-update", "actualStatus": 200,
                  "check": "negative-request", "expectedRejectionStatuses": [400, 409],
                  "pullRequest": 3884, "prRelationship": "dependency"}
        reports = self.summarize([
            self.report("http-contract", **historical),
            self.report("http-contract", **admitted, attempt=2),
            self.report("http-contract", 2, **update),
            self.report("http-contract", 3, operation="private path", actualStatus=409, declaredStatuses=[]),
        ])["reports"]
        self.assertEqual([r.get("category") for r in reports],
                         ["undocumented-response", "unexpected-acceptance", None, "declared-response"])
        self.assertNotIn("declaredStatuses", reports[1])
        self.assertEqual(reports[0]["actualStatus"], 409)
        self.assertEqual(reports[0]["rootCause"], "unresolved")
        self.assertEqual(reports[0]["jobConclusion"], "failure")
        self.assertEqual(reports[1]["pullRequest"], 3884)
        self.assertEqual(reports[1]["prRelationship"], "dependency")
        self.assertEqual(reports[2]["evidence"], "invalid")
        self.assertEqual(reports[3]["declaredStatuses"], [200, 404, 409])
        self.assertNotIn("private", json.dumps(reports))

    def test_compact_cli_integrates_existing_qodana_guard_summary(self):
        run = {"revision": REVISION, "runId": 1, "attempt": 1, "jobs": [{
            "id": 2, "name": "Qodana Cloud from main artifacts", "conclusion": "failure",
            "steps": [{"name": "Guard Qodana findings and project model", "conclusion": "failure"}],
            "guardSummary": {
                "modelFailures": 0, "criticalFindings": 0, "criticalThreshold": 0,
                "unresolvedSymbols": 0, "unresolvedThreshold": 0,
                "unresolvedAffectedFiles": 0, "unresolvedFileThreshold": 0,
                "ruleRegressions": [{"ruleId": "UseWithExpressionToCopyRecord", "current": 1,
                                     "budget": 0, "delta": 1}],
                "path": "private",
            },
        }]}
        path = self.write("qodana.json", json.dumps([run]))
        result = subprocess.run([sys.executable, "-B", str(CLI), "--compact", "--qodana-guard", path],
                                input="[]", text=True, capture_output=True, check=True)
        self.assertEqual(len(result.stdout.splitlines()), 1)
        self.assertNotIn("private", result.stdout)
        guard = json.loads(result.stdout)["qodanaGuard"]
        self.assertEqual(guard["jobs"][0]["conclusion"], "failure")
        self.assertEqual(guard["failures"][0]["jobIds"], [2])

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
            self.report("trx", path=trx), self.report("junit", 2, path=junit, runner="vitest"),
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
        self.assertEqual(reports[1]["runner"], "vitest")
        self.assertEqual(reports[2]["category"], "zero-discovery")
        self.assertEqual([r["evidence"] for r in reports[3:7]],
                         ["invalid", "not-applicable", "not-applicable", "missing"])
        self.assertEqual(reports[7]["category"], "incomplete-scan")
        self.assertEqual(result["diagnostics"], [])
        self.assertNotIn("private", json.dumps(result))


if __name__ == "__main__":
    unittest.main()
