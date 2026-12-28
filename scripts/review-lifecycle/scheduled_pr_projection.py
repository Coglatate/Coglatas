#!/usr/bin/env python3
"""Report a read-only source compatibility fingerprint for initial PR triage."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

SCHEMA = "initial-pr-scheduled-source-compatibility-v1"
ROOT = Path(__file__).resolve().parents[2]
DEPENDENCIES = (
    ".github/labels/legacy-dispositions.json",
    ".github/labels/legacy-dispositions.schema.json",
    ".github/labels/registry.json",
    ".github/labels/registry.schema.json",
    ".github/workflows/initial-pr-triage-canary.yml",
    ".github/workflows/initial-pr-triage-observation.yml",
    ".github/workflows/review-attention-reconciliation.yml",
    ".github/workflows/review-thread-canary.yml",
    "governance/workflow-trust-policy.json",
    "scripts/label-classification/apply_pr_classification.py",
    "scripts/label-classification/classify.py",
    "scripts/label-classification/pr_classification_event.py",
    "scripts/label-classification/rules.json",
    "scripts/label-registry/ownership.py",
    "scripts/label-registry/plan_sync.py",
    "scripts/label-registry/preflight_item.py",
    "scripts/label-registry/provision_minimum.py",
    "scripts/label-registry/requirements.txt",
    "scripts/label-registry/validate.py",
    "scripts/review-lifecycle/actions_initial_pr.py",
    "scripts/review-lifecycle/apply_initial_issue.py",
    "scripts/review-lifecycle/apply_initial_pr.py",
    "scripts/review-lifecycle/apply_initial_pr_canary.py",
    "scripts/review-lifecycle/initial_pr_canary_admission.py",
    "scripts/review-lifecycle/issue_triage.py",
    "scripts/review-lifecycle/lifecycle_additive_ledger.py",
    "scripts/review-lifecycle/native_review_decision.py",
    "scripts/review-lifecycle/pr_webhook_adapter.py",
    "scripts/review-lifecycle/request_attention_canary.py",
    "scripts/review-lifecycle/review_batch_item.py",
    "scripts/review-lifecycle/review_webhook_worker.py",
    "scripts/review-lifecycle/select_review_batch.py",
    "scripts/review-lifecycle/thread_attention_canary.py",
)


def project(repository, commit):
    if not isinstance(commit, str) or re.fullmatch(r"[0-9a-f]{40}", commit) is None:
        raise ValueError("an exact commit SHA is required")

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repository), *args], stderr=subprocess.PIPE)

    if git("cat-file", "-t", commit).strip() != b"commit":
        raise ValueError("the revision must be a Git commit")
    files = {}
    for path in DEPENDENCIES:
        entry = git("ls-tree", commit, "--", path).split(b"\t", 1)[0].split()
        if len(entry) != 3 or entry[0] not in (b"100644", b"100755") or entry[1] != b"blob":
            raise ValueError(f"dependency is missing or is not a regular blob: {path}")
        blob = git("cat-file", "blob", entry[2].decode("ascii"))
        files[path] = {"mode": entry[0].decode("ascii"), "sha256": hashlib.sha256(blob).hexdigest()}
    projection = {"schema": SCHEMA, "files": files}
    encoded = json.dumps(projection, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return {"commit": commit, "projectionSha256": hashlib.sha256(encoded).hexdigest(), **projection}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("commit", help="exact local Git commit SHA")
    args = parser.parse_args()
    try:
        result = project(ROOT, args.commit)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"cannot project scheduled PR compatibility: {error}\n")
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
