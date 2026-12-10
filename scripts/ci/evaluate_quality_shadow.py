#!/usr/bin/env python3
"""Shadow comparisons only: validate native count arithmetic and evidence identity.

No value here is an approved quality threshold or a release decision.
Unknown lines remain unknown. No global or cross-language percentage.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from inventory_changed_csharp_coverage import git, MANIFEST, REPORT
from inventory_changed_native_lines import COHORTS
from inventory_exact_line_duplication import FAMILIES
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/quality-shadow-policy.json"
NATIVE_POLICY = "governance/native-coverage-evidence.json"
SCOPE = "governance/quality-analysis-scope.properties"
CS = "artifacts/native-coverage-evidence/changed-csharp.json"
WEB = "artifacts/native-coverage-evidence/changed-native-lines.json"
DUP = "artifacts/exact-line-duplication/receipt.json"
PRODUCT_COVERAGE_FAMILIES = ["csharp", "productWeb"]
DIAGNOSTIC_COVERAGE_FAMILIES = ["python", "web", "nonProductWeb"]


def count(row: dict, key: str) -> int:
    value = row[key]
    if type(value) is not int or value < 0:
        raise ValueError(f"Invalid nonnegative count: {key}")
    return value


def ratio(numerator: int, denominator: int) -> dict | None:
    if not denominator:
        return None
    return {"numerator": numerator, "denominator": denominator}


def equal_ratio(row: dict, field: str, numerator: int, denominator: int) -> None:
    expected = ratio(numerator, denominator)
    value = row[field]
    if value != expected:
        raise ValueError("Native ratio does not reconcile")
    if value is not None:
        if set(value) != {"numerator", "denominator"}:
            raise ValueError("Invalid ratio shape")
        count(value, "numerator")
        count(value, "denominator")


def coverage_comparison(row: dict, threshold: int | None, *, csharp: bool = False) -> dict:
    total = count(row, "changedLines")
    mapped = count(row, "mappedStartLines" if csharp else "mappedChangedLines")
    hit = count(row, "visitedStartLines" if csharp else "visitedChangedLines")
    missed = count(row, "unvisitedStartLines" if csharp else "unvisitedChangedLines")
    unknown = count(row, "unclassifiedChangedLines")
    files_missing = count(row, "filesWithoutNativePoints")
    if mapped + unknown != total or hit + missed != mapped or files_missing > count(row, "changedFiles"):
        raise ValueError("Coverage counts do not reconcile")
    if files_missing and not unknown:
        raise ValueError("Missing file evidence without unknown lines")
    fully = count(row, "fullyVisitedStartLines") if csharp else hit
    partial = count(row, "partiallyVisitedStartLines") if csharp else 0
    if fully + partial != hit:
        raise ValueError("Partial native hits do not reconcile")
    equal_ratio(row, "visitedStartLineRatio" if csharp else "visitedLineRatio", hit, mapped)
    if threshold is None:
        state = "DIAGNOSTIC_ONLY"
    elif total == 0:
        state = "NO_CHANGED_SUBJECT"
    elif unknown or partial or files_missing:
        state = "INCOMPLETE"
    elif 100 * hit < threshold * mapped:
        state = "BELOW_PROPOSAL_FOR_NATIVE_METRIC"
    else:
        state = "MEETS_PROPOSAL_FOR_NATIVE_METRIC"
    return {"state": state, "proposedPercent": threshold, "changedLines": total, "mappedLines": mapped,
            "fullyVisitedLines": fully, "partiallyVisitedLines": partial,
            "unvisitedLines": missed, "unclassifiedLines": unknown,
            "filesWithoutNativePoints": files_missing,
            "mappedNativeRatio": ratio(hit, mapped),
            # Scenarios over physical rows, NOT a bound on executable-code coverage.
            "allChangedRowsPessimisticScenario": ratio(fully, total),
            "allChangedRowsOptimisticScenario": ratio(hit + unknown, total),
            "scenarioScope": "PHYSICAL_ROWS_ONLY_NOT_EXECUTABLE_COVERAGE"}


def duplication_comparison(row: dict, threshold: int) -> dict:
    total = count(row, "changedNonblankLines")
    repeated = count(row, "duplicatedChangedNonblankLines")
    all_lines = count(row, "nonblankLines")
    all_repeated = count(row, "duplicatedNonblankLines")
    if repeated > total or total > all_lines or repeated > all_repeated or all_repeated > all_lines:
        raise ValueError("Repeated-line counts do not reconcile")
    equal_ratio(row, "changedRepeatedLineRatio", repeated, total)
    state = "NO_CHANGED_SUBJECT" if not total else (
        "ABOVE_PROPOSAL_FOR_HEURISTIC" if 100 * repeated > threshold * total
        else "AT_OR_BELOW_PROPOSAL_FOR_HEURISTIC")
    return {"state": state, "changedNonblankLines": total,
            "duplicatedChangedNonblankLines": repeated,
            "changedRepeatedLineRatio": ratio(repeated, total)}


def require_identity(row: dict, identity: dict, metric: str | None = None) -> None:
    if row.get("schemaVersion") != 1 or any(row.get(key) != value for key, value in identity.items()):
        raise ValueError("Evidence revision/base/run/attempt mismatch")
    if row.get("qualityStatus") != "NOT_EVALUATED" or row.get("releaseAdmission") != "NOT_EVALUATED":
        raise ValueError("Unexpected evidence admission claim")
    if metric is not None and row.get("metric") != metric:
        raise ValueError("Unexpected metric identity")


def require_policy(root: Path, sha: str) -> tuple[dict, str]:
    path = owned_file(root, POLICY)
    if path.read_bytes() != git(root, "show", sha + ":" + POLICY):
        raise ValueError("Shadow policy differs from committed bytes")
    policy = load_json(path)
    native_path = owned_file(root, NATIVE_POLICY)
    if native_path.read_bytes() != git(root, "show", sha + ":" + NATIVE_POLICY):
        raise ValueError("Native policy differs from committed bytes")
    native = load_json(native_path)["qualityThresholds"]
    if (policy.get("schemaVersion") != 1 or policy.get("mode") != "SHADOW_ONLY"
            or policy.get("admission") != "NOT_EVALUATED"
            or count(policy["coverage"], "proposedPercent") != 80
            or count(policy["duplication"], "proposedPercent") != 3
            or count(policy["duplication"], "windowLines") != 10
            or policy["coverage"].get("productFamilies") != PRODUCT_COVERAGE_FAMILIES
            or policy["coverage"].get("diagnosticFamilies") != DIAGNOSTIC_COVERAGE_FAMILIES
            or native["changedCodeCoverage"] != {"state": "NOT_EVALUATED", "proposedPercent": 80,
                                                 "productFamilies": PRODUCT_COVERAGE_FAMILIES,
                                                 "diagnosticFamilies": DIAGNOSTIC_COVERAGE_FAMILIES}
            or native["changedCodeDuplication"] != {"state": "NOT_EVALUATED", "proposedPercent": 3}):
        raise ValueError("Unapproved shadow policy")
    return policy, digest(path)


def evaluate_coverage(root: Path, identity: dict, threshold: int) -> tuple[dict, dict]:
    paths = {key: owned_file(root, path) for key, path in
             (("manifest", MANIFEST), ("csharp", CS), ("web", WEB))}
    manifest, cs, web = (load_json(paths[key]) for key in ("manifest", "csharp", "web"))
    require_identity(manifest, {key: value for key, value in identity.items() if key != "baseSha"})
    if manifest.get("status") != "EVIDENCE_COMPLETE":
        raise ValueError("Incomplete native manifest")
    if manifest.get("policySha256") != digest(owned_file(root, NATIVE_POLICY)):
        raise ValueError("Native policy digest mismatch")
    require_identity(cs, identity, "LINUX_OPENCOVER_CHANGED_SEQUENCE_POINT_START_LINES")
    require_identity(web, identity, "NATIVE_CHANGED_LINE_INVENTORY")
    if web.get("status") != "INVENTORY_COMPLETE" or cs.get("status") not in (
        "INVENTORY_COMPLETE", "NO_CHANGED_CSHARP_LINES", "NO_MEASURABLE_CHANGED_START_LINES"):
        raise ValueError("Invalid changed-line inventory status")
    manifest_hash = digest(paths["manifest"])
    if cs.get("manifestSha256") != manifest_hash or web.get("manifestSha256") != manifest_hash:
        raise ValueError("Changed-line manifest binding mismatch")
    reports = {}
    for entry in manifest["reports"]:
        if entry["id"] in reports:
            raise ValueError("Duplicate manifest report identity")
        reports[entry["id"]] = entry
    if reports.get("dotnet-linux", {}).get("path") != REPORT or cs.get("reportSha256") != reports["dotnet-linux"]["sha256"]:
        raise ValueError("C# report identity mismatch")
    expected = {key: reports[key]["sha256"] for key in COHORTS}
    if (web.get("reportSha256") != expected
            or any(reports[key]["path"] != value[1] for key, value in COHORTS.items())):
        raise ValueError("Multi-language report identity mismatch")
    if web.get("scopeSha256") != digest(owned_file(root, SCOPE)):
        raise ValueError("Scope digest mismatch")
    if set(web["families"]) != {"python", "web"}:
        raise ValueError("Missing native language family")
    scopes = web.get("coverageScopes", {})
    if set(scopes) != {"productWeb", "nonProductWeb"}:
        raise ValueError("Missing product/operational web partition")
    for field in ("changedFiles", "changedLines", "mappedChangedLines", "visitedChangedLines",
                  "unvisitedChangedLines", "unclassifiedChangedLines", "filesWithoutNativePoints"):
        if sum(count(row, field) for row in scopes.values()) != count(web["families"]["web"], field):
            raise ValueError("Product/operational web partition does not reconcile")
    values = {"csharp": coverage_comparison(cs, threshold, csharp=True),
              "productWeb": coverage_comparison(scopes["productWeb"], threshold)}
    values.update({family: coverage_comparison(row, None) for family, row in web["families"].items()})
    values["nonProductWeb"] = coverage_comparison(scopes["nonProductWeb"], None)
    return values, {name: digest(path) for name, path in paths.items()}


def evaluate_duplication(root: Path, identity: dict, threshold: int) -> tuple[dict, dict]:
    path = owned_file(root, DUP)
    row = load_json(path)
    require_identity(row, identity, "EXACT_REPEATED_NONBLANK_PHYSICAL_LINES")
    if (row.get("status") != "INVENTORY_COMPLETE" or count(row, "windowLines") != 10
            or row.get("scopeSha256") != digest(owned_file(root, SCOPE))
            or set(row["families"]) != set(FAMILIES.values())):
        raise ValueError("Invalid repeated-line inventory")
    return ({family: duplication_comparison(item, threshold) for family, item in row["families"].items()},
            {"duplication": digest(path)})


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("coverage", "duplication"))
    parser.add_argument("--base", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    validate_identity(sha, tree, run, attempt)
    if git(root, "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Wrong checkout")
    if git(root, "rev-parse", args.base + "^{commit}").decode().strip() != args.base:
        raise ValueError("Expected full base SHA")
    identity = {"baseSha": args.base, "sourceSha": sha, "treeSha": tree,
                "runId": run, "attempt": attempt}
    policy, policy_hash = require_policy(root, sha)
    threshold = policy[args.kind]["proposedPercent"]
    evaluate = evaluate_coverage if args.kind == "coverage" else evaluate_duplication
    families, inputs = evaluate(root, identity, threshold)
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    result = {"schemaVersion": 1, **identity, "status": "SHADOW_COMPARISON_COMPLETE",
              "kind": args.kind, "proposedPercent": threshold, "policySha256": policy_hash,
              "inputReceiptSha256": inputs, "families": families,
              "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED"}
    if args.kind == "coverage":
        result["productFamilies"] = PRODUCT_COVERAGE_FAMILIES
        result["diagnosticFamilies"] = DIAGNOSTIC_COVERAGE_FAMILIES
    with output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, indent=2, sort_keys=True)
        stream.write("\n")
    print("Shadow comparison complete; quality and release NOT_EVALUATED")


if __name__ == "__main__":
    main()
