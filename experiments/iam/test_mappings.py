"""Independent review expectations for the Phase III consumer additions."""
import csv
from pathlib import Path
import unittest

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


if __name__ == "__main__":
    unittest.main()
