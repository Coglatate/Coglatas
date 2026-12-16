"""Exercise the real Azure candidate gate with synthetic GitHub API responses."""
import json
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SHA = "a" * 40
REPO = "Coglatate/Coglatas"
GATE = Path(__file__).with_name("check-candidate.sh")
GATE_NAME = "Main release admission"
spec = importlib.util.spec_from_file_location("queue_evidence", GATE.with_name("check-queue-evidence.py"))
queue = importlib.util.module_from_spec(spec)
spec.loader.exec_module(queue)
COMMUNITY = "Qodana Community from main artifacts / Qodana Community / .NET"
CLOUD = "Qodana Cloud from main artifacts"

class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.run = dict(id=123, head_sha=SHA, head_branch="main", head_repository={"full_name": REPO},
                        event="push", status="completed", run_attempt=1,
                        path=".github/workflows/main-build-artifacts.yml", conclusion="failure")
        self.jobs = [dict(id=i, name=name, status="completed", conclusion="success")
                     for i, name in enumerate([GATE_NAME, COMMUNITY, CLOUD], 1)]
        self.jobs[-1]["conclusion"] = "failure"

    def check(self, expected, *, opted_in=True, current=SHA, pages=None, queue_valid=True):
        if pages is None:
            pages = [{"total_count": len(self.jobs), "jobs": self.jobs}]
        queue_runs = [dict(id=1000+i, run_attempt=1, head_sha=SHA, event="merge_group", path=path, status="completed", conclusion="success", head_repository={"full_name": REPO, "id": queue.REPO_ID}, repository={"id": queue.REPO_ID}, head_branch="gh-readonly-queue/main/pr-123-base") for i, path in enumerate(queue.WORKFLOWS)]
        queue_jobs = {str(run["id"]): [dict(id=2000+i, name=name, status="completed", conclusion="success", head_sha=SHA, run_id=run["id"], run_attempt=1) for i, name in enumerate(sorted(queue.WORKFLOWS[run["path"]]))] for run in queue_runs}
        if not queue_valid:
            queue_runs[0]["conclusion"] = "failure"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "gh").write_text("""#!/usr/bin/env python3
import json, os, sys
args = " ".join(sys.argv)
if "/git/ref/heads/main" in args:
    current = os.environ["MOCK_CURRENT"]
    print(current if "--jq" in args else json.dumps({"object": {"sha": current}}))
elif "/actions/runs/123/attempts/1/jobs?" in args and "--paginate" in args and "--slurp" in args:
    print(os.environ["MOCK_PAGES"])
elif "/actions/runs/123" in args and "/jobs" not in args:
    print(os.environ["MOCK_RUN"])
elif "/actions/runs?" in args:
    runs = json.loads(os.environ["MOCK_QUEUE_RUNS"])
    print(json.dumps({"total_count": len(runs), "workflow_runs": runs}))
elif "/actions/runs/" in args:
    tail = args.split("/actions/runs/", 1)[1].split(" ", 1)[0]
    run_id = tail.split("/", 1)[0]
    if "/attempts/" in tail:
        jobs = json.loads(os.environ["MOCK_QUEUE_JOBS"])[run_id]
        print(json.dumps({"total_count": len(jobs), "jobs": jobs}))
    else:
        print(json.dumps(next(r for r in json.loads(os.environ["MOCK_QUEUE_RUNS"]) if str(r["id"]) == run_id)))
else:
    sys.exit(1)
""")
            (root / "gh").chmod(0o755)
            env = dict(os.environ, PATH=f"{directory}:{os.environ['PATH']}", GITHUB_REPOSITORY=REPO,
                       CANDIDATE_SHA=SHA, SOURCE_RUN="123", SOURCE_ATTEMPT="1",
                       AQ_AZURE_CD_TEST_ONLY="true" if opted_in else "",
                       MOCK_CURRENT=current, MOCK_RUN=json.dumps(self.run), MOCK_PAGES=json.dumps(pages),
                       MOCK_QUEUE_RUNS=json.dumps(queue_runs), MOCK_QUEUE_JOBS=json.dumps(queue_jobs))
            p = subprocess.run(["bash", str(GATE)], env=env, capture_output=True, text=True)
            self.assertEqual(p.returncode == 0, expected, p.stdout + p.stderr)

    def test_queue_failure_blocks_even_successful_main(self):
        self.run["conclusion"] = "success"
        self.check(False, queue_valid=False)

    def test_qodana_failure_does_not_block_release(self):
        self.check(True, opted_in=False)
        self.jobs[-2]["conclusion"] = "failure"
        self.check(True, opted_in=False)

    def test_advisory_still_running(self):
        self.run.update(status="in_progress", conclusion=None)
        self.jobs[-1].update(status="in_progress", conclusion=None)
        self.check(True, opted_in=False)

    def test_gate_failure_skipped_or_missing(self):
        for conclusion in ("failure", "skipped", "cancelled", None):
            self.jobs[0]["conclusion"] = conclusion
            self.check(False)
        self.jobs.pop(0)
        self.check(False)

    def test_gate_pending_or_duplicate(self):
        self.jobs[0].update(status="in_progress", conclusion=None)
        self.check(False)
        self.jobs[0].update(status="completed", conclusion="success")
        self.jobs.append(dict(self.jobs[0], id=99))
        self.check(False)

    def test_workflow_success_is_not_a_substitute_for_gate(self):
        self.run["conclusion"] = "success"
        self.jobs[0]["conclusion"] = "failure"
        self.check(False)

    def test_paginated_complete_and_incomplete(self):
        n = len(self.jobs)
        self.check(True, pages=[{"total_count": n, "jobs": self.jobs[:1]},
                                {"total_count": n, "jobs": self.jobs[1:]}])
        self.check(False, pages=[{"total_count": n, "jobs": self.jobs[:1]}])
        self.check(False, pages=[{"total_count": n, "jobs": self.jobs[:-1] + [self.jobs[0]]}])

    def test_identity_and_status(self):
        self.check(False, current="b" * 40)
        for key, value in [("run_attempt", 2), ("id", 999), ("head_sha", "b" * 40),
                           ("status", "queued"), ("event", "pull_request"),
                           ("path", ".github/workflows/untrusted.yml"),
                           ("head_repository", {"full_name": "other/repo"}),
                           ("conclusion", "cancelled")]:
            with self.subTest(key=key):
                old = self.run[key]
                self.run[key] = value
                self.check(False)
                self.run[key] = old

class DeliveryArtifactContractTests(unittest.TestCase):
    def test_producer_artifacts_are_separated_and_compressed(self):
        root = Path(__file__).resolve().parents[2]
        main = (root / '.github/workflows/main-build-artifacts.yml').read_text()
        package = main.split('      - name: Package .NET producer artifact\n', 1)[1].split('\n      - name:', 1)[0]
        self.assertNotIn('backend-publish.tar', package)
        for step, artifact in [('Upload .NET producer artifact', 'main-dotnet-build'),
                               ('Upload backend publish artifact', 'main-backend-publish'),
                               ('Upload frontend producer artifact', 'main-frontend-build'),
                               ('Upload combined main build artifact', 'main-build-artifacts')]:
            with self.subTest(step=step):
                upload = main.split('      - name: ' + step + '\n', 1)[1].split('\n      - name:', 1)[0]
                self.assertIn('name: ' + artifact, upload)
                self.assertIn('compression-level: 3', upload)
        self.assertIn('[[ "$publish_sha" == "$expected" ]]', main)
        self.assertIn('tar -xf "$RUNNER_TEMP/main-backend-publish/backend-publish.tar"', main)
        self.assertIn('tar -xOf "$out/dotnet-release-build.tar" artifacts/ci/dotnet-build-sha', main)
        sbom = (root / '.github/workflows/sbom-image-security.yml').read_text()
        self.assertIn('name: main-runtime-delivery', sbom)
        self.assertIn('"$GITHUB_WORKSPACE" --image-only', sbom)
        self.assertIn('if: inputs.reuse_main_artifacts != true', sbom)

    def test_pr_artifact_compression_keeps_existing_transport_names(self):
        root = Path(__file__).resolve().parents[2]
        ci = (root / '.github/workflows/ci.yml').read_text()
        for artifact in ('dotnet-release-build', 'security-openapi-build',
                         'pr-functional-runtime', 'frontend-build-artifacts'):
            with self.subTest(artifact=artifact):
                upload = next(step for step in ci.split('\n      - name:')
                              if 'actions/upload-artifact@' in step and '\n          name: ' + artifact + '\n' in step)
                level = 0 if artifact == 'dotnet-release-build' else 3
                self.assertIn(f'compression-level: {level}', upload)
                self.assertIn('if-no-files-found: error', upload)

    def test_delivery_artifact_contains_only_runtime_and_identity(self):
        root = Path(__file__).resolve().parents[2]
        main = (root / ".github/workflows/main-build-artifacts.yml").read_text()
        upload = main.split("      - name: Upload minimal deployment artifact\n", 1)[1].split("\n      - name:", 1)[0]
        self.assertIn("name: main-runtime-delivery", upload)
        paths = upload.split("          path: |\n", 1)[1].split("          if-no-files-found:", 1)[0]
        self.assertEqual(sorted(line.strip().rsplit("/", 1)[-1] for line in paths.splitlines()),
                         sorted(["source-sha", "dotnet-build-sha", "runtime-image-name", "runtime-image-id", "runtime-image.tar.gz"]))
        self.assertIn("if-no-files-found: error", upload)
        cd = (root / ".github/workflows/aq-azure-cd.yml").read_text()
        download = cd.split("      - name: Download admitted runtime from exact Main CI run\n", 1)[1].split("\n      - name:", 1)[0]
        self.assertIn("name: main-runtime-delivery", download)
        self.assertIn("run-id: ${{ needs.gate.outputs.run_id }}", download)
        self.assertIn("github-token: ${{ github.token }}", download)
        self.assertIn('test -s "$artifact/runtime-image.tar.gz"', cd)

if __name__ == "__main__":
    unittest.main()

