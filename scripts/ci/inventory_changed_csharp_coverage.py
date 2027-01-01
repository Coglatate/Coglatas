#!/usr/bin/env python3
"""Inventory Linux OpenCover changed C# start-line hits.

A covered start line has at least one visited native sequence point. Lines
with no native point are explicitly unclassified, not presumed nonexecutable.
An explicit policy can enforce limits for this measured C# scope.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path, PurePath
import re
import subprocess

from ci_safe_xml import parse_xml_file
from verify_native_coverage_evidence import (
    digest, load_json, owned_file, validate_identity,
)

ROOT = Path(__file__).resolve().parents[2]
REPORT = "artifacts/sonar-dotnet/verified.opencover.xml"
NATIVE_RECEIPT = "artifacts/sonar-dotnet/receipt.json"
MANIFEST = "artifacts/native-coverage-evidence/receipt.json"
HUNK = re.compile(rb"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


def git(root: Path, *args: str) -> bytes:
    return subprocess.check_output(["git", "--literal-pathspecs", *args], cwd=root)


def production_path(value: str) -> bool:
    parts = value.split("/")
    return (parts[0] == "src" and value.endswith(".cs")
            and not {"", ".", "..", "bin", "obj"}.intersection(parts)
            and "\\" not in value and ":" not in value)


def changed_lines(root: Path, base: str, head: str, *,
                  include=production_path, pathspecs=("src",)) -> dict[str, set[int]]:
    if not all(re.fullmatch(r"[0-9a-f]{40}", value) for value in (base, head)):
        raise ValueError("Expected full base/head commit SHAs")
    if git(root, "rev-parse", "HEAD").decode().strip() != head:
        raise ValueError("Checkout differs from requested head")
    if git(root, "rev-parse", base + "^{commit}").decode().strip() != base:
        raise ValueError("Base is not the requested commit")
    if subprocess.run(["git", "merge-base", "--is-ancestor", base, head],
                      cwd=root, check=False).returncode:
        raise ValueError("Base must be an ancestor of head")
    names = git(root, "diff", "--no-renames", "--name-only", "-z",
                "--diff-filter=ACMT", base, head, "--", *pathspecs).decode("utf-8")
    result = {}
    for name in names.split("\0"):
        if not include(name):
            continue
        source = root / name
        if any((root.joinpath(*name.split("/")[:index])).is_symlink()
               for index in range(1, len(name.split("/")) + 1)) or not source.is_file():
            raise ValueError("Invalid changed source file")
        raw = source.read_bytes()
        if raw != git(root, "show", head + ":" + name):
            raise ValueError("Changed source differs from committed bytes")
        # Check UTF-8 text and count physical lines consistently with Git.
        raw.decode("utf-8-sig")
        if b"\0" in raw:
            raise ValueError("NUL in changed source")
        line_count = len(raw.split(b"\n")) - int(raw.endswith(b"\n")) if raw else 0
        patch = git(root, "diff", "--no-renames", "--no-ext-diff", "--no-textconv",
                    "--no-color", "--unified=0", base, head, "--", name)
        # Binary notices are unprefixed Git patch records. Source lines,
        # including this parser's own strings, have +, - or space prefixes.
        records = patch.split(b"\n")
        if any(line.startswith(b"Binary files ") or line == b"GIT binary patch"
               for line in records):
            raise ValueError("Binary source change cannot be measured")
        lines = set()
        for line in records:
            if not line.startswith(b"@@"):
                continue
            match = HUNK.match(line)
            if not match:
                raise ValueError("Malformed Git hunk")
            start = int(match.group(1))
            count = int(match.group(2) or b"1")
            if count and (start < 1 or start + count - 1 > line_count):
                raise ValueError("Changed lines outside committed source")
            lines.update(range(start, start + count))
        result[name] = lines
    return result


def source_name(producer_root: PurePath, original: str) -> str:
    if original.startswith("/_/"):
        relative = original[3:]
    else:
        path = type(producer_root)(original)
        if not path.is_absolute():
            raise ValueError("Unexpected relative OpenCover source path")
        try:
            relative = path.relative_to(producer_root).as_posix()
        except ValueError as exc:
            raise ValueError("OpenCover source outside checkout") from exc
    if ("\\" in relative or ":" in relative
            or any(part in ("", ".", "..") for part in relative.split("/"))):
        raise ValueError("Unsafe OpenCover source path")
    return relative


def measure(producer_root: PurePath, changes: dict[str, set[int]], report: Path) -> dict:
    document = parse_xml_file(report)
    if document.tag != "CoverageSession":
        raise ValueError("Expected OpenCover CoverageSession")
    mapped = {}
    point_files = set()
    production_points = 0
    for module in document.findall("./Modules/Module"):
        files = {}
        for item in module.findall("./Files/File"):
            uid = item.attrib["uid"]
            if uid in files:
                raise ValueError("Duplicate OpenCover file identity")
            files[uid] = source_name(producer_root, item.attrib["fullPath"])
        for point in module.findall(".//SequencePoint"):
            name = files.get(point.attrib["fileid"])
            if name is None:
                raise ValueError("Unresolved OpenCover file identity")
            if not production_path(name):
                continue
            line, visits = int(point.attrib["sl"]), int(point.attrib["vc"])
            if line < 1 or visits < 0:
                raise ValueError("Invalid native sequence point")
            production_points += 1
            if name not in changes:
                continue
            point_files.add(name)
            if line in changes[name]:
                observed = mapped.setdefault((name, line), [0, 0])
                observed[0] += 1
                observed[1] += visits > 0
    if not production_points:
        raise ValueError("No production coverage points")
    changed = sum(len(lines) for lines in changes.values())
    measured = len(mapped)
    hit = sum(visited > 0 for total, visited in mapped.values())
    fully = sum(visited == total for total, visited in mapped.values())
    missing = sum(bool(lines) and name not in point_files
                  for name, lines in changes.items())
    return {
        "status": "NO_CHANGED_CSHARP_LINES" if changed == 0 else (
            "NO_MEASURABLE_CHANGED_START_LINES" if measured == 0 else "INVENTORY_COMPLETE"
        ),
        "changedFiles": len(changes),
        "filesWithoutPostImageChangedLines": sum(not lines for lines in changes.values()),
        "changedLines": changed,
        "filesWithoutNativePoints": missing,
        "mappedStartLines": measured,
        "unclassifiedChangedLines": changed - measured,
        "visitedStartLines": hit,
        "fullyVisitedStartLines": fully,
        "partiallyVisitedStartLines": hit - fully,
        "unvisitedStartLines": measured - hit,
        "visitedStartLineRatio": {"numerator": hit, "denominator": measured}
        if measured else None,
        "qualityStatus": "NOT_EVALUATED",
    }


def bind_report(root: Path, sha: str, tree: str, run: str, attempt: str) -> Path:
    validate_identity(sha, tree, run, attempt)
    native = load_json(owned_file(root, NATIVE_RECEIPT))
    manifest = load_json(owned_file(root, MANIFEST))
    if (manifest.get("schemaVersion") != 1 or manifest.get("status") != "EVIDENCE_COMPLETE"
            or manifest.get("qualityStatus") != "NOT_EVALUATED"
            or manifest.get("releaseAdmission") != "NOT_EVALUATED"
            or any(manifest.get(key) != value for key, value in (
                ("sourceSha", sha), ("treeSha", tree), ("runId", run), ("attempt", attempt)
            ))):
        raise ValueError("Missing current-run native manifest")
    if native.get("sourceSha") != sha or native.get("treeSha") != tree:
        raise ValueError("Native receipt revision mismatch")
    if native.get("scope") != "DOTNET_COVERAGE_IMPORT_ONLY_NOT_RELEASE_ACCEPTANCE":
        raise ValueError("Unexpected native receipt scope")
    reports = [item for item in manifest["reports"] if item.get("id") == "dotnet-linux"]
    receipts = [item for item in manifest["receipts"] if item.get("id") == "linux-native"]
    report = owned_file(root, REPORT)
    actual = digest(report)
    if (len(reports) != 1 or reports[0].get("path") != REPORT
            or reports[0].get("bytes") != report.stat().st_size
            or reports[0].get("sha256") != actual or native.get("reportSha256") != actual):
        raise ValueError("Native report digest mismatch")
    if (len(receipts) != 1 or receipts[0].get("path") != NATIVE_RECEIPT
            or receipts[0].get("sha256") != digest(owned_file(root, NATIVE_RECEIPT))
            or receipts[0].get("bindings", {}).get(REPORT) != actual):
        raise ValueError("Native receipt digest mismatch")
    return report


def evaluate_limits(result: dict, policy: dict) -> list[str]:
    keys = {"minimumFullyVisitedBasisPoints", "maximumUnclassifiedBasisPoints"}
    if not isinstance(policy, dict) or policy.keys() != keys or any(
        type(value) is not int or not 0 <= value <= 10_000 for value in policy.values()
    ):
        raise ValueError("Supply both changed C# coverage limits as integer basis points")
    if result["changedLines"] == 0:
        return []
    failures = []
    if result["mappedStartLines"] == 0 or (
        10_000 * result["fullyVisitedStartLines"]
        < policy["minimumFullyVisitedBasisPoints"] * result["mappedStartLines"]
    ):
        failures.append("minimumFullyVisitedBasisPoints")
    if 10_000 * result["unclassifiedChangedLines"] > (
        policy["maximumUnclassifiedBasisPoints"] * result["changedLines"]
    ):
        failures.append("maximumUnclassifiedBasisPoints")
    return failures


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--limits", type=Path)
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    report = bind_report(root, sha, tree, run, attempt)
    result = measure(root, changed_lines(root, args.base, sha), report)
    if args.limits is not None:
        limits = json.loads(args.limits.read_text(encoding="utf-8"))
        failures = evaluate_limits(result, limits)
        result.update({"limits": limits, "violations": failures,
                       "qualityStatus": "FAIL" if failures else (
                           "NOT_APPLICABLE" if result["changedLines"] == 0 else "PASS")})
    result.update({"schemaVersion": 1, "metric": "LINUX_OPENCOVER_CHANGED_SEQUENCE_POINT_START_LINES",
                   "baseSha": args.base, "sourceSha": sha, "treeSha": tree,
                   "runId": run, "attempt": attempt, "reportSha256": digest(report),
                   "manifestSha256": digest(owned_file(root, MANIFEST)),
                   "releaseAdmission": "NOT_EVALUATED"})
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, indent=2, sort_keys=True)
        stream.write("\n")
    print("Changed C# start-line inventory:", result["status"], "quality", result["qualityStatus"])
    if result["qualityStatus"] == "FAIL":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
