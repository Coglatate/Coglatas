#!/usr/bin/env python3
"""Verify native ESLint message and Stylelint inventories against the ratchet."""
from __future__ import annotations

from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import sys


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def verify_execution(folder: Path, baseline_path: Path, revision: str, run: str, attempt: str):
    if not all((revision, run, attempt)):
        raise ValueError("An exact checkout, workflow run and attempt are required")
    receipt = read_json(folder / "execution.json")
    for key, expected in [("schema", 1), ("revision", revision), ("run", run),
                          ("attempt", attempt), ("mode", "enforce")]:
        if receipt[key] != expected:
            raise ValueError(f"Unexpected inspection {key}: {receipt[key]!r}")
    digest = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
    names = {"eslint-native.json", "stylelint.json", "summary.json", "fatal-errors.json", "eslint.sarif"}
    if receipt["baseline"] != digest(baseline_path) or set(receipt["reports"]) != names:
        raise ValueError("Missing inspection report or mismatched baseline")
    for name in names:
        if receipt["reports"][name] != digest(folder / name):
            raise ValueError(f"Inspection report digest mismatch: {name}")
    reports = {
        "eslint": read_json(folder / "eslint-native.json")["files"],
        "stylelint": read_json(folder / "stylelint.json"),
    }
    summary = read_json(folder / "summary.json")
    for tool, rows in reports.items():
        paths = [row["path"] for row in rows]
        if not paths or sorted(set(paths)) != receipt[tool] or len(set(paths)) != len(paths):
            raise ValueError(f"Missing or duplicated {tool} file results")
        if summary[f"{tool}Files"] != len(paths):
            raise ValueError(f"Incorrect {tool} file count")
    if read_json(folder / "fatal-errors.json"):
        raise ValueError("The fatal error report is not empty")
    expected_exit = int(summary["baselineRegressionRules"] > 0)
    if type(receipt["exit"]) is not int or receipt["exit"] != expected_exit:
        raise ValueError("Execution exit does not agree with the claimed ratchet result")


def analyze(folder: Path, baseline_path: Path):
    summary = read_json(folder / "summary.json")
    baseline = read_json(baseline_path)
    if baseline["version"] != 1 or baseline["strategy"] != "rule-count":
        raise ValueError("Unexpected baseline policy")
    if summary["mode"] != "enforce":
        raise ValueError("Expected enforcement-mode inspection")
    if summary["eslintFatalErrors"] or summary.get("stylelintFatalErrors", 0):
        raise ValueError("Fatal inspection errors; counts are not qualified")
    native = read_json(folder / "eslint-native.json")
    if native["schema"] != 1 or not isinstance(native["files"], list) or not native["files"]:
        raise ValueError("Missing native ESLint analyzed files")
    if "eslintFiles" in summary and len(native["files"]) != summary["eslintFiles"]:
        raise ValueError("ESLint analyzed file count does not match summary")
    eslint = Counter()
    for result in native["files"]:
        if not isinstance(result["path"], str) or not result["path"] or not isinstance(result["messages"], list):
            raise ValueError("Malformed native ESLint file result")
        for message in result["messages"]:
            if type(message["fatal"]) is not bool or message["fatal"]:
                raise ValueError("Fatal or invalid native ESLint message")
            if type(message["severity"]) is not int or message["severity"] not in (1, 2):
                raise ValueError("Invalid native ESLint severity")
            rule = message["ruleId"]
            if rule is not None and (not isinstance(rule, str) or not rule):
                raise ValueError("Invalid native ESLint rule identifier")
            eslint[rule if rule is not None else "<unknown>"] += 1

    style_results = read_json(folder / "stylelint.json")
    if not isinstance(style_results, list) or not style_results:
        raise ValueError("Missing Stylelint results")
    if any(result.get("invalidOptionWarnings") or result.get("parseErrors")
           for result in style_results):
        raise ValueError("Stylelint configuration or parse errors")
    stylelint = Counter(
        warning.get("rule") or "<unknown>"
        for result in style_results
        for warning in result["warnings"]
    )
    if sum(eslint.values()) != summary["eslintFindings"]:
        raise ValueError("ESLint native report count does not match summary")
    if sum(stylelint.values()) != summary["stylelintFindings"]:
        raise ValueError("Stylelint native report count does not match summary")

    result = {"schema": 1, "analyzers": {}}
    for name, counts in (("eslint", eslint), ("stylelint", stylelint)):
        limits = baseline[name]
        if not isinstance(limits, dict) or any(type(value) is not int or value < 0 for value in limits.values()):
            raise ValueError("Invalid rule debt ceiling")
        rows = [
            {"rule": rule, "current": counts[rule], "baseline": limits.get(rule, 0),
             "delta": counts[rule] - limits.get(rule, 0)}
            for rule in sorted(set(counts) | set(limits))
        ]
        result["analyzers"][name] = {
            "total": sum(counts.values()),
            "regressions": sum(row["delta"] > 0 for row in rows),
            "rules": rows,
        }
    if sum(entry["regressions"] for entry in result["analyzers"].values()) != summary["baselineRegressionRules"]:
        raise ValueError("Rule-regression count does not match enforce summary")
    return result


if __name__ == "__main__":
    folder, baseline_path = (Path(arg) for arg in sys.argv[1:3])
    strict = sys.argv[3:] == ["--verify-execution"]
    if strict:
        verify_execution(folder, baseline_path, os.environ["GITHUB_SHA"],
                         os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"])
    report = analyze(folder, baseline_path)
    (folder / "rule-debt.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    for name, entry in report["analyzers"].items():
        print(f"{name}: total={entry['total']}; regression_rules={entry['regressions']}")
        for row in entry["rules"]:
            print(f"RULE-DEBT {name} {row['rule']} current={row['current']} baseline={row['baseline']} delta={row['delta']}")
    if strict and any(entry["regressions"] for entry in report["analyzers"].values()):
        sys.exit("Frontend inspection exceeded the approved rule debt ceilings")
