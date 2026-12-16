#!/usr/bin/env python3
"""Find exact successful merge-queue evidence for the deployed Main SHA.

A squash merge can preserve the queue SHA (observed on this repository).
For now fail closed on different SHAs: tree-only equivalence requires
separate review of base, queue membership and producer provenance.
"""
import json
import os
import re
import subprocess

REPO = "Coglatate/Coglatas"
WORKFLOWS = {
    ".github/workflows/ci.yml": {"build-test", "frontend-test", "security-scan", "functional-fast", "Queue Full Functional domains / functional-full", "PR same-document actor replacement"},
    ".github/workflows/publication-readiness.yml": {"publication-readiness"},
    ".github/workflows/performance-api.yml": {"performance-fast"},
}

def api(path):
    return json.loads(subprocess.check_output(["gh", "api", path], text=True))

def valid_run(run, sha, path):
    return (run.get("head_sha") == sha and run.get("event") == "merge_group"
            and run.get("path") == path and run.get("status") == "completed"
            and run.get("conclusion") == "success"
            and run.get("head_repository", {}).get("full_name") == REPO
            and re.fullmatch(r"gh-readonly-queue/main/.+", run.get("head_branch") or "") is not None
            and type(run.get("id")) is int and run["id"] > 0
            and type(run.get("run_attempt")) is int and run["run_attempt"] > 0)

def validate_jobs(jobs, required):
    for name in required:
        matches = [j for j in jobs if j.get("name") == name]
        if len(matches) != 1 or matches[0].get("status") != "completed" or matches[0].get("conclusion") != "success":
            raise ValueError("Missing successful queue job: " + name)

def pages(path, key):
    result = []
    ids = set()
    total = None
    for page in range(1, 101):
        obj = api(path + "&page=" + str(page))
        batch = obj[key]
        if type(obj["total_count"]) is not int or obj["total_count"] < 0:
            raise ValueError("Invalid total")
        if total is None:
            total = obj["total_count"]
        if total != obj["total_count"]:
            raise ValueError("Pagination changed")
        for item in batch:
            ident = item["id"]
            if type(ident) is not int or ident <= 0 or ident in ids:
                raise ValueError("Duplicate/invalid identity")
            ids.add(ident)
            result.append(item)
        if len(result) == total:
            return result
        if not batch or len(result) > total:
            break
    raise ValueError("Incomplete API evidence")

def main():
    sha = os.environ["CANDIDATE_SHA"]
    if os.environ.get("GITHUB_REPOSITORY") != REPO or not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("Invalid candidate")
    if api(f"repos/{REPO}/git/ref/heads/main")["object"]["sha"] != sha:
        raise ValueError("Superseded candidate")
    runs = pages(f"repos/{REPO}/actions/runs?event=merge_group&head_sha={sha}&per_page=100", "workflow_runs")
    evidence = {}
    branches = set()
    for path, required in WORKFLOWS.items():
        matches = [r for r in runs if r.get("path") == path]
        if len(matches) != 1 or not valid_run(matches[0], sha, path):
            raise ValueError("No unique successful queue run: " + path)
        run = matches[0]
        run_id, attempt = run["id"], run["run_attempt"]
        jobs = pages(f"repos/{REPO}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100", "jobs")
        validate_jobs(jobs, required)
        current = api(f"repos/{REPO}/actions/runs/{run_id}")
        if not valid_run(current, sha, path) or current["run_attempt"] != attempt or current["id"] != run_id:
            raise ValueError("Queue run changed")
        branches.add(run["head_branch"])
        evidence[path] = {"id": run_id, "attempt": attempt}
    if len(branches) != 1 or api(f"repos/{REPO}/git/ref/heads/main")["object"]["sha"] != sha:
        raise ValueError("Queue identity or Main changed")
    print(json.dumps({"sha": sha, "runs": evidence}, sort_keys=True))

if __name__ == "__main__":
    main()
