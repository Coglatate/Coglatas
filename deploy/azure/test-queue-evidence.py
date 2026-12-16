"""Regression tests for merge-queue evidence admission (no network)."""
import importlib.util
import os
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("queue_evidence", Path(__file__).with_name("check-queue-evidence.py"))
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
SHA = "a" * 40

class QueueEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.runs = [
            dict(id=i, run_attempt=1, head_sha=SHA, event="merge_group",
                 path=path, status="completed", conclusion="success",
                 head_repository={"full_name": gate.REPO},
                 head_branch="gh-readonly-queue/main/pr-123-" + "b" * 40)
            for i, path in enumerate(gate.WORKFLOWS, 1)
        ]
        self.jobs = {
            run["id"]: [dict(id=i, name=name, status="completed", conclusion="success")
                        for i, name in enumerate(sorted(gate.WORKFLOWS[run["path"]]), 1)]
            for run in self.runs
        }
        self.current = SHA

    def api(self, path):
        if path.endswith("/git/ref/heads/main"):
            return {"object": {"sha": self.current}}
        if "/actions/runs?" in path:
            return {"total_count": len(self.runs), "workflow_runs": self.runs}
        if "/attempts/" in path:
            run_id = int(path.split("/actions/runs/")[1].split("/")[0])
            jobs = self.jobs[run_id]
            return {"total_count": len(jobs), "jobs": jobs}
        if "/actions/runs/" in path:
            return next(r for r in self.runs if r["id"] == int(path.rsplit("/", 1)[1]))
        raise AssertionError(path)

    def execute(self):
        with patch.dict(os.environ, {"CANDIDATE_SHA": SHA, "GITHUB_REPOSITORY": gate.REPO}), patch.object(gate, "api", side_effect=self.api):
            gate.main()

    def test_pass(self):
        self.execute()

    def test_wrong_sha(self):
        self.runs[0]["head_sha"] = "c" * 40
        with self.assertRaises(ValueError):
            self.execute()

    def test_wrong_event(self):
        self.runs[0]["event"] = "pull_request"
        with self.assertRaises(ValueError):
            self.execute()

    def test_superseded_main(self):
        self.current = "c" * 40
        with self.assertRaises(ValueError):
            self.execute()

    def test_failed_required_job(self):
        self.jobs[1][0]["conclusion"] = "failure"
        with self.assertRaises(ValueError):
            self.execute()

    def test_skipped_required_job(self):
        self.jobs[1][0]["conclusion"] = "skipped"
        with self.assertRaises(ValueError):
            self.execute()

    def test_missing_required_job(self):
        self.jobs[1].pop()
        with self.assertRaises(ValueError):
            self.execute()

    def test_duplicate_run(self):
        self.runs.append(dict(self.runs[0], id=99))
        with self.assertRaises(ValueError):
            self.execute()

    def test_different_queue_branch(self):
        self.runs[0]["head_branch"] += "-other"
        with self.assertRaises(ValueError):
            self.execute()

    def test_duplicate_pagination_identity(self):
        with patch.object(gate, "api", return_value={"total_count": 2, "jobs": [{"id": 1}]}):
            with self.assertRaises(ValueError):
                gate.pages("test?per_page=100", "jobs")

if __name__ == "__main__":
    unittest.main()
