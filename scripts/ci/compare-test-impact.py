"""Compare a test-only Angular shadow selection with an existing full-suite receipt."""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SHA = re.compile(r"[0-9a-f]{40}")
FEATURE_SPEC = re.compile(r"frontend/src/app/features/[a-z0-9/_-]+\.spec\.ts")
OUTCOMES = {"passed", "failed", "skipped"}
MAX_RECEIPT_BYTES = 8 * 1024 * 1024


def selected_files(changes):
    """Narrow the pilot to modifications of existing, feature-local spec files."""
    if not changes or any(status != "M" or not FEATURE_SPEC.fullmatch(path)
                          for status, path in changes):
        return None
    return {path for _, path in changes}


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
    identity = {key: receipt.get(key) for key in ("runId", "attempt")}
    if any(type(value) is not int or value <= 0 for value in identity.values()):
        raise ValueError("Invalid full-suite run identity.")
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
    result.update(identity, fullTestCount=len(observed), selectedTestCount=selected_count,
                  skippedTestCount=skipped_count)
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
            subprocess.run(["git", "cat-file", "-e", f"{sha}^{{commit}}"], cwd=ROOT,
                           capture_output=True, timeout=20, check=True)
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
            with args.full_receipt.open("rb") as source:
                raw = source.read(MAX_RECEIPT_BYTES + 1)
            if len(raw) > MAX_RECEIPT_BYTES:
                raise ValueError("Full-suite receipt exceeds the input bound.")
            receipt = json.loads(raw)
            if not isinstance(receipt, dict):
                raise ValueError("Invalid full-suite receipt.")
        result = compare(args.head, changed_files(args.base, args.head), receipt)
        print(json.dumps(result, separators=(",", ":")))
    except (OSError, KeyError, TypeError, ValueError, RecursionError):
        print("Unable to compare the supplied full-suite receipt.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
