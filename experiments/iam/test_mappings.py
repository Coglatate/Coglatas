"""Independent review expectations for the Phase III consumer additions."""
import csv
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from contract_review import HANDLERS, MIGRATION, evidence, project_fields, review, sentinels
from mappings import validate
from registry import CATALOG, index

ROOT = Path(__file__).resolve().parent
FORMS = ROOT.parents[1] / "src/Coglatas.Application/Forms/SurveyManagement"


class ConsumerTests(unittest.TestCase):
    def setUp(self):
        with (ROOT / "operations.csv").open(encoding="utf8") as source:
            self.rows = list(csv.DictReader(source))
        self.by_name = {row["operation"]: row for row in self.rows}
        self.entries = index(CATALOG)

    def test_missing_and_invalid(self):
        for change in ({"scope": "tenant"}, {"delegated_keys": "project.unscoped.create"},
                       {"delegated_keys": "survey.questions.edit "},
                       {"delegated_keys": "survey.questions.edit|survey.questions.edit"},
                       {"delegated_keys": ""}, {"delegated_keys": "dynamic key parameter"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                validate(self.entries, [dict(row, **change) if row["operation"] == "survey.versions.list"
                                        else row for row in self.rows])
        with self.assertRaises(ValueError):
            validate(self.entries, self.rows + self.rows[:1])
        with self.assertRaises(ValueError):
            validate(self.entries, [r for r in self.rows if r["operation"] != "grant.issue"])

    def test_non_grant_reads(self):
        for name in ("project.history.list", "project.readers.current",
                     "task.creation.projects", "project.list.search"):
            others = [row for row in self.rows if row["operation"] != name]
            with self.assertRaises(ValueError):
                validate(self.entries, others)
            for mutation in ({"scope": "tenant"}, {"delegated_keys": "project.create"},
                             {"disclosure": " "}, {"conditions": ""}, {"evidence": "unknown"}):
                with self.subTest(name=name, mutation=mutation), self.assertRaises(ValueError):
                    validate(self.entries, others + [dict(self.by_name[name], **mutation)])

    def test_consumers(self):
        refs, dynamic = validate(self.entries, self.rows)
        self.assertEqual(["grant.issue"], dynamic)
        self.assertEqual(20, len(refs))
        expected = {
            "survey.versions.list": "survey.questions.edit",
            "campaign.retention.update": "survey.retention.manage",
            "presentation.assignments.update": "presentation.assign",
            "event.history.invitations": "feedback.invite.approve",
            "event.history.moderation": "feedback.read.managed|feedback.moderate",
            "event.history.voids": "feedback.read.managed|feedback.submission.void",
        }
        for action in ("view", "review", "approve", "export"):
            expected["audit.access." + action] = "audit." + action
        for mode in ("aggregate", "detail"):
            expected["event.history." + mode] = "feedback.read.managed|feedback.export." + mode
            expected["survey.results.export." + mode] = "feedback.export." + mode
        for name, keys in expected.items():
            self.assertEqual(keys, self.by_name[name]["delegated_keys"], name)

    def test_dynamic_export_source_boundary(self):
        source = (FORMS / "AqWorkspaceSurveyResultsService.cs").read_text(encoding="utf-8-sig")
        self.assertIn('mode is not ("aggregate" or "detail")', source)
        self.assertIn('"feedback.export." + mode', source)
        history = (FORMS / "AqEventLifecycle.cs").read_text(encoding="utf-8-sig")
        for mode in ("aggregate", "detail"):
            self.assertIn(f'"feedback.export.{mode}"', history)

    def test_coverage_and_role_confinement(self):
        report = review(self.entries, self.rows)
        self.assertEqual("not-verified", report["openApiInventory"])
        self.assertEqual(36, len(report["coverage"]))
        self.assertEqual(32, len(report["unjoinedOperations"]))
        self.assertEqual(21, len(report["unjoinedSentinels"]))
        self.assertEqual({"workspace.create", "task.create", "project.create", "project.create-options"},
                         report["routes"].keys())
        self.assertEqual({"workspace": ["project.create", "project.visibility.manage"],
                          "boundGroup": ["project.create"]},
                         {row["assignment"]: row["contributes"] for row in report["expectedProjectContributions"]})
        self.assertCountEqual([(scope, role) for scope in ("workspace", "boundGroup") for role in ("Owner", "Admin")],
                              [(r["assignment"], r["role"]) for r in report["expectedProjectContributions"]])
        self.assertEqual(report, review(self.entries, list(reversed(self.rows))))

    def test_missing_join_and_unsupported_contribution(self):
        for name in HANDLERS:
            with self.subTest(name=name), self.assertRaises(ValueError):
                review(self.entries, [r for r in self.rows if r["operation"] != name])
            with self.subTest(scope=name), self.assertRaises(ValueError):
                review(self.entries, [dict(r, scope="unknown") if r["operation"] == name
                                      else r for r in self.rows])
        for keys in ("project.create", "project.create|survey.manage"):
            with self.subTest(keys=keys), self.assertRaisesRegex(ValueError, "contribution"):
                review(self.entries, [dict(r, delegated_keys=keys) if r["operation"] == "project.create"
                                      else r for r in self.rows])

    def test_source_alarms(self):
        def mutate(token):
            return lambda path: (ROOT.parents[1] / path).read_text(encoding="utf-8-sig").replace(token, "Changed")

        rows = json.loads((MIGRATION / "p0-operation-inventory.json").read_text())["operations"]
        with self.assertRaises(ValueError):
            sentinels(rows + [rows[0]])
        endpoint = sentinels(rows)["project.create"]
        for token in ("[Authorize]", "CreateAsync", "Idempotency-Key", "UiDetail", "ProjectCreated"):
            with self.subTest(token=token), self.assertRaises(ValueError):
                evidence(endpoint, HANDLERS[endpoint["id"]], mutate(token))
        for token in ("canCreateUngrouped", "AllowedVisibilities", "ownerUserId"):
            with self.subTest(token=token), self.assertRaises(ValueError):
                project_fields(mutate(token))

    def test_synthetic_openapi_join(self):
        rows = json.loads((MIGRATION / "p0-operation-inventory.json").read_text())["operations"]
        paths = {}
        for row in rows:
            paths.setdefault(row["path"], {})[row["method"]] = {
                "security": [] if row["anonymous"] else [{"CookieAuth": []}], "operationId": row["id"]}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "synthetic.json"
            document = {"openapi": "3.1.0", "paths": paths, "components": {"securitySchemes": {
                "CookieAuth": {"type": "apiKey", "name": ".Coglatas.Auth", "in": "cookie"}}}}
            path.write_text(json.dumps(document))
            result = review(self.entries, self.rows, path)
            self.assertEqual("project.create", result["routes"]["project.create"]["operationId"])
            self.assertEqual("checked", result["openApiInventory"])
            from verify_av_mig_contract_boundary_base import BoundaryViolation
            paths["/api/workspaces/{workspaceId}/projects"]["post"]["security"] = []
            path.write_text(json.dumps(document))
            with self.assertRaises(BoundaryViolation):
                review(self.entries, self.rows, path)

    def test_consumer_bundle_comparison(self):
        command = [sys.executable, "-B", str(ROOT / "bindings.py")]
        output = subprocess.check_output(command)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "consumer.json"
            path.write_bytes(output)
            command += ["--check", str(path)]
            self.assertEqual(output, subprocess.check_output(command))
            bundle = json.loads(output)
            bundle["review"]["expectedProjectContributions"][-1]["contributes"].append("project.visibility.manage")
            path.write_text(json.dumps(bundle))
            result = subprocess.run(command, capture_output=True)
            self.assertNotEqual(0, result.returncode)
            self.assertIn(b"review consumer bundle drift", result.stderr)


if __name__ == "__main__":
    unittest.main()
