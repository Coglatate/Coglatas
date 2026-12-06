#!/usr/bin/env python3
"""Report exact lint rule debt from the native ESLint SARIF and Stylelint JSON."""
from __future__ import annotations

from collections import Counter
import json
from pathlib import Path
import sys


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def analyze(folder: Path, baseline_path: Path):
    summary = read_json(folder / "summary.json")
    baseline = read_json(baseline_path)
    if baseline["version"] != 1 or baseline["strategy"] != "rule-count":
        raise ValueError("Unexpected baseline policy")
    if summary["eslintFatalErrors"] or summary.get("stylelintFatalErrors", 0):
        raise ValueError("Fatal inspection errors; counts are not qualified")
    sarif = read_json(folder / "eslint.sarif")
    if not sarif.get("runs"):
        raise ValueError("Missing ESLint SARIF runs")
    eslint = Counter(
        result.get("ruleId") or "<unknown>"
        for run in sarif["runs"]
        for result in run.get("results", [])
    )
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
    if summary["mode"] == "enforce" and sum(
        entry["regressions"] for entry in result["analyzers"].values()
    ) != summary["baselineRegressionRules"]:
        raise ValueError("Rule-regression count does not match enforce summary")
    return result


if __name__ == "__main__":
    folder, baseline_path = (Path(arg) for arg in sys.argv[1:])
    report = analyze(folder, baseline_path)
    (folder / "rule-debt.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    for name, entry in report["analyzers"].items():
        print(f"{name}: total={entry['total']}; regression_rules={entry['regressions']}")
        for row in entry["rules"]:
            if row["delta"] > 0:
                print(f"{name}: {row['rule']} current={row['current']} baseline={row['baseline']} delta={row['delta']}")
