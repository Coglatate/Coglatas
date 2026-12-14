#!/usr/bin/env python3
"""Bind the existing product-native coverage cohorts without tool coverage.

Reports remain unchanged. The receipt is diagnostic evidence, not a quality
threshold, complete executable-code inventory, or release decision.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re

from ci_safe_xml import parse_xml_file
from inventory_changed_csharp_coverage import changed_lines, git, measure, production_path
from inventory_changed_native_lines import lcov, product_web_path, summarize, validate_sources
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
ANGULAR = "frontend/coverage/frontend/lcov.info"
LINUX = "artifacts/sonar-dotnet/verified.opencover.xml"
WINDOWS = "artifacts/sonar-windows/verified.cobertura.xml"


def angular_counts(text: str) -> dict:
    clean = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", text)
    counts = {}
    for label, key in (("Test Files", "passedFiles"), ("Tests", "passedTests")):
        rows = re.findall(r"(?m)^[ \t]*" + label + r"[ \t]+([^\r\n]+)", clean)
        match = re.fullmatch(r"(\d+) passed \((\d+)\)[ \t]*", rows[0]) if len(rows) == 1 else None
        if match is None or int(match[1]) != int(match[2]) or int(match[1]) < 1:
            raise ValueError("Missing or incomplete Angular test execution: " + label)
        counts[key] = int(match[1])
    # Exact reconciled candidate 59fe5c0b (run 49170037871, job 151258459048)
    # reported 201 files / 2698 tests. The subsequent Main dependency update
    # changes no Angular unit-test files. The instrumented run must match
    # this frozen reviewed cohort; any unexpected drift remains a failure.
    if counts != {"passedFiles": 201, "passedTests": 2698}:
        raise ValueError("Angular cohort differs from audited unchanged suite")
    return counts


def trx_counts(path: Path) -> dict:
    """Reconcile all-passed native test rows with the existing TRX counter contract."""
    document = parse_xml_file(path)
    ns = {"t": "http://microsoft.com/schemas/VisualStudio/TeamTest/2010"}
    summaries = document.findall("./t:ResultSummary", ns)
    results = document.findall("./t:Results", ns)
    if (document.tag != "{" + ns["t"] + "}TestRun" or len(summaries) != 1
            or len(results) != 1 or summaries[0].get("outcome") not in {"Completed", "Passed"}):
        raise ValueError("Unexpected or incomplete native TRX execution")
    counters = summaries[0].findall("./t:Counters", ns)
    cases = results[0].findall("./t:UnitTestResult", ns)
    if len(counters) != 1 or not cases:
        raise ValueError("Missing or ambiguous native TRX accounting")
    count = len(cases)
    executions = [case.get("executionId", "") for case in cases]
    if (any(case.get("outcome") != "Passed" or not case.get("testId") for case in cases)
            or not all(executions) or len(set(executions)) != count):
        raise ValueError("Non-passing, unidentified or duplicate native TRX execution")
    required = {key: count for key in ("total", "executed", "passed")}
    required.update({key: 0 for key in (
        "failed", "error", "timeout", "aborted", "inconclusive", "notRunnable",
        "notExecuted", "disconnected", "warning", "completed", "inProgress",
        "pending", "passedButRunAborted",
    )})
    for key, expected in required.items():
        value = counters[0].get(key, "")
        if not re.fullmatch(r"[0-9]+", value) or int(value) != expected:
            raise ValueError("Native TRX counter differs from actual all-passed results: " + key)
    return {"totalTests": count, "executedTests": count, "passedTests": count}


def web_metrics(files: dict, changes: dict, tracked: set[str]) -> dict:
    subjects = {name: rows for name, rows in files.items() if product_web_path(name)}
    non_product = {name: rows for name, rows in files.items() if name not in subjects}
    points = sum(len(rows) for rows in subjects.values())
    hits = sum(value > 0 for rows in subjects.values() for value in rows.values())
    if not points or not hits:
        raise ValueError("No executed Angular product source points")
    return {
        "unit": "native-line-records",
        "points": points,
        "visited": hits,
        "measuredProductFiles": len(subjects),
        "nonProductReportFiles": sorted(non_product),
        "nonProductReportLineRecords": sum(map(len, non_product.values())),
        "nonProductReportVisitedLineRecords": sum(
            visits > 0 for rows in non_product.values() for visits in rows.values()),
        "productFilesWithoutNativeRecords": sorted(
            name for name in tracked if product_web_path(name) and not subjects.get(name)
        ),
        "changedProductLines": summarize(changes, subjects),
    }


def require_binding(receipt: dict, identity: dict, keys: tuple[str, ...]) -> None:
    if any(receipt.get(key) != identity[key] for key in keys):
        raise ValueError("Coverage receipt identity mismatch")


def windows_metrics(report: Path, receipt: dict) -> dict:
    xml = parse_xml_file(report)
    if xml.tag != "coverage":
        raise ValueError("Unexpected Windows native report")
    rows = {}
    for item in xml.findall("./packages/package/classes/class"):
        raw = item.attrib["filename"]
        if not raw.startswith("/_/") or not production_path(raw[3:]):
            continue
        name = raw[3:]
        if name not in receipt["coverage"]["sources"]:
            raise ValueError("Windows production source was not bound")
        for line in item.findall("./lines/line"):
            number, visits = int(line.attrib["number"]), int(line.attrib["hits"])
            if number < 1 or visits < 0:
                raise ValueError("Invalid Windows native line")
            key = (name, number)
            rows[key] = max(rows.get(key, 0), visits)
    if not rows or not any(rows.values()):
        raise ValueError("No executed Windows product points")
    return {"unit": "distinct-native-product-file-lines", "points": len(rows),
            "visited": sum(value > 0 for value in rows.values()),
            "measuredProductFiles": len({name for name, _ in rows}),
            "testFilter": "Portability=CrossPlatform", "passedTests": receipt["passedTests"]}


def collect(root: Path, base: str, identity: dict, log: str) -> dict:
    sha, tree, run, attempt = (identity[key] for key in ("sourceSha", "treeSha", "runId", "attempt"))
    validate_identity(sha, tree, run, attempt)
    if (git(root, "rev-parse", "HEAD").decode().strip() != sha
            or git(root, "rev-parse", "HEAD^{tree}").decode().strip() != tree):
        raise ValueError("Product evidence checkout differs from Git")
    angular = owned_file(root, ANGULAR)
    files, disagreements = lcov(angular)
    validate_sources(root, files, "web", angular_report=True)
    tracked = {name for name in git(root, "ls-files", "-z").decode("utf-8").split("\0") if name}
    web_changes = changed_lines(root, base, sha,
                                include=lambda name: bool(name) and product_web_path(name),
                                pathspecs=("frontend/src", "frontend/public"))
    web = web_metrics(files, web_changes, tracked)
    web.update(angular_counts(log))
    web["nativeSummaryDisagreementFiles"] = disagreements
    web["reportSha256"] = digest(angular)

    linux = owned_file(root, LINUX)
    native_path = owned_file(root, "artifacts/sonar-dotnet/receipt.json")
    binary_path = owned_file(root, "artifacts/sonar-dotnet/binary-provenance.json")
    linux_trx = owned_file(root, "artifacts/sonar-dotnet/backend-tests.trx")
    native, binary = load_json(native_path), load_json(binary_path)
    require_binding(native, identity, ("sourceSha", "treeSha"))
    require_binding(binary, identity, ("sourceSha", "runId", "attempt"))
    if (native.get("scope") != "DOTNET_COVERAGE_IMPORT_ONLY_NOT_RELEASE_ACCEPTANCE"
            or native.get("reportSha256") != digest(linux)
            or binary.get("productionBinariesUnchanged") is not True
            or binary.get("trxSha256") != digest(linux_trx)
            or binary.get("sourceMappingSha256") != digest(owned_file(
                root, "artifacts/sonar-dotnet/deterministic-source-roots.original"))):
        raise ValueError("Linux report or executed-binary binding mismatch")
    linux_counts = (native["sequencePoints"], native["visitedSequencePoints"])
    if not all(type(value) is int for value in linux_counts) or not 0 < linux_counts[1] <= linux_counts[0]:
        raise ValueError("Invalid Linux production sequence points")
    changed = measure(root, changed_lines(root, base, sha), linux)
    linux_metrics = {"unit": "product-sequence-points", "points": linux_counts[0],
                     "visited": linux_counts[1], "reportSha256": digest(linux),
                     "reportReceiptSha256": digest(native_path), "binaryReceiptSha256": digest(binary_path),
                     "changedProductStartLines": changed, "trxSha256": digest(linux_trx),
                     **trx_counts(linux_trx)}

    windows = owned_file(root, WINDOWS)
    windows_receipt_path = owned_file(root, "artifacts/sonar-windows/receipt.json")
    windows_receipt = load_json(windows_receipt_path)
    windows_trx = owned_file(root, "artifacts/sonar-windows/windows-tests.trx")
    require_binding(windows_receipt, identity, ("sourceSha", "treeSha", "runId", "attempt"))
    if (windows_receipt.get("platform") != "Windows"
            or windows_receipt.get("filter") != "Portability=CrossPlatform"
            or windows_receipt.get("reportSha256") != digest(windows)
            or windows_receipt.get("trxSha256") != digest(windows_trx)):
        raise ValueError("Windows native report identity mismatch")
    windows_counts = trx_counts(windows_trx)
    if (type(windows_receipt.get("passedTests")) is not int
            or windows_receipt["passedTests"] != windows_counts["passedTests"]):
        raise ValueError("Windows receipt count differs from native TRX")
    win_metrics = windows_metrics(windows, windows_receipt)
    win_metrics.update({"reportSha256": digest(windows), "receiptSha256": digest(windows_receipt_path),
                        "trxSha256": digest(windows_trx), **windows_counts})
    return {"schemaVersion": 1, **identity, "baseSha": base,
            "status": "PRODUCT_NATIVE_EVIDENCE_COLLECTED",
            "cohorts": {"angular": web, "dotnet-linux": linux_metrics, "dotnet-windows": win_metrics},
            "operationalCoverage": "NOT_COLLECTED_IN_THIS_QUALIFICATION",
            "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--angular-log", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    root = ROOT.resolve()
    identity = {"sourceSha": os.environ["GITHUB_SHA"],
                "treeSha": git(root, "rev-parse", "HEAD^{tree}").decode().strip(),
                "runId": os.environ["GITHUB_RUN_ID"], "attempt": os.environ["GITHUB_RUN_ATTEMPT"]}
    receipt = collect(root, args.base, identity, args.angular_log.read_text(encoding="utf-8"))
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as handle:
        json.dump(receipt, handle, indent=2, sort_keys=True)
        handle.write("\n")
    for name, cohort in receipt["cohorts"].items():
        print(name, cohort["visited"], "/", cohort["points"], cohort["unit"])
    print("Product native evidence collected; no common denominator or admission.")


if __name__ == "__main__":
    main()
