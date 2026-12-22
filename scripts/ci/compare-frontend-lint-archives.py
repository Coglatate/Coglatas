#!/usr/bin/env python3
"""Compare exact archived native lint inventories, without changing any gate."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path
import re
import zipfile

MAX_BYTES = 16 * 1024 * 1024
REQUIRED = {"summary.json", "rule-debt.json", "eslint-native.json", "stylelint.json", "fatal-errors.json"}
ALLOWED = REQUIRED | {"eslint.sarif", "provenance.txt"}
PROVENANCE_REPORTS = REQUIRED - {"fatal-errors.json"}
PROVENANCE_INPUTS = {
    "package-lock.json", "frontend/package-lock.json",
    "tools/frontend-inspections/package-lock.json", "tools/frontend-inspections/baseline.json",
}
ANALYZERS = ("eslint", "stylelint")


def strict_json(raw: bytes):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate JSON key")
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique)


def nonnegative(value):
    return type(value) is int and value >= 0


def native_counts(eslint, stylelint):
    if type(eslint.get("schema")) is not int or eslint["schema"] != 1:
        raise ValueError("Unexpected native ESLint schema")
    counts = {name: Counter() for name in ANALYZERS}
    sizes = {}
    for name, entries, path_key, message_key in (
        ("eslint", eslint.get("files"), "path", "messages"),
        ("stylelint", stylelint, "source", "warnings"),
    ):
        if not isinstance(entries, list) or not entries:
            raise ValueError("Missing native lint files")
        seen = set()
        for entry in entries:
            path = entry.get(path_key)
            messages = entry.get(message_key)
            if not isinstance(path, str) or not path or path in seen or not isinstance(messages, list):
                raise ValueError("Invalid or duplicate native lint file")
            seen.add(path)
            if name == "stylelint" and (entry.get("parseErrors") or entry.get("invalidOptionWarnings")):
                raise ValueError("Stylelint parse or configuration errors")
            for message in messages:
                if name == "eslint":
                    if message.get("fatal") is not False or type(message.get("severity")) is not int or message["severity"] not in (1, 2):
                        raise ValueError("Fatal or malformed ESLint message")
                    rule = message["ruleId"]
                else:
                    rule = message["rule"]
                if rule is not None and (not isinstance(rule, str) or not rule):
                    raise ValueError("Invalid native rule identifier")
                counts[name][rule if rule is not None else "<unknown>"] += 1
        sizes[name] = len(seen)
    return counts, sizes


def read_provenance(raw: bytes, reports: dict) -> dict:
    lines = raw.decode("utf-8").splitlines()
    expected = PROVENANCE_INPUTS | {f"artifacts/frontend-inspections/{name}" for name in PROVENANCE_REPORTS}
    if (len(lines) != 5 + len(expected)
            or not re.fullmatch(r"sourceSha=[0-9a-f]{40}", lines[0])
            or not re.fullmatch(r"runId=[1-9][0-9]*", lines[1])
            or not re.fullmatch(r"attempt=[1-9][0-9]*", lines[2])
            or not re.fullmatch(r"v[0-9]+[.][0-9]+[.][0-9]+", lines[3])
            or not re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+", lines[4])):
        raise ValueError("Malformed lint provenance identity")
    digests = {}
    for line in lines[5:]:
        match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        if not match or match[2] not in expected or match[2] in digests:
            raise ValueError("Unexpected or duplicate lint provenance path")
        digests[match[2]] = match[1]
    for name in PROVENANCE_REPORTS:
        if digests[f"artifacts/frontend-inspections/{name}"] != hashlib.sha256(reports[name]).hexdigest():
            raise ValueError("Lint report differs from its provenance digest")
    return {"sourceSha": lines[0].split("=")[1], "runId": lines[1].split("=")[1],
            "attempt": lines[2].split("=")[1], "node": lines[3], "npm": lines[4],
            "inputSha256": {path: digests[path] for path in sorted(PROVENANCE_INPUTS)}}


def read_archive(path: Path, expected_sha256: str) -> dict:
    with path.open("rb") as stream:
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES or hashlib.sha256(raw).hexdigest() != expected_sha256:
        raise ValueError("Lint archive size or SHA-256 differs")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or not REQUIRED <= set(names) <= ALLOWED:
            raise ValueError("Unexpected or duplicate lint archive member")
        payloads = {}
        for name in sorted(REQUIRED | ({"provenance.txt"} & set(names))):
            info = archive.getinfo(name)
            if info.file_size > MAX_BYTES or info.is_dir():
                raise ValueError("Lint JSON member exceeds budget or is not a file")
            with archive.open(info) as stream:
                data = stream.read(MAX_BYTES + 1)
            if len(data) != info.file_size or len(data) > MAX_BYTES:
                raise ValueError("Truncated or oversized lint JSON member")
            payloads[name] = data
    provenance = None
    if "provenance.txt" in payloads:
        provenance = read_provenance(payloads["provenance.txt"], payloads)
    data = {name: strict_json(payloads[name]) for name in sorted(REQUIRED)}
    summary, debt = data["summary.json"], data["rule-debt.json"]
    if (summary.get("mode") != "enforce" or data["fatal-errors.json"] != []
            or type(summary.get("eslintFatalErrors")) is not int or summary["eslintFatalErrors"] != 0
            or type(summary.get("stylelintFatalErrors", 0)) is not int or summary.get("stylelintFatalErrors", 0) != 0):
        raise ValueError("Lint enforcement incomplete or fatal errors present")
    if type(debt.get("schema")) is not int or debt["schema"] != 1 or set(debt["analyzers"]) != set(ANALYZERS):
        raise ValueError("Unexpected lint debt schema")
    counts, sizes = native_counts(data["eslint-native.json"], data["stylelint.json"])
    rules = {}
    regressions = 0
    for name in ANALYZERS:
        entry = debt["analyzers"][name]
        total = sum(counts[name].values())
        if (not nonnegative(summary.get(name + "Findings")) or summary[name + "Findings"] != total
                or not nonnegative(entry.get("total")) or entry["total"] != total):
            raise ValueError("Lint totals differ from native reports")
        if name + "Files" in summary and (not nonnegative(summary[name + "Files"]) or summary[name + "Files"] != sizes[name]):
            raise ValueError("Lint file count differs from native report")
        rows = {}
        for row in entry["rules"]:
            rule, current, ceiling, delta = (row[key] for key in ("rule", "current", "baseline", "delta"))
            if (not isinstance(rule, str) or not rule or rule in rows or not nonnegative(current)
                    or not nonnegative(ceiling) or type(delta) is not int or delta != current - ceiling):
                raise ValueError("Invalid or duplicate lint debt row")
            rows[rule] = {"current": current, "baseline": ceiling}
        if {rule: row["current"] for rule, row in rows.items() if row["current"]} != dict(counts[name]):
            raise ValueError("Rule counts differ from native reports")
        over = sum(row["current"] > row["baseline"] for row in rows.values())
        if not nonnegative(entry.get("regressions")) or entry["regressions"] != over:
            raise ValueError("Lint regression counts differ from debt rows")
        regressions += over
        rules[name] = rows
    if not nonnegative(summary.get("baselineRegressionRules")) or summary["baselineRegressionRules"] != regressions:
        raise ValueError("Lint regression counts differ from summary")
    return {"archiveSha256": expected_sha256, "archiveBytes": len(raw),
            "memberSha256": {name: hashlib.sha256(value).hexdigest() for name, value in payloads.items()},
            "rules": rules, "summary": summary, "provenance": provenance}


def compare(reference: dict, candidate: dict) -> dict:
    changed, shared, reference_only, candidate_only = [], 0, 0, 0
    zero = {"current": 0, "baseline": 0}
    for name in ANALYZERS:
        left, right = reference["rules"][name], candidate["rules"][name]
        shared += len(left.keys() & right.keys())
        reference_only += len(left.keys() - right.keys())
        candidate_only += len(right.keys() - left.keys())
        for rule in sorted(left.keys() | right.keys()):
            before, after = left.get(rule, zero), right.get(rule, zero)
            if before != after or (rule in left) != (rule in right):
                changed.append({"analyzer": name, "rule": rule, "reference": before, "candidate": after,
                                "referencePresent": rule in left, "candidatePresent": rule in right,
                                "delta": after["current"] - before["current"],
                                "ceilingChanged": before["baseline"] != after["baseline"]})
    mismatches = sum(row["ceilingChanged"] for row in changed)
    def over(row):
        return row["current"] > row["baseline"]
    return {"schemaVersion": 1, "status": "BASELINE_MISMATCH" if mismatches else "DIAGNOSTIC_COMPARISON_COMPLETE",
            "reference": {key: value for key, value in reference.items() if key != "rules"},
            "candidate": {key: value for key, value in candidate.items() if key != "rules"},
            "sharedRuleCount": shared, "referenceOnlyRuleCount": reference_only, "candidateOnlyRuleCount": candidate_only,
            "ceilingMismatchCount": mismatches,
            "newOrIncreasedRuleCount": sum(row["delta"] > 0 for row in changed),
            "decreasedRuleCount": sum(row["delta"] < 0 for row in changed),
            "newlyOverCeilingRuleCount": None if mismatches else sum(not over(row["reference"]) and over(row["candidate"]) for row in changed),
            "resolvedOverCeilingRuleCount": None if mismatches else sum(over(row["reference"]) and not over(row["candidate"]) for row in changed),
            "changedRules": changed, "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED",
            "limitation": "Archive digests must be supplied from independently bound CI metadata. This is not a scope-equivalence proof or admission decision."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("reference", "candidate"):
        parser.add_argument("--" + name, type=Path, required=True)
        parser.add_argument("--" + name + "-sha256", required=True)
    args = parser.parse_args()
    result = compare(read_archive(args.reference, args.reference_sha256),
                     read_archive(args.candidate, args.candidate_sha256))
    print(json.dumps(result, indent=2, sort_keys=True))
    return 2 if result["ceilingMismatchCount"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
