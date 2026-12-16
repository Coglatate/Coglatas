#!/usr/bin/env python3
"""Find exact successful merge-queue evidence for the deployed Main SHA.

Prefer exact SHA evidence. A different single-parent squash SHA is accepted
only with identical tree and parent, the authoritative merged PR, and completed
runs from that PR's specific protected queue branch. Never use tree-only
equivalence or fall back from an unsuccessful exact candidate.
"""
import json
import os
import re
import subprocess
from datetime import datetime
from urllib.parse import quote

REPO = "Coglatate/Coglatas"
REPO_ID = 1261244608
SHA = re.compile(r"[0-9a-f]{40}")
WORKFLOWS = {
    ".github/workflows/ci.yml": {"CI preflight + route", "build-test", "frontend-test", "security-scan", "functional-fast", "Queue Full Functional domains / functional-full", "PR same-document actor replacement"},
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
            and run.get("head_repository", {}).get("id") == REPO_ID
            and run.get("repository", {}).get("id") == REPO_ID
            and re.fullmatch(r"gh-readonly-queue/main/.+", run.get("head_branch") or "") is not None
            and type(run.get("id")) is int and run["id"] > 0
            and type(run.get("run_attempt")) is int and run["run_attempt"] > 0)

def validate_jobs(jobs, required, sha, run_id, attempt):
    for name in required:
        matches = [j for j in jobs if j.get("name") == name]
        if len(matches) != 1:
            raise ValueError("Missing or duplicate queue job: " + name)
        job = matches[0]
        if (job.get("status") != "completed" or job.get("conclusion") != "success"
                or job.get("head_sha") != sha or job.get("run_id") != run_id
                or job.get("run_attempt") != attempt):
            raise ValueError("Unsuccessful or foreign queue job: " + name)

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

def timestamp(value):
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("Missing time zone")
    return result


def single_parent_commit(sha):
    obj = api(f"repos/{REPO}/git/commits/{sha}")
    parents = obj.get("parents", [])
    tree = obj.get("tree", {}).get("sha", "")
    if (obj.get("sha") != sha or not SHA.fullmatch(tree)
            or len(parents) != 1 or not SHA.fullmatch(parents[0].get("sha", ""))):
        raise ValueError("Not an authenticated single-parent commit")
    return tree, parents[0]["sha"]


def merged_pr(sha):
    # Limit fallback to exactly one associated PR, then independently read it.
    rows = api(f"repos/{REPO}/commits/{sha}/pulls?per_page=100")
    if not isinstance(rows, list) or len(rows) != 1:
        raise ValueError("Ambiguous merged PR association")
    number = rows[0].get("number")
    if type(number) is not int or number < 1:
        raise ValueError("Invalid merged PR identity")
    pr = api(f"repos/{REPO}/pulls/{number}")
    base = pr.get("base", {})
    if (pr.get("number") != number or pr.get("merged") is not True
            or pr.get("state") != "closed" or pr.get("merge_commit_sha") != sha
            or base.get("ref") != "main" or base.get("repo", {}).get("id") != REPO_ID
            or not pr.get("merged_at")):
        raise ValueError("PR not merged into authoritative Main candidate")
    return number, timestamp(pr["merged_at"])


def squash_candidate(sha):
    tree, parent = single_parent_commit(sha)
    number, merged_at = merged_pr(sha)
    branch = f"gh-readonly-queue/main/pr-{number}-{parent}"
    runs = pages(f"repos/{REPO}/actions/runs?event=merge_group&branch={quote(branch, safe='')}&per_page=100",
                 "workflow_runs")
    relevant = [r for r in runs if r.get("path") in WORKFLOWS]
    candidates = {r.get("head_sha") for r in relevant}
    if len(candidates) != 1:
        raise ValueError("Ambiguous or absent queue squash candidate")
    queue_sha = next(iter(candidates))
    if not isinstance(queue_sha, str) or not SHA.fullmatch(queue_sha) or queue_sha == sha:
        raise ValueError("Invalid alternate queue SHA")
    if single_parent_commit(queue_sha) != (tree, parent):
        raise ValueError("Queue and Main differ in tree or parent")
    for run in relevant:
        if (run.get("head_branch") != branch
                or not timestamp(run["created_at"]) <= timestamp(run["updated_at"]) <= merged_at):
            raise ValueError("Queue run is not from the verified pre-merge branch")
    return queue_sha, runs, (tree, parent, number, merged_at, branch)


def main():
    sha = os.environ["CANDIDATE_SHA"]
    if os.environ.get("GITHUB_REPOSITORY") != REPO or not SHA.fullmatch(sha):
        raise ValueError("Invalid candidate")
    if api(f"repos/{REPO}/git/ref/heads/main")["object"]["sha"] != sha:
        raise ValueError("Superseded candidate")
    runs = pages(f"repos/{REPO}/actions/runs?event=merge_group&head_sha={sha}&per_page=100", "workflow_runs")
    queue_sha = sha
    fallback = None
    # Never let an alternate successful run mask an exact failed/missing lane.
    if not any(r.get("path") in WORKFLOWS for r in runs):
        queue_sha, runs, fallback = squash_candidate(sha)
    evidence = {}
    branches = set()
    for path, required in WORKFLOWS.items():
        matches = [r for r in runs if r.get("path") == path]
        if len(matches) != 1 or not valid_run(matches[0], queue_sha, path):
            raise ValueError("No unique successful queue run: " + path)
        run = matches[0]
        run_id, attempt = run["id"], run["run_attempt"]
        jobs = pages(f"repos/{REPO}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100", "jobs")
        validate_jobs(jobs, required, queue_sha, run_id, attempt)
        current = api(f"repos/{REPO}/actions/runs/{run_id}")
        if not valid_run(current, queue_sha, path) or current["run_attempt"] != attempt or current["id"] != run_id:
            raise ValueError("Queue run changed")
        if fallback and (current["head_branch"] != fallback[4]
                         or not timestamp(current["created_at"]) <= timestamp(current["updated_at"]) <= fallback[3]):
            raise ValueError("Queue run changed after merge")
        branches.add(run["head_branch"])
        evidence[path] = {"id": run_id, "attempt": attempt}
    if fallback:
        tree, parent, number, merged_at, branch = fallback
        if (single_parent_commit(sha) != (tree, parent)
                or single_parent_commit(queue_sha) != (tree, parent)
                or merged_pr(sha) != (number, merged_at) or branches != {branch}):
            raise ValueError("Squash provenance changed")
    if len(branches) != 1 or api(f"repos/{REPO}/git/ref/heads/main")["object"]["sha"] != sha:
        raise ValueError("Queue identity or Main changed")
    print(json.dumps({"sha": sha, "queueSha": queue_sha, "binding": "single-parent-squash" if fallback else "exact-sha",
                      "runs": evidence}, sort_keys=True))

if __name__ == "__main__":
    main()
