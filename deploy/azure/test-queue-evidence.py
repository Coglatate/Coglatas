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
                 head_repository={"full_name": gate.REPO, "id": gate.REPO_ID}, repository={"id": gate.REPO_ID},
                 head_branch="gh-readonly-queue/main/pr-123-" + "b" * 40)
            for i, path in enumerate(gate.WORKFLOWS, 1)
        ]
        self.jobs = {
            run["id"]: [dict(id=i, name=name, status="completed", conclusion="success", head_sha=SHA, run_id=run["id"], run_attempt=1)
                        for i, name in enumerate(sorted(gate.WORKFLOWS[run["path"]]), 1)]
            for run in self.runs
        }
        self.current = SHA
        self.queue_sha = "c" * 40
        self.tree = "d" * 40
        self.parent = "b" * 40
        self.alternate = False
        self.queue_tree = self.tree
        self.queue_parent = self.parent
        self.pr = {"number": 123, "merged": True, "state": "closed", "merge_commit_sha": SHA,
                   "base": {"ref": "main", "repo": {"id": gate.REPO_ID}}, "merged_at": "2026-12-16T09:33:11Z"}

    def api(self, path):
        if path.endswith("/git/ref/heads/main"):
            return {"object": {"sha": self.current}}
        if "/git/commits/" in path:
            sha = path.rsplit("/", 1)[1]
            return {"sha": sha, "tree": {"sha": self.tree if sha == SHA else self.queue_tree},
                    "parents": [{"sha": self.parent if sha == SHA else self.queue_parent}]}
        if "/commits/" in path and "/pulls?" in path:
            return [{"number": 123}]
        if path.endswith("/pulls/123"):
            return self.pr
        if "/actions/runs?" in path:
            runs = [] if self.alternate and "head_sha=" in path else self.runs
            return {"total_count": len(runs), "workflow_runs": runs}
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

    def enable_squash(self):
        self.alternate = True
        for run in self.runs:
            run.update(head_sha=self.queue_sha, created_at="2026-12-16T09:05:00Z",
                       updated_at="2026-12-16T09:32:00Z")
            for job in self.jobs[run["id"]]:
                job["head_sha"] = self.queue_sha

    def test_valid_single_parent_squash(self):
        self.enable_squash()
        self.execute()

    def test_squash_rejects_tree_or_parent_mismatch(self):
        self.enable_squash()
        self.queue_tree = "e" * 40
        with self.assertRaises(ValueError):
            self.execute()
        self.queue_tree = self.tree
        self.queue_parent = "e" * 40
        with self.assertRaises(ValueError):
            self.execute()

    def test_squash_rejects_unmerged_wrong_pr_or_late_run(self):
        self.enable_squash()
        self.pr["merged"] = False
        with self.assertRaises(ValueError):
            self.execute()
        self.pr["merged"] = True
        self.pr["merge_commit_sha"] = self.queue_sha
        with self.assertRaises(ValueError):
            self.execute()
        self.pr["merge_commit_sha"] = SHA
        self.runs[0]["updated_at"] = "2026-12-16T10:00:00Z"
        with self.assertRaises(ValueError):
            self.execute()

    def test_squash_rejects_wrong_queue_branch_or_job_identity(self):
        self.enable_squash()
        self.runs[0]["head_branch"] = "gh-readonly-queue/main/pr-999-" + self.parent
        with self.assertRaises(ValueError):
            self.execute()
        self.runs[0]["head_branch"] = "gh-readonly-queue/main/pr-123-" + self.parent
        self.jobs[1][0]["run_attempt"] = 2
        with self.assertRaises(ValueError):
            self.execute()

    def test_exact_failed_run_cannot_fall_back(self):
        self.runs[0]["conclusion"] = "failure"
        with patch.object(gate, "squash_candidate", side_effect=AssertionError("unexpected fallback")):
            with self.assertRaises(ValueError):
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

