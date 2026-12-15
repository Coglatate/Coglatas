"""Exercise the real Azure candidate gate with synthetic GitHub API responses."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SHA = "a" * 40
REPO = "Coglatate/Coglatas"
GATE = Path(__file__).with_name("check-candidate.sh")
REQUIRED = ["Main runtime artifact assembler", "build-test", "frontend-test",
            "security-scan", "specification-contract", "functional-fast", "functional-full"]
COMMUNITY = "Qodana Community from main artifacts / Qodana Community / .NET"
CLOUD = "Qodana Cloud from main artifacts"

class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.run = dict(head_sha=SHA, head_branch="main", head_repository={"full_name": REPO},
                        event="push", status="completed", run_attempt=1,
                        path=".github/workflows/main-build-artifacts.yml", conclusion="failure")
        self.jobs = [dict(id=i, name=name, status="completed", conclusion="success")
                     for i, name in enumerate(REQUIRED + [COMMUNITY, CLOUD], 1)]
        self.jobs[-1]["conclusion"] = "failure"

    def check(self, expected, *, opted_in=True, current=SHA, pages=None):
        if pages is None:
            pages = [{"total_count": len(self.jobs), "jobs": self.jobs}]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "gh").write_text("""#!/usr/bin/env python3
import os, sys
args = " ".join(sys.argv)
if "/git/ref/heads/main" in args:
    print(os.environ["MOCK_CURRENT"])
elif "/jobs?" in args and "--paginate" in args and "--slurp" in args:
    print(os.environ["MOCK_PAGES"])
elif "/actions/runs/123" in args and "/jobs" not in args:
    print(os.environ["MOCK_RUN"])
else:
    sys.exit(1)
""")
            (root / "gh").chmod(0o755)
            env = dict(os.environ, PATH=f"{directory}:{os.environ['PATH']}", GITHUB_REPOSITORY=REPO,
                       CANDIDATE_SHA=SHA, SOURCE_RUN="123", SOURCE_ATTEMPT="1",
                       AQ_AZURE_CD_TEST_ONLY="true" if opted_in else "",
                       MOCK_CURRENT=current, MOCK_RUN=json.dumps(self.run), MOCK_PAGES=json.dumps(pages))
            p = subprocess.run(["bash", str(GATE)], env=env, capture_output=True, text=True)
            self.assertEqual(p.returncode == 0, expected, p.stdout + p.stderr)

    def test_qodana_only(self):
        self.check(True)
        self.jobs[-2]["conclusion"] = "failure"
        self.check(True)

    def test_default_stays_strict(self):
        self.check(False, opted_in=False)
        self.run["conclusion"] = "success"
        self.check(True, opted_in=False)

    def test_other_failure_and_missing_required_job(self):
        self.jobs[3]["conclusion"] = "failure"
        self.check(False)
        self.jobs[3]["conclusion"] = "skipped"
        self.check(False)
        self.jobs.pop(3)
        self.check(False)

    def test_cancelled_and_unexpected_job(self):
        self.jobs[-1]["conclusion"] = "cancelled"
        self.check(False)
        self.jobs[-1].update(conclusion="failure", name=CLOUD + " unrelated")
        self.check(False)

    def test_paginated_complete_and_incomplete(self):
        n = len(self.jobs)
        self.check(True, pages=[{"total_count": n, "jobs": self.jobs[:4]},
                                {"total_count": n, "jobs": self.jobs[4:]}])
        self.check(False, pages=[{"total_count": n, "jobs": self.jobs[:4]}])
        self.check(False, pages=[{"total_count": n, "jobs": self.jobs[:-1] + [self.jobs[0]]}])

    def test_identity_and_status(self):
        self.check(False, current="b" * 40)
        for key, value in [("run_attempt", 2), ("head_sha", "b" * 40),
                           ("status", "in_progress"), ("event", "pull_request"),
                           ("path", ".github/workflows/untrusted.yml"),
                           ("head_repository", {"full_name": "other/repo"}),
                           ("conclusion", "cancelled")]:
            with self.subTest(key=key):
                old = self.run[key]
                self.run[key] = value
                self.check(False)
                self.run[key] = old

if __name__ == "__main__":
    unittest.main()
