#!/usr/bin/env python3
"""Bind all required native coverage reports to one executed CI revision.

This is an evidence-completeness check, not a new-code coverage threshold,
security-analysis result, or admission decision.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess

from ci_safe_xml import parse_xml_file

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/native-coverage-evidence.json"
REQUIRED_REPORT_IDS = frozenset({
    "dotnet-windows", "dotnet-linux", "angular", "python", "gcp-python", "node",
    "node-pilot", "node-operational", "node-operational-converted", "frontend-lint-runner",
})
REQUIRED_RECEIPT_IDS = frozenset({
    "windows-native", "linux-native", "linux-binaries", "node-native",
    "node-conversion", "frontend-lint-runner-receipt",
})


def digest(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def owned_file(root: Path, relative: str) -> Path:
    if not isinstance(relative, str) or not relative or "\\" in relative or ":" in relative:
        raise ValueError("Invalid evidence path")
    parts = PurePosixPath(relative).parts
    if relative.startswith("/") or any(part in ("", ".", "..") for part in relative.split("/")):
        raise ValueError("Unsafe evidence path")
    path = root
    for part in parts:
        path = path / part
        if path.is_symlink():
            raise ValueError("Symbolic link in evidence path")
    if not path.is_file() or not path.stat().st_size:
        raise ValueError(f"Missing or empty evidence: {relative}")
    return path


def report_points(path: Path, kind: str) -> dict:
    # Native report structure and execution presence only. Do not combine
    # platform-specific coverage or compare incompatible metric denominators.
    if kind == "lcov":
        count = covered = 0
        current = False
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.startswith("SF:"):
                if current or not line[3:].strip():
                    raise ValueError("Malformed LCOV source record")
                current = True
            elif line.startswith("DA:"):
                if not current:
                    raise ValueError("LCOV point has no source")
                fields = line[3:].split(",")
                if len(fields) not in (2, 3) or int(fields[0]) < 1 or int(fields[1]) < 0:
                    raise ValueError("Invalid LCOV line point")
                count += 1
                covered += int(fields[1]) > 0
            elif line == "end_of_record":
                if not current:
                    raise ValueError("Unmatched LCOV record")
                current = False
        if current:
            raise ValueError("Incomplete LCOV record")
        unit = "line-records"
    else:
        xml = parse_xml_file(path)
        if kind == "opencover" and xml.tag == "CoverageSession":
            visits = (int(point.attrib["vc"]) for point in xml.findall(".//SequencePoint"))
            unit = "sequence-points"
        elif kind == "cobertura" and xml.tag == "coverage":
            visits = (int(point.attrib["hits"]) for point in xml.findall(".//class/lines/line"))
            unit = "class-line-records"
        else:
            raise ValueError("Unexpected coverage format")
        count = covered = 0
        for value in visits:
            if value < 0:
                raise ValueError("Negative coverage visit count")
            count += 1
            covered += value > 0
    if not count or not covered:
        raise ValueError("No executed coverage points")
    return {"unit": unit, "points": count, "visited": covered}


def load_json(path: Path) -> dict:
    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"Duplicate JSON key: {key}")
            result[key] = value
        return result
    value = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_pairs)
    if not isinstance(value, dict):
        raise ValueError("Expected JSON object")
    return value


def validate_identity(sha: str, tree: str, run: str, attempt: str) -> None:
    if not all(re.fullmatch(r"[0-9a-f]{40}", value) for value in (sha, tree)):
        raise ValueError("Invalid Git identity")
    if not all(re.fullmatch(r"[1-9][0-9]*", value) for value in (run, attempt)):
        raise ValueError("Invalid CI identity")


def require_runner_receipt(receipt: dict) -> None:
    if (receipt.get("schemaVersion") != 1
            or receipt.get("status") != "RUNNER_COVERAGE_INVENTORY_COMPLETE"
            or receipt.get("metric") != "ACTUAL_LINT_RUNNER_CONVERTED_NATIVE_V8_LINES"
            or receipt.get("subject") != "tools/frontend-inspections/run.mjs"
            or receipt.get("qualityStatus") != "NOT_EVALUATED"
            or receipt.get("releaseAdmission") != "NOT_EVALUATED"
            or not isinstance(receipt.get("baseSha"), str)
            or not re.fullmatch(r"[0-9a-f]{40}", receipt["baseSha"])):
        raise ValueError("Invalid frontend runner evidence")
    code = receipt.get("lintExitCode")
    if type(code) is not int or code not in (0, 1) or receipt.get("absoluteLintGate") != (
            "FAIL" if code else "PASS"):
        raise ValueError("Frontend runner lint exit mismatch")


def collect(root: Path, policy: dict, sha: str, tree: str, run: str, attempt: str) -> dict:
    validate_identity(sha, tree, run, attempt)
    if policy["schemaVersion"] != 1 or policy["status"] != "qualification-only":
        raise ValueError("Invalid evidence policy")
    # The migration contract requires these distinct cohorts, not just their counts.
    for entries, expected in ((policy["requiredReports"], REQUIRED_REPORT_IDS),
                              (policy["requiredReceipts"], REQUIRED_RECEIPT_IDS)):
        if len(entries) != len(expected) or {spec["id"] for spec in entries} != expected:
            raise ValueError("Incomplete or unexpected native evidence inventory")
    paths = [spec["path"] for key in ("requiredReports", "requiredReceipts") for spec in policy[key]]
    if len(paths) != len(set(paths)):
        raise ValueError("Duplicate evidence file path")
    reports, receipts, seen = [], [], set()
    for spec in policy["requiredReports"]:
        if spec["id"] in seen:
            raise ValueError("Duplicate evidence identifier")
        seen.add(spec["id"])
        path = owned_file(root, spec["path"])
        reports.append({"id": spec["id"], "path": spec["path"], "sha256": digest(path),
                        "bytes": path.stat().st_size, **report_points(path, spec["format"])})
    for spec in policy["requiredReceipts"]:
        if spec["id"] in seen:
            raise ValueError("Duplicate evidence identifier")
        seen.add(spec["id"])
        path = owned_file(root, spec["path"])
        receipt = load_json(path)
        if receipt["sourceSha"] != sha:
            raise ValueError("Receipt source mismatch")
        if spec["treeBound"] and receipt["treeSha"] != tree:
            raise ValueError("Receipt tree mismatch")
        if spec["runBound"] and (receipt["runId"] != run or receipt["attempt"] != attempt):
            raise ValueError("Receipt run/attempt mismatch")
        bound = {}
        for field, relative in spec["hashBindings"].items():
            actual = digest(owned_file(root, relative))
            if receipt[field] != actual:
                raise ValueError("Receipt byte digest mismatch")
            bound[relative] = actual
        if spec["id"] == "linux-binaries" and receipt.get("productionBinariesUnchanged") is not True:
            raise ValueError("Production binary identity not established")
        if spec["id"] == "node-native" and receipt.get("originalBytesRewritten") is not False:
            raise ValueError("Native report bytes were changed")
        if spec["id"] == "frontend-lint-runner-receipt":
            require_runner_receipt(receipt)
        receipts.append({"id": spec["id"], "path": spec["path"], "sha256": digest(path),
                         "bindings": bound, "runBound": spec["runBound"]})
    if len(reports) != 10 or len(receipts) != 6:
        raise ValueError("Incomplete native evidence inventory")
    return {"schemaVersion": 1, "status": "EVIDENCE_COMPLETE",
            "sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt,
            "reports": reports, "receipts": receipts,
            "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    def git(*argv):
        return subprocess.check_output(["git", *argv], cwd=root, text=True).strip()
    if git("rev-parse", "HEAD") != sha:
        raise ValueError("Actual checkout is not the workflow revision")
    policy_path = owned_file(root, POLICY)
    if git("hash-object", str(policy_path)) != git("rev-parse", f"HEAD:{POLICY}"):
        raise ValueError("Evidence policy differs from Git")
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    result = collect(root, load_json(policy_path), sha, git("rev-parse", "HEAD^{tree}"), run, attempt)
    result["policySha256"] = digest(policy_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2, sort_keys=True)
        handle.write("\n")
    print("Native evidence complete: 10 report representations, 6 receipts; quality thresholds NOT_EVALUATED")


if __name__ == "__main__":
    main()
