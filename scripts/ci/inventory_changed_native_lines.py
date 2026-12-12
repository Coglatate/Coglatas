#!/usr/bin/env python3
"""Inventory changed Python and JS/TS/Angular HTML native line records.

Only the existing coverage cohorts and approved historical exclusion patterns
are used. Count explicit native line rows, never header totals; converted
operational LCOV is a cross-check, not an extra measurement cohort.
Unmapped changes remain unclassified. No threshold or admission is evaluated.
"""
from __future__ import annotations

import argparse
import ast
import io
import json
import os
from pathlib import Path
import re
import tokenize

from ci_safe_xml import parse_xml_file
from inventory_changed_csharp_coverage import changed_lines, git, MANIFEST
from verify_native_coverage_evidence import digest, load_json, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
SCOPE = "governance/quality-analysis-scope.properties"
COHORTS = {
    "angular": ("lcov", "frontend/coverage/frontend/lcov.info", "web"),
    "frontend-lint-runner": ("lcov", "artifacts/frontend-runner-coverage/lcov.info", "web"),
    "node": ("lcov", "artifacts/sonar-node/lcov.info", "web"),
    "node-pilot": ("lcov", "artifacts/sonar-pilot-helper/lcov.info", "web"),
    "node-operational": ("lcov", "artifacts/sonar-operational/lcov.info", "web"),
    "node-operational-converted": ("lcov", "artifacts/sonar-operational/c8/lcov.info", "web"),
    "python": ("cobertura", "artifacts/sonar-python/coverage.xml", "python"),
    "gcp-python": ("cobertura", "artifacts/sonar-gcp/coverage.xml", "python"),
}
CONVERTED = "node-operational-converted"
RUNNER_SUBJECT = "tools/frontend-inspections/run.mjs"
RUNNER_RECEIPT = "artifacts/frontend-runner-coverage/receipt.json"
# Vitest instruments this test-imported JSON vector as a native line record.
# Keep it bound to source bytes, but never classify JSON as executable web code.
ANGULAR_TEST_DATA_SUBJECTS = frozenset({
    "frontend/src/app/features/aq/aq-attempt-order.vectors.json",
})


def relative_source(name: str) -> str:
    if (not isinstance(name, str) or not name or name.startswith("/")
            or "\\" in name or ":" in name
            or any(part in ("", ".", "..") for part in name.split("/"))):
        raise ValueError("Invalid repository-relative source path")
    return name


def language(name: str) -> str | None:
    suffix = Path(name).suffix
    if suffix == ".py":
        return "python"
    if suffix in (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts"):
        return "web"
    if name.startswith("frontend/") and suffix == ".html":
        return "web"
    return None


def product_web_path(name: str) -> bool:
    """The active Angular source/public tree; test, story and mock bodies are not product code."""
    parts = relative_source(name).split("/")
    return (language(name) == "web"
            and (name.startswith("frontend/src/") or name.startswith("frontend/public/"))
            and not {"test", "tests", "testing", "__tests__", "mocks", "fixtures", "stories"}.intersection(parts)
            and not re.search(r"\.(?:spec|test|stories|story|mock|fixture|d)\.(?:[cm]?js|[cm]?ts|jsx|tsx|html)$", parts[-1]))


PYTHON_OPERATIONAL_ROOTS = (
    "scripts/ci/", "scripts/performance/", "scripts/quality/", "scripts/security/",
    "tests/ci/", "deploy/gcp/", "deploy/sakura/",
)
# Review new Azure paths individually rather than exempting the whole directory.
AZURE_OPERATIONAL_PYTHON = {
    "deploy/azure/validate-config.py": "deployment-configuration-validator",
    "deploy/azure/verify-run-command.py": "deployment-receipt-verifier",
    "deploy/azure/test-deploy-config.py": "deployment-configuration-tests",
    "deploy/azure/test-run-command.py": "deployment-receipt-tests",
}


def python_operational_path(name: str) -> bool:
    """Classify audited operational Python without broadening product coverage."""
    relative_source(name)
    return language(name) == "python" and (
        name in AZURE_OPERATIONAL_PYTHON or name.startswith(PYTHON_OPERATIONAL_ROOTS)
    )


def python_scope_inventory(paths) -> dict:
    """Audit the complete tracked Python scope, even outside the changed-line diff."""
    subjects = {relative_source(name) for name in paths if language(name) == "python"}
    unknown = sorted(name for name in subjects if not python_operational_path(name))
    if unknown:
        raise ValueError("Python outside audited operational roots requires scope review: "
                         + ", ".join(unknown))
    roots = {prefix: sum(name.startswith(prefix) for name in subjects)
             for prefix in PYTHON_OPERATIONAL_ROOTS}
    azure = {name: role for name, role in AZURE_OPERATIONAL_PYTHON.items()
             if name in subjects}
    if sum(roots.values()) + len(azure) != len(subjects):
        raise ValueError("Python operational scope does not reconcile")
    return {"status": "OPERATIONAL_SCOPE_ONLY", "trackedPythonFiles": len(subjects),
            "operationalPythonFiles": len(subjects), "unclassifiedPythonFiles": 0,
            "historicalRootCounts": roots, "reviewedAzureFiles": azure,
            "productCoverageContribution": "NONE", "numericCoverageTarget": "NOT_APPLICABLE"}


def compile_pattern(pattern: str) -> re.Pattern:
    """Use repository-root Ant-style *, ** and **/; reject unknown syntax."""
    relative_source(pattern)
    if any(char in pattern for char in "?[]{}"):
        raise ValueError("Unsupported historical scope pattern")
    regex = ""
    i = 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            regex += "(?:[^/]+/)*"
            i += 3
        elif pattern.startswith("**", i):
            regex += ".*"
            i += 2
        elif pattern[i] == "*":
            regex += "[^/]*"
            i += 1
        else:
            regex += re.escape(pattern[i])
            i += 1
    return re.compile(regex)


def exclusion_patterns(text: str) -> list[re.Pattern]:
    properties = {}
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if not sep or key in properties:
            raise ValueError("Malformed or duplicate scope property")
        properties[key] = value
    if properties.get("source.encoding") != "UTF-8":
        raise ValueError("Unexpected source encoding")
    patterns = []
    for key in ("source.exclusions", "coverage.exclusions"):
        if not properties.get(key):
            raise ValueError("Historical scope exclusions missing")
        patterns.extend(compile_pattern(value) for value in properties[key].split(","))
    return patterns


def uint(text: str) -> int:
    if not re.fullmatch(r"[0-9]+", text):
        raise ValueError("Invalid native line/count")
    return int(text)


def add_line(rows: dict[int, int], number: str, visits: str) -> None:
    line, count = uint(number), uint(visits)
    if not line or line in rows:
        raise ValueError("Invalid or duplicate native line")
    rows[line] = count


def lcov(path: Path) -> tuple[dict[str, dict[int, int]], int]:
    files = {}
    current = None
    rows = {}
    totals = {}
    disagreements = 0
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("SF:"):
            if current is not None:
                raise ValueError("Unterminated LCOV record")
            current = relative_source(line[3:])
            if current in files:
                raise ValueError("Duplicate native source record")
            rows, totals = {}, {}
        elif line.startswith("DA:"):
            if current is None:
                raise ValueError("LCOV line outside source record")
            fields = line[3:].split(",")
            if len(fields) not in (2, 3):
                raise ValueError("Invalid LCOV line")
            add_line(rows, fields[0], fields[1])
        elif line.startswith(("LF:", "LH:")):
            key, value = line.split(":", 1)
            if current is None or key in totals:
                raise ValueError("Invalid LCOV summary")
            totals[key] = uint(value)
        elif line == "end_of_record":
            if current is None or set(totals) != {"LF", "LH"}:
                raise ValueError("Incomplete LCOV record")
            disagreements += totals != {"LF": len(rows), "LH": sum(v > 0 for v in rows.values())}
            files[current] = rows
            current = None
        # Branch and function rows are not used by this line-only metric.
    if current is not None or not files or not any(files.values()):
        raise ValueError("Empty or incomplete LCOV")
    return files, disagreements


def cobertura(path: Path, root: Path) -> tuple[dict[str, dict[int, int]], int]:
    document = parse_xml_file(path)
    if document.tag != "coverage":
        raise ValueError("Expected Python Cobertura")
    sources = document.findall("./sources/source")
    if len(sources) != 1 or sources[0].text != str(root):
        raise ValueError("Python report source root differs from checkout")
    files = {}
    for item in document.findall(".//class"):
        name = relative_source(item.attrib["filename"])
        if name in files:
            raise ValueError("Duplicate native source record")
        rows = {}
        for line in item.findall("./lines/line"):
            add_line(rows, line.attrib["number"], line.attrib["hits"])
        files[name] = rows
    if not files or not any(files.values()):
        raise ValueError("Empty Python coverage")
    return files, 0


def validate_sources(root: Path, files: dict[str, dict[int, int]], family: str,
                     *, angular_report: bool = False) -> None:
    tracked = set(git(root, "ls-files", "-z").decode("utf-8").split("\0"))
    for name, rows in files.items():
        relative_source(name)
        test_data = angular_report and family == "web" and name in ANGULAR_TEST_DATA_SUBJECTS
        if (language(name) != family and not test_data) or name not in tracked:
            raise ValueError("Unexpected native coverage subject")
        path = root / name
        if any(root.joinpath(*name.split("/")[:i]).is_symlink()
               for i in range(1, len(name.split("/")) + 1)) or not path.is_file():
            raise ValueError("Unsafe native coverage subject")
        raw = path.read_bytes()
        if raw != git(root, "show", "HEAD:" + name):
            raise ValueError("Native coverage source differs from committed bytes")
        raw.decode("utf-8-sig")
        length = len(raw.split(b"\n")) - int(raw.endswith(b"\n")) if raw else 0
        if any(line > length for line in rows):
            raise ValueError("Native line outside committed source")


def bind_manifest(root: Path, sha: str, tree: str, run: str, attempt: str) -> dict:
    validate_identity(sha, tree, run, attempt)
    if (git(root, "rev-parse", "HEAD").decode().strip() != sha
            or git(root, "rev-parse", "HEAD^{tree}").decode().strip() != tree):
        raise ValueError("Native manifest checkout identity differs")
    manifest = load_json(owned_file(root, MANIFEST))
    if (manifest.get("schemaVersion") != 1 or manifest.get("status") != "EVIDENCE_COMPLETE"
            or manifest.get("qualityStatus") != "NOT_EVALUATED"
            or manifest.get("releaseAdmission") != "NOT_EVALUATED"
            or any(manifest.get(k) != v for k, v in (
                ("sourceSha", sha), ("treeSha", tree), ("runId", run), ("attempt", attempt)))):
        raise ValueError("Missing current-run native manifest")
    native_policy = owned_file(root, "governance/native-coverage-evidence.json")
    if native_policy.read_bytes() != git(root, "show", sha + ":governance/native-coverage-evidence.json"):
        raise ValueError("Native coverage policy differs from committed bytes")
    if manifest.get("policySha256") != digest(native_policy):
        raise ValueError("Native manifest policy differs")
    reports = {}
    for item in manifest["reports"]:
        identity = item["id"]
        if identity in reports:
            raise ValueError("Duplicate manifest report")
        reports[identity] = item
    for identity, (_, relative, _) in COHORTS.items():
        item = reports.get(identity, {})
        path = owned_file(root, relative)
        if (item.get("path") != relative or item.get("sha256") != digest(path)
                or item.get("bytes") != path.stat().st_size):
            raise ValueError("Native report manifest mismatch")
    return reports


def compare_operational(original: dict, converted: dict) -> dict:
    def states(files):
        return {(name, line): count > 0 for name, rows in files.items()
                for line, count in rows.items()}
    a, b = states(original), states(converted)
    return {"originalOnlyLineRecords": len(a.keys() - b.keys()),
            "convertedOnlyLineRecords": len(b.keys() - a.keys()),
            "differentVisitStates": sum(a[k] != b[k] for k in a.keys() & b.keys()),
            "countedAsAdditionalCohort": False}


def summarize(changes: dict[str, set[int]], files: dict[str, dict[int, int]]) -> dict:
    measured = visited = 0
    for name, lines in changes.items():
        rows = files.get(name, {})
        matched = lines & rows.keys()
        measured += len(matched)
        visited += sum(rows[line] > 0 for line in matched)
    changed = sum(len(lines) for lines in changes.values())
    return {"changedFiles": len(changes), "changedLines": changed,
            "mappedChangedLines": measured, "visitedChangedLines": visited,
            "unvisitedChangedLines": measured - visited,
            "unclassifiedChangedLines": changed - measured,
            "filesWithoutNativePoints": sum(bool(lines) and not files.get(name)
                                            for name, lines in changes.items()),
            "visitedLineRatio": {"numerator": visited, "denominator": measured}
            if measured else None}


def proven_noncode_rows(raw: bytes) -> set[int]:
    """Identify only physical blank/comment rows outside substantive tokens.

    This is a diagnostic, not a native executable-line classification.
    Invalid or unsupported Python source yields no proven rows.
    """
    source = raw.decode("utf-8-sig").replace("\r\n", "\n")
    if "\r" in source:
        return set()
    try:
        parsed = ast.parse(source)
        tokens = list(tokenize.generate_tokens(io.StringIO(source).readline))
    except (SyntaxError, tokenize.TokenError):
        return set()

    structural = {tokenize.ENCODING, tokenize.ENDMARKER, tokenize.INDENT,
                  tokenize.DEDENT, tokenize.NEWLINE, tokenize.NL, tokenize.COMMENT}
    occupied = set()
    for token in tokens:
        if token.type not in structural:
            occupied.update(range(token.start[0], token.end[0] + 1))
    # Preserve whole multiline strings, including the literal and expression
    # regions of f-strings tokenized into separate parts by newer Python.
    for node in ast.walk(parsed):
        if isinstance(node, ast.JoinedStr) or (
                isinstance(node, ast.Constant) and isinstance(node.value, (str, bytes))):
            occupied.update(range(node.lineno, node.end_lineno + 1))

    result = set()
    for number, line in enumerate(source.split("\n"), 1):
        if number in occupied:
            continue
        text = line.lstrip(" \t\f")
        if not text or text.startswith("#"):
            result.add(number)
    return result


def python_gap_diagnostic(changes: dict[str, set[int]], files: dict[str, dict[int, int]],
                          read_source) -> dict:
    """Break down existing unmapped physical rows without modifying native counts."""
    details = []
    for name, lines in sorted(changes.items()):
        rows = files.get(name, {})
        mapped = lines & rows.keys()
        unmapped = lines - mapped
        proven = unmapped & proven_noncode_rows(read_source(name)) if unmapped else set()
        remaining = unmapped - proven
        unvisited = {line for line in mapped if rows[line] == 0}
        details.append({
            "path": name,
            "changedLines": len(lines),
            "mappedChangedLines": len(mapped),
            "unvisitedChangedLines": len(unvisited),
            "unclassifiedChangedLines": len(unmapped),
            "provenBlankOrCommentOnlyLines": sorted(proven),
            "remainingUnclassifiedLines": sorted(remaining),
            "unvisitedNativeLines": sorted(unvisited),
        })
    return {
        "status": "DIAGNOSTIC_ONLY_NOT_EXECUTABLE_DENOMINATOR",
        "nativeUnclassifiedLines": sum(row["unclassifiedChangedLines"] for row in details),
        "provenBlankOrCommentOnlyLines": sum(len(row["provenBlankOrCommentOnlyLines"]) for row in details),
        "remainingUnclassifiedLines": sum(len(row["remainingUnclassifiedLines"]) for row in details),
        "unvisitedNativeLines": sum(row["unvisitedChangedLines"] for row in details),
        "files": details,
    }



def reconcile_python_parser_gaps(root: Path, gap: dict, files: dict, analyze) -> dict:
    """Diagnostic-only reconciliation with a caller-supplied coverage analysis2.

    The original native counts and denominator remain unchanged. A parser
    statement in a file missing from the native report never becomes a hit.
    Other physical rows are not asserted to be nonexecutable.
    """
    rows = []
    for item in gap["files"]:
        if not item["changedLines"]:
            continue
        name = relative_source(item["path"])
        path = root / name
        raw = owned_file(root, name).read_bytes()
        length = len(raw.split(b"\n")) - int(raw.endswith(b"\n"))
        filename, statements, excluded, missing, _ = analyze(str(path))
        if Path(filename).resolve() != path.resolve():
            raise ValueError("Parser source identity differs")
        def line_set(values):
            if (not isinstance(values, list)
                    or any(type(n) is not int or not 1 <= n <= length for n in values)
                    or len(set(values)) != len(values)):
                raise ValueError("Invalid parser line inventory")
            return set(values)
        statements, excluded, missing = map(line_set, (statements, excluded, missing))
        if statements & excluded or missing - statements:
            raise ValueError("Parser statement and exclusion inventory differs")
        native = files.get(name, {})
        if name in files and (statements != set(native)
                              or missing != {line for line, hits in native.items() if not hits}):
            raise ValueError("Native report and parser execution data disagree: " + name)
        remaining = line_set(item["remainingUnclassifiedLines"])
        if remaining & native.keys():
            raise ValueError("Parser gap overlaps native report")
        rows.append({
            "path": name,
            "nativeReportPresent": name in files,
            "statementLinesWithoutNativeRecord": sorted(remaining & statements),
            "parserExcludedLines": sorted(remaining & excluded),
            "otherUnclassifiedPhysicalLines": sorted(remaining - statements - excluded),
        })
    totals = {key: sum(len(row[key]) for row in rows) for key in
              ("statementLinesWithoutNativeRecord", "parserExcludedLines",
               "otherUnclassifiedPhysicalLines")}
    if sum(totals.values()) != gap["remainingUnclassifiedLines"]:
        raise ValueError("Parser gap totals differ")
    return {"status": "PARSER_DIAGNOSTIC_ONLY_NOT_EXECUTABLE_DENOMINATOR",
            "remainingUnclassifiedLines": gap["remainingUnclassifiedLines"],
            **totals,
            "filesWithReconciledNativeReport": sum(row["nativeReportPresent"] for row in rows),
            "filesWithoutNativeReport": sum(not row["nativeReportPresent"] for row in rows),
            "files": rows}


def inventory(changes: dict, cohorts: dict, excluded: list[re.Pattern]) -> dict:
    included = {name: lines for name, lines in changes.items()
                if not any(pattern.fullmatch(name) for pattern in excluded)}
    if any(language(name) == "python" and not python_operational_path(name) for name in included):
        raise ValueError("Python outside audited operational roots requires scope review")
    combined = {"python": {}, "web": {}}
    summaries = {}
    for identity, (_, _, family) in COHORTS.items():
        files, disagreements = cohorts[identity]
        summaries[identity] = {"nativeFiles": len(files),
                               "nativeLineRecords": sum(map(len, files.values())),
                               "summaryMismatchFiles": disagreements}
        if identity == "angular":
            test_data = {name: rows for name, rows in files.items() if name in ANGULAR_TEST_DATA_SUBJECTS}
            summaries[identity].update({
                "nonLanguageTestDataFiles": sorted(test_data),
                "nonLanguageTestDataLineRecords": sum(map(len, test_data.values())),
                "nonLanguageTestDataVisitedLineRecords": sum(
                    visits > 0 for rows in test_data.values() for visits in rows.values()),
            })
        if identity == CONVERTED:
            continue
        if combined[family].keys() & files.keys():
            raise ValueError("Overlapping original native cohorts")
        combined[family].update(files)
    # The original and converted reports are compared, never added together.
    crosscheck = compare_operational(cohorts["node-operational"][0], cohorts[CONVERTED][0])
    families = {family: summarize({name: lines for name, lines in included.items()
                                    if language(name) == family}, files)
                for family, files in combined.items()}
    web_changes = {name: lines for name, lines in included.items() if language(name) == "web"}
    scopes = {
        "productWeb": summarize({name: lines for name, lines in web_changes.items()
                                 if product_web_path(name)}, combined["web"]),
        "nonProductWeb": summarize({name: lines for name, lines in web_changes.items()
                                    if not product_web_path(name)}, combined["web"]),
    }
    return {"status": "INVENTORY_COMPLETE", "qualityStatus": "NOT_EVALUATED",
            "releaseAdmission": "NOT_EVALUATED", "families": families,
            "coverageScopes": scopes,
            "excludedChangedFiles": len(changes) - len(included),
            "excludedChangedLines": sum(len(lines) for name, lines in changes.items()
                                       if name not in included),
            "cohorts": summaries, "operationalCrosscheck": crosscheck}


def validate_runner_cohort(files: dict, mismatch: int, receipt: dict, base: str,
                           changes: dict) -> None:
    if set(files) != {RUNNER_SUBJECT} or mismatch:
        raise ValueError("Unexpected runner LCOV scope or summary")
    if receipt.get("baseSha") != base:
        raise ValueError("Runner evidence base differs")
    expected = summarize({name: lines for name, lines in changes.items() if name == RUNNER_SUBJECT}, files)
    if receipt.get("changedLineInventory") != expected:
        raise ValueError("Runner changed-line inventory differs")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    reports = bind_manifest(root, sha, tree, run, attempt)
    python_scope = python_scope_inventory(git(root, "ls-tree", "-r", "--name-only", "-z", sha)
                                          .decode("utf-8").split("\0"))
    scope = owned_file(root, SCOPE)
    if scope.read_bytes() != git(root, "show", sha + ":" + SCOPE):
        raise ValueError("Scope differs from committed policy")
    exclusions = exclusion_patterns(scope.read_text(encoding="utf-8"))
    changes = changed_lines(root, args.base, sha, include=lambda name: language(name) is not None, pathspecs=())
    cohorts = {}
    for identity, (kind, relative, family) in COHORTS.items():
        path = owned_file(root, relative)
        files, mismatch = lcov(path) if kind == "lcov" else cobertura(path, root)
        validate_sources(root, files, family, angular_report=identity == "angular")
        if identity == "frontend-lint-runner":
            manifest = load_json(owned_file(root, MANIFEST))
            receipts = [entry for entry in manifest["receipts"]
                        if entry["id"] == "frontend-lint-runner-receipt"]
            receipt_path = owned_file(root, RUNNER_RECEIPT)
            if (len(receipts) != 1 or receipts[0]["path"] != RUNNER_RECEIPT
                    or receipts[0]["sha256"] != digest(receipt_path)
                    or receipts[0]["bindings"].get(relative) != digest(path)):
                raise ValueError("Runner receipt manifest binding mismatch")
            validate_runner_cohort(files, mismatch, load_json(receipt_path), args.base, changes)
        cohorts[identity] = files, mismatch
    result = inventory(changes, cohorts, exclusions)
    python_changes = {name: lines for name, lines in changes.items()
                      if language(name) == "python"
                      and not any(pattern.fullmatch(name) for pattern in exclusions)}
    python_files = {**cohorts["python"][0], **cohorts["gcp-python"][0]}
    gap = python_gap_diagnostic(python_changes, python_files,
                                lambda name: git(root, "show", sha + ":" + name))
    native = result["families"]["python"]
    if (gap["nativeUnclassifiedLines"] != native["unclassifiedChangedLines"]
            or gap["unvisitedNativeLines"] != native["unvisitedChangedLines"]
            or gap["provenBlankOrCommentOnlyLines"] + gap["remainingUnclassifiedLines"]
            != gap["nativeUnclassifiedLines"]):
        raise ValueError("Python gap diagnostic differs from native inventory")
    result["pythonGapDiagnostic"] = gap
    result["operationalPythonScope"] = python_scope
    result.update({"schemaVersion": 1, "metric": "NATIVE_CHANGED_LINE_INVENTORY",
                   "baseSha": args.base, "sourceSha": sha, "treeSha": tree,
                   "runId": run, "attempt": attempt, "scopeSha256": digest(scope),
                   "manifestSha256": digest(owned_file(root, MANIFEST)),
                   "reportSha256": {key: reports[key]["sha256"] for key in COHORTS}})
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, indent=2, sort_keys=True)
        stream.write("\n")
    print("Native Python and web changed-line inventory complete; quality NOT_EVALUATED")


if __name__ == "__main__":
    main()
