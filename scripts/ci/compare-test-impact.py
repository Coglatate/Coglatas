"""Compare a test-only Angular shadow selection with an existing full-suite receipt."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SHA = re.compile(r"[0-9a-f]{40}")
SHA256 = re.compile(r"[0-9a-f]{64}")
FEATURE_SPEC = re.compile(r"frontend/src/app/features/[a-z0-9/_-]+\.spec\.ts")
OUTCOMES = {"passed", "failed", "skipped"}
VITEST_OUTCOMES = {"passed": "passed", "failed": "failed",
                   "skipped": "skipped", "pending": "skipped", "todo": "skipped"}
MAX_RECEIPT_BYTES = 8 * 1024 * 1024


def selected_files(changes):
    """Narrow the pilot to modifications of existing, feature-local spec files."""
    if not changes or any(status != "M" or not FEATURE_SPEC.fullmatch(path)
                          for status, path in changes):
        return None
    return {path for _, path in changes}


def read_json(path, expected_sha256=None):
    with path.open("rb") as source:
        raw = source.read(MAX_RECEIPT_BYTES + 1)
    if len(raw) > MAX_RECEIPT_BYTES:
        raise ValueError("Input exceeds the shadow comparison bound.")
    if expected_sha256 is not None and hashlib.sha256(raw).hexdigest() != expected_sha256:
        raise ValueError("Report does not match the recorded digest.")
    return json.loads(raw)


def vitest_tests(report, source_root):
    tests = []
    for suite in report["testResults"]:
        path = suite["name"].replace("\\", "/")
        if not path.startswith(source_root + "/"):
            raise ValueError("Vitest suite path is outside the recorded source root.")
        path = path[len(source_root) + 1:]
        assertions = suite["assertionResults"]
        # Suite setup or import errors can fail a file without a failing test ID.
        if suite["status"] == "failed" and not any(row["status"] == "failed" for row in assertions):
            return None
        # JSON reporter names can repeat within a file. Use the position in this
        # report, since the comparison uses one inventory for both populations.
        for index, row in enumerate(assertions):
            tests.append({"file": path, "id": str(index), "outcome": VITEST_OUTCOMES[row["status"]]})
    total = report["numTotalTests"]
    if type(total) is not int or total != len(tests):
        return None
    return tests


def compare(head, changes, receipt):
    selection = selected_files(changes)
    result = {
        "schemaVersion": 1,
        "mode": "shadow",
        "revision": head,
        "selection": "full" if selection is None else "feature-specs",
        "selectedFiles": sorted(selection or ()),
        "comparison": "unavailable",
        "observedMissedFailures": None,
    }
    if receipt is None or receipt.get("revision") != head or receipt.get("complete") is not True:
        return result
    attempt = receipt.get("attempt")
    if type(attempt) is not int or attempt <= 0:
        raise ValueError("Invalid full-suite attempt.")
    producer = receipt.get("producer", "github-actions")
    if producer == "local" and SHA256.fullmatch(receipt.get("reportSha256", "")):
        identity = {"reportSha256": receipt["reportSha256"]}
    elif producer == "github-actions" and type(receipt.get("runId")) is int and receipt["runId"] > 0:
        identity = {"runId": receipt["runId"]}
    else:
        raise ValueError("Invalid full-suite run identity.")
    result.update(identity, producer=producer, attempt=attempt)
    if attempt > 1:
        result["comparison"] = "retry-only"
        return result
    tests = receipt["tests"]
    if not isinstance(tests, list):
        raise ValueError("Invalid full-suite test inventory.")
    observed = set()
    executed_files = set()
    selected_count = missed_failures = skipped_count = 0
    for row in tests:
        path, test_id, outcome = row["file"], row["id"], row["outcome"]
        if (not isinstance(path, str) or not path.startswith("frontend/src/") or "\\" in path
                or any(part in ("", ".", "..") for part in path.split("/"))
                or not path.endswith(".spec.ts") or not isinstance(test_id, str) or not test_id
                or outcome not in OUTCOMES or (path, test_id) in observed):
            raise ValueError("Invalid or duplicate test observation.")
        observed.add((path, test_id))
        in_scope = selection is None or path in selection
        selected_count += in_scope
        missed_failures += not in_scope and outcome == "failed"
        skipped_count += outcome == "skipped"
        if outcome != "skipped":
            executed_files.add(path)
    result.update(fullTestCount=len(observed), selectedTestCount=selected_count, skippedTestCount=skipped_count)
    if not executed_files or (selection is not None and not selection <= executed_files):
        result["comparison"] = "incomplete-execution"
        # A documented failure outside the selection still falsifies the pilot.
        if missed_failures:
            result["observedMissedFailures"] = missed_failures
        return result
    result.update(comparison="observed", observedMissedFailures=missed_failures)
    return result


def changed_files(base, head):
    try:
        for sha in (base, head):
            if subprocess.check_output(
                ["git", "cat-file", "-t", sha], cwd=ROOT, stderr=subprocess.DEVNULL, timeout=20,
            ).strip() != b"commit":
                return []
        raw = subprocess.check_output(
            ["git", "diff", "--name-status", "--no-renames", "-z", base, head, "--"],
            cwd=ROOT, stderr=subprocess.DEVNULL, timeout=20,
        )
        fields = raw.decode("utf-8").split("\0")
        if fields.pop() != "" or len(fields) % 2:
            return []
        return list(zip(fields[::2], fields[1::2], strict=True))
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return []


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("head")
    parser.add_argument("--full-receipt", type=Path)
    args = parser.parse_args()
    if not SHA.fullmatch(args.base) or not SHA.fullmatch(args.head):
        parser.error("Use exact lowercase commit SHAs.")
    try:
        receipt = None
        if args.full_receipt:
            receipt = read_json(args.full_receipt)
            if not isinstance(receipt, dict):
                raise ValueError("Invalid full-suite receipt.")
            if receipt.get("producer") == "local":
                if "vitestReport" not in receipt or not SHA256.fullmatch(receipt.get("reportSha256", "")):
                    raise ValueError("Local receipts require a Vitest report and its exact digest.")
            if (receipt.get("revision") == args.head and receipt.get("complete") is True and receipt.get("attempt") == 1
                    and "vitestReport" in receipt):
                if "tests" in receipt:
                    raise ValueError("Only one test inventory may be provided.")
                source_root = receipt["sourceRoot"].replace("\\", "/").rstrip("/")
                if not re.fullmatch(r"(?:[A-Za-z]:)?/[^/]+(?:/[^/]+)*", source_root):
                    raise ValueError("Invalid Vitest source root.")
                report = read_json(args.full_receipt.parent / receipt["vitestReport"], receipt.get("reportSha256"))
                tests = vitest_tests(report, source_root)
                receipt.update(tests=tests, complete=tests is not None)
        result = compare(args.head, changed_files(args.base, args.head), receipt)
        print(json.dumps(result, separators=(",", ":")))
    except (OSError, AttributeError, KeyError, TypeError, ValueError, RecursionError):
        print("Unable to compare the supplied full-suite receipt.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
