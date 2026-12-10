#!/usr/bin/env python3
"""Qualify native V8 / converted LCOV evidence for the actual lint runner.

The lint process's real exit status is preserved. The only reported subject
is the unchanged tracked runner. Raw dependency coverage stays ephemeral.
This is a separate run-bound diagnostic, not the unified coverage manifest
or approved quality admission.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import subprocess

from inventory_changed_csharp_coverage import changed_lines, git
from inventory_changed_native_lines import lcov, summarize
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
SUBJECT = "tools/frontend-inspections/run.mjs"
CONFIG = "scripts/ci/frontend-runner-c8.json"
TOOL_LOCK = "scripts/ci/sonar-operational-coverage-tools/package-lock.json"
LINT_SUMMARY = "artifacts/frontend-inspections/summary.json"
LINT_DEBT = "artifacts/frontend-inspections/rule-debt.json"
REPORT = "artifacts/frontend-runner-coverage/lcov.info"


def nonnegative(value) -> bool:
    return type(value) is int and value >= 0


def native_ranges(document: dict, subject_url: str, length: int) -> int:
    scripts = document.get("result")
    if not isinstance(scripts, list):
        raise ValueError("Invalid V8 script inventory")
    matches = [script for script in scripts if script.get("url") == subject_url]
    if not matches:
        return 0
    if len(matches) != 1 or subject_url in document.get("source-map-cache", {}):
        raise ValueError("Ambiguous or transformed runner source")
    functions = matches[0]["functions"]
    if not functions or not functions[0]["ranges"]:
        raise ValueError("Missing native function ranges")
    top = functions[0]["ranges"][0]
    if (top.get("startOffset") != 0 or top.get("endOffset") != length
            or not nonnegative(top.get("count")) or not top["count"]):
        raise ValueError("Native root span differs or runner was not executed")
    count = 0
    for function in functions:
        if not function["ranges"]:
            raise ValueError("Empty native function")
        for span in function["ranges"]:
            start, end, visits = (span.get(key) for key in ("startOffset", "endOffset", "count"))
            if not all(nonnegative(value) for value in (start, end, visits)) or not start < end <= length:
                raise ValueError("Invalid native UTF-16 range")
            count += 1
    return count


def verify_lint_summary(row: dict, exit_code: int) -> None:
    if row.get("mode") != "enforce":
        raise ValueError("Expected enforcement-mode lint execution")
    keys = ("eslintFindings", "stylelintFindings", "eslintFatalErrors",
            "stylelintFatalErrors", "baselineRegressionRules", "eslintFiles", "stylelintFiles")
    if not all(nonnegative(row.get(key)) for key in keys):
        raise ValueError("Invalid native lint summary")
    if row["eslintFatalErrors"] or row["stylelintFatalErrors"] or not row["eslintFiles"] or not row["stylelintFiles"]:
        raise ValueError("Fatal or empty lint execution")
    if type(exit_code) is not int or exit_code not in (0, 1):
        raise ValueError("Invalid absolute lint exit code")
    expected = 1 if row["baselineRegressionRules"] else 0
    if exit_code != expected:
        raise ValueError("Lint exit code does not match the absolute ratchet")


def validate_report(path: Path, length: int) -> dict[int, int]:
    files, mismatches = lcov(path)
    if set(files) != {SUBJECT} or mismatches:
        raise ValueError("Unexpected converted LCOV scope or inconsistent summary")
    rows = files[SUBJECT]
    if not rows or not any(rows.values()) or any(line > length for line in rows):
        raise ValueError("Empty, unvisited or out-of-range runner coverage")
    return rows


def collect(root: Path, raw_dir: Path, base: str, identity: dict, exit_code: int) -> dict:
    sha = identity["sourceSha"]
    tree = identity["treeSha"]
    validate_identity(sha, tree, identity["runId"], identity["attempt"])
    if (git(root, "rev-parse", "HEAD").decode().strip() != sha
            or git(root, "rev-parse", "HEAD^{tree}").decode().strip() != tree):
        raise ValueError("Runner coverage checkout identity differs")
    subject = owned_file(root, SUBJECT)
    raw = subject.read_bytes()
    if raw != git(root, "show", sha + ":" + SUBJECT):
        raise ValueError("Runner source differs from Git")
    text = raw.decode("utf-8")
    if "\0" in text or text.startswith("\ufeff"):
        raise ValueError("Unexpected runner encoding")
    length = len(text.encode("utf-16-le")) // 2
    lines = len(raw.split(b"\n")) - int(raw.endswith(b"\n"))
    if raw_dir.is_symlink() or not raw_dir.is_dir():
        raise ValueError("Missing private native V8 directory")
    records = []
    for path in sorted(raw_dir.iterdir()):
        if not re.fullmatch(r"coverage-.*\.json", path.name):
            continue
        if path.is_symlink() or not path.is_file() or not path.stat().st_size:
            raise ValueError("Invalid native coverage file")
        count = native_ranges(load_json(path), subject.as_uri(), length)
        if count:
            records.append({"sha256": digest(path), "nativeRanges": count})
    if not records:
        raise ValueError("No original runner V8 execution evidence")
    summary_path = owned_file(root, LINT_SUMMARY)
    summary = load_json(summary_path)
    verify_lint_summary(summary, exit_code)
    rows = validate_report(owned_file(root, REPORT), lines)
    changes = changed_lines(root, base, sha, include=lambda name: name == SUBJECT, pathspecs=(SUBJECT,))
    config = owned_file(root, CONFIG)
    lock = owned_file(root, TOOL_LOCK)
    for relative, path in ((CONFIG, config), (TOOL_LOCK, lock)):
        if path.read_bytes() != git(root, "show", sha + ":" + relative):
            raise ValueError("Converter input differs from Git")
    version = subprocess.check_output(["node", "--version"], cwd=root, text=True).strip()
    if not re.fullmatch(r"v26\.\d+\.\d+", version):
        raise ValueError("Unexpected Node version")
    converter = load_json(root / "scripts/ci/sonar-operational-coverage-tools/node_modules/c8/package.json")["version"]
    if converter != "12.0.0":
        raise ValueError("Unexpected existing converter version")
    result = summarize(changes, {SUBJECT: rows})
    return {"schemaVersion": 1, **identity, "baseSha": base,
            "status": "RUNNER_COVERAGE_INVENTORY_COMPLETE",
            "metric": "ACTUAL_LINT_RUNNER_CONVERTED_NATIVE_V8_LINES",
            "subject": SUBJECT, "sourceSha256": digest(subject),
            "nativeRecords": records, "nativeUtf16Length": length,
            "nodeVersion": version, "converterVersion": converter,
            "converterConfigSha256": digest(config), "converterLockSha256": digest(lock),
            "convertedLcovSha256": digest(owned_file(root, REPORT)),
            "lintSummarySha256": digest(summary_path),
            "lintDebtSha256": digest(owned_file(root, LINT_DEBT)), "lintExitCode": exit_code,
            "absoluteLintGate": "FAIL" if exit_code else "PASS",
            "changedLineInventory": result,
            "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--raw", required=True, type=Path)
    parser.add_argument("--exit-file", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    validate_identity(sha, tree, run, attempt)
    if git(root, "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Wrong checkout")
    exit_text = args.exit_file.read_text(encoding="utf-8").strip()
    if exit_text not in ("0", "1"):
        raise ValueError("Lint did not complete its expected ratchet")
    identity = {"sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt}
    result = collect(root, args.raw, args.base, identity, int(exit_text))
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2, sort_keys=True)
        handle.write("\n")
    print("Actual lint-runner V8 inventory complete; absolute lint", result["absoluteLintGate"],
          "; quality NOT_EVALUATED")


if __name__ == "__main__":
    main()
