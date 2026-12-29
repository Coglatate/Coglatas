"""Project local CI evidence onto bounded diagnostic fields."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path
from xml.etree.ElementTree import ParseError

from ci_safe_xml import parse_xml_bytes

MAX_REPORT_BYTES = 32 * 1024 * 1024
ROOT = Path(__file__).resolve().parents[2]
REPOSITORY = "https://github.com/Coglatate/Coglatas"
COMPILER_RULE = re.compile(r"(?:CS|TS|NG|NU|MSB|NETSDK)[0-9]{4,6}")
COMPILERS = {"CS": "Roslyn", "TS": "TypeScript", "NG": "Angular",
             "NU": "NuGet", "MSB": "MSBuild", "NETSDK": ".NET SDK"}
COMPILER_LINE = re.compile(
    r"(?P<path>.+?)\((?P<line>[1-9][0-9]{0,8}),(?P<column>[1-9][0-9]{0,8})\): "
    r"(?:fatal )?(?P<level>error|warning) (?P<rule>" + COMPILER_RULE.pattern + r"):"
)
TYPESCRIPT_LINE = re.compile(
    r"(?P<path>.+?):(?P<line>[1-9][0-9]{0,8}):(?P<column>[1-9][0-9]{0,8})"
    r" - (?P<level>error|warning) (?P<rule>TS[0-9]{4,6}):"
)
BUILD_LINE = re.compile(
    r"(?:(?P<path>.+?): )?(?P<level>error|warning) (?P<rule>(?:NU|MSB|NETSDK)[0-9]{4,6}):"
)
RULE_PREFIX = re.compile(r"[A-Z]+")
TRX_NS = "{http://microsoft.com/schemas/VisualStudio/TeamTest/2010}"
CONCLUSIONS = {"success", "failure", "skipped", "cancelled", "timed_out",
               "neutral", "action_required", "stale", "startup_failure", None}
KINDS = {"compiler", "sarif", "trx", "junit", "eslint", "postgresql", "opengrep-exit", "http-contract"}
PR_RELATIONSHIPS = {"candidate", "dependency", "comparison"}
HTTP_OPERATIONS = {"workspace-restore", "workspace-update"}
JUNIT_RUNNERS = {"playwright", "vitest"}
ESLINT_RULES = {"no-unused-vars", "@typescript-eslint/no-unused-vars",
                "@typescript-eslint/no-floating-promises", "@angular-eslint/component-selector"}
POSTGRES_STATES = {"08006": "connection-failure", "23503": "foreign-key-violation",
                   "23505": "unique-violation", "23514": "check-violation",
                   "40001": "serialization-failure", "40P01": "deadlock", "57P01": "admin-shutdown"}


def positive(value):
    return type(value) is int and 0 < value <= 2**53 - 1


def bounded_read(source):
    data = source.read(MAX_REPORT_BYTES + 1)
    if len(data) > MAX_REPORT_BYTES:
        raise ValueError("Evidence exceeds the input bound.")
    return data


def diagnostic(tool, rule, path, line, column, level, tracked, source_root=None):
    path = path.replace("\\", "/") if isinstance(path, str) else None
    if source_root and path and path.startswith(source_root + "/"):
        path = path[len(source_root) + 1:]
    line = line if positive(line) else None
    column = column if line is not None and positive(column) else None
    if path not in tracked:
        path, line, column = None, None, None
    return {
        "tool": tool, "rule": rule, "path": path, "line": line, "column": column,
        "category": level, "sourceBlob": tracked.get(path),
    }


def compiler_results(data, tracked, source_root):
    results = []
    for line in data.decode("utf-8-sig").splitlines():
        match = COMPILER_LINE.match(line) or TYPESCRIPT_LINE.match(line) or BUILD_LINE.match(line)
        if match:
            fields = match.groupdict()
            rule = fields["rule"]
            results.append(diagnostic(
                COMPILERS[RULE_PREFIX.match(rule)[0]], rule, fields["path"],
                int(fields["line"]) if "line" in fields else None,
                int(fields["column"]) if "column" in fields else None, fields["level"], tracked, source_root,
            ))
    return results


def sarif_results(data, tracked, allowed_rules):
    findings = []
    omitted = 0
    for run in json.loads(data)["runs"]:
        driver = run.get("tool", {}).get("driver", {}).get("name")
        tool = "Qodana" if driver == "QDNETC" else None
        qodana_root = run.get("originalUriBaseIds", {}).get("solutionDir", {}).get("uri")
        for result in run.get("results", []):
            rule = result.get("ruleId")
            if not isinstance(rule, str) or (
                rule not in allowed_rules and not COMPILER_RULE.fullmatch(rule)
            ):
                omitted += 1
                continue
            level = result.get("level")
            if level not in ("error", "warning", "note", "none"):
                level = "unspecified"
            locations = result.get("locations") or [{}]
            for location in locations:
                physical = location.get("physicalLocation", {})
                artifact = physical.get("artifactLocation", {})
                region = physical.get("region", {})
                base = artifact.get("uriBaseId")
                project_relative = tool == "Qodana" and base == "solutionDir" and qodana_root == "file:///data/project/"
                path = artifact.get("uri") if not base or project_relative else None
                findings.append(diagnostic(
                    tool, rule, path, region.get("startLine"), region.get("startColumn"),
                    level, tracked,
                ))
    return findings, omitted


def test_counts(kind, data):
    root = parse_xml_bytes(data)
    counts = Counter()
    if kind == "trx" and root.tag == TRX_NS + "TestRun":
        nodes = root.findall("./" + TRX_NS + "Results/" + TRX_NS + "UnitTestResult")
        counters = root.find("./" + TRX_NS + "ResultSummary/" + TRX_NS + "Counters")
        if not nodes and (counters is None or counters.get("total") != "0"):
            raise ValueError("TRX does not establish zero discovery.")
        for node in nodes:
            outcome = node.get("outcome")
            counts[{"Passed": "passed", "Failed": "failed", "NotExecuted": "skipped",
                    "Aborted": "aborted"}.get(outcome, "other")] += 1
    elif kind == "junit" and root.tag in ("testsuites", "testsuite"):
        for node in root.iter("testcase"):
            outcome = next((tag for tag in ("error", "failure", "skipped")
                            if node.find(tag) is not None), "passed")
            counts[{"error": "error", "failure": "failed"}.get(outcome, outcome)] += 1
        if not counts and any(suite.get("tests", "0") != "0"
                              for suite in root.iter("testsuite")):
            raise ValueError("JUnit test counts do not match the evidence.")
    else:
        raise ValueError("Unknown test report root.")
    return dict(sorted(counts.items()))


def eslint_results(data, tracked, source_root):
    findings = []
    omitted = 0
    results = json.loads(data)
    if not isinstance(results, list):
        raise ValueError("Invalid ESLint result array.")
    for result in results:
        if not isinstance(result["messages"], list):
            raise ValueError("Invalid ESLint message array.")
        for message in result["messages"]:
            rule = message.get("ruleId")
            if rule is None and message.get("fatal") is True:
                rule = "parse-error"
            elif not isinstance(rule, str) or rule not in ESLINT_RULES:
                omitted += 1
                continue
            severity = message.get("severity")
            level = {1: "warning", 2: "error"}.get(severity) if type(severity) is int else None
            findings.append(diagnostic("ESLint", rule, result.get("filePath"), message.get("line"),
                                       message.get("column"), level or "unspecified", tracked, source_root))
    return findings, omitted


def recurring_diagnostics(diagnostics):
    candidates = {}
    for row in diagnostics:
        if not row["tool"] or not row["sourceBlob"] or row["line"] is None:
            continue
        identity = tuple(row[field] for field in (
            "tool", "rule", "category", "path", "sourceBlob", "line", "column"
        ))
        candidates.setdefault(identity, []).append(row)
    return [
        {"confidence": "same-source-location", "rootCause": "unresolved",
         "fingerprints": sorted(row["fingerprint"] for row in rows)}
        for rows in candidates.values() if len({row["runId"] for row in rows}) > 1
    ]


def summarize(entries, tracked_by_revision, allowed_rules):
    reports = []
    groups = {}
    seen = set()
    for entry in entries:
        revision = entry["revision"]
        kind = entry["kind"]
        identity = tuple(entry[field] for field in ("runId", "attempt", "jobId", "step"))
        conclusion = entry["conclusion"]
        if (not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{40}", revision)
                or not all(map(positive, identity))
                or kind not in KINDS or conclusion not in CONCLUSIONS):
            raise ValueError("Invalid report identity.")
        run_id, attempt, job_id, step = identity
        key = (revision, *identity, kind)
        if key in seen:
            raise ValueError("Duplicate report identity.")
        seen.add(key)
        report = {
            "revision": revision, "runId": run_id, "attempt": attempt, "jobId": job_id,
            "step": step, "format": kind, "conclusion": conclusion,
            "evidenceUrl": f"{REPOSITORY}/actions/runs/{run_id}/job/{job_id}",
        }
        for field in ("workflowId", "pullRequest"):
            if field in entry:
                if not positive(entry[field]):
                    raise ValueError("Invalid workflow or pull request identity.")
                report[field] = entry[field]
        if "prRelationship" in entry:
            relationship = entry["prRelationship"]
            if "pullRequest" not in report or relationship not in PR_RELATIONSHIPS:
                raise ValueError("Invalid pull request relationship.")
            report["prRelationship"] = relationship
        if "jobConclusion" in entry:
            if entry["jobConclusion"] not in CONCLUSIONS:
                raise ValueError("Invalid job conclusion.")
            report["jobConclusion"] = entry["jobConclusion"]
        if "runner" in entry:
            if kind != "junit" or entry["runner"] not in JUNIT_RUNNERS:
                raise ValueError("Invalid JUnit report runner.")
            report["runner"] = entry["runner"]
        reports.append(report)
        if conclusion in ("skipped", "cancelled"):
            report["evidence"] = "not-applicable"
            continue
        if kind == "opengrep-exit":
            code = entry.get("exitCode")
            report["evidence"] = "present" if type(code) is int and 0 <= code <= 255 else "missing"
            if report["evidence"] == "present":
                report["category"] = {0: "completed-scan", 3: "incomplete-scan"}.get(code, "scanner-exit")
                report["exitCode"] = code
            continue
        if kind == "postgresql":
            state = entry.get("sqlState")
            if isinstance(state, str) and state in POSTGRES_STATES:
                report.update(evidence="present", sqlState=state, category=POSTGRES_STATES[state],
                              confidence="observation", rootCause="unresolved")
            else:
                report["evidence"] = "missing" if state is None else "unclassified"
            continue
        if kind == "http-contract":
            operation = entry.get("operation")
            actual = entry.get("actualStatus")
            check = entry.get("check", "response-status")
            if check == "negative-request":
                status_field = "expectedRejectionStatuses"
                matched, unmatched = "expected-rejection", "unexpected-acceptance"
            elif check == "response-status":
                status_field = "declaredStatuses"
                matched, unmatched = "declared-response", "undocumented-response"
            else:
                report["evidence"] = "invalid"
                continue
            statuses = entry.get(status_field)
            if (operation not in HTTP_OPERATIONS or not http_status(actual)
                    or not isinstance(statuses, list) or not all(map(http_status, statuses))):
                report["evidence"] = "invalid"
                continue
            report.update(evidence="present", operation=operation, actualStatus=actual, check=check)
            report[status_field] = sorted(set(statuses))
            report["category"] = matched if actual in statuses else unmatched
            # An HTTP observation by itself cannot establish why the response occurred.
            report["confidence"] = "observation"
            report["rootCause"] = "unresolved"
            continue
        path = entry.get("path")
        if path is None:
            report["evidence"] = "missing"
            continue
        try:
            with Path(path).open("rb") as source:
                data = bounded_read(source)
            if kind in ("compiler", "eslint"):
                source_root = entry.get("sourceRoot")
                if source_root is not None:
                    source_root = source_root.replace("\\", "/").rstrip("/")
                    if not re.fullmatch(r"(?:[A-Za-z]:)?/[^/]+(?:/[^/]+)*", source_root):
                        raise ValueError("Invalid compiler or ESLint source root.")
                tracked = tracked_by_revision(revision)
                if kind == "compiler":
                    rows, omitted = compiler_results(data, tracked, source_root), 0
                else:
                    rows, omitted = eslint_results(data, tracked, source_root)
            elif kind == "sarif":
                rows, omitted = sarif_results(data, tracked_by_revision(revision), allowed_rules)
            else:
                counts = test_counts(kind, data)
                report["evidence"] = "present"
                report["counts"] = counts
                report["category"] = "test-results" if counts else "zero-discovery"
                continue
        except FileNotFoundError:
            report["evidence"] = "missing"
            continue
        except (OSError, ValueError, TypeError, KeyError, AttributeError, ParseError):
            report["evidence"] = "invalid"
            continue
        report.update(evidence="present", diagnosticCount=len(rows), omittedRuleCount=omitted)
        for row in rows:
            # With no verified location, retain per-step counts without cross-job grouping.
            signature = (revision, run_id, attempt, kind, row["tool"] or "", row["rule"], row["category"],
                         row["path"] or "", row["line"] or 0, row["column"] or 0)
            if row["line"] is None or row["tool"] is None:
                signature += (job_id, step)
            group = groups.setdefault(signature, {
                "revision": revision, "runId": run_id, "attempt": attempt, "format": kind,
                **row, "occurrences": Counter(),
            })
            group["occurrences"][job_id, step] += 1
    reports.sort(key=lambda row: (
        row["revision"], row["runId"], row["attempt"], row["jobId"], row["step"], row["format"]
    ))
    diagnostics = []
    for signature, group in sorted(groups.items()):
        fingerprint = json.dumps(signature, separators=(",", ":"), ensure_ascii=True)
        group["fingerprint"] = hashlib.sha256(fingerprint.encode("ascii")).hexdigest()
        group["confidence"] = ("location-match" if group["line"] is not None and group["tool"]
                               else "step-only")
        group["rootCause"] = "unresolved"
        group["occurrences"] = [
            {"jobId": job, "step": step, "count": count}
            for (job, step), count in sorted(group["occurrences"].items())
        ]
        diagnostics.append(group)
    return {"schemaVersion": 1, "repository": REPOSITORY, "reports": reports, "diagnostics": diagnostics,
            "similarAcrossRuns": recurring_diagnostics(diagnostics)}


def http_status(value):
    return type(value) is int and 100 <= value <= 599


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compact", action="store_true", help="Emit JSON without formatting whitespace.")
    parser.add_argument("--qodana-guard", type=Path, help="Include a local Qodana guard manifest.")
    args = parser.parse_args()
    tracked = {}

    def tracked_by_revision(revision):
        if revision not in tracked:
            output = subprocess.check_output(
                ["git", "ls-tree", "-r", "-z", revision],
                cwd=ROOT, stderr=subprocess.DEVNULL,
            )
            files = {}
            for row in output.decode("utf-8", errors="surrogateescape").split("\0"):
                if row:
                    info, path = row.split("\t", 1)
                    _, kind, oid = info.split(" ")
                    if kind == "blob":
                        files[path] = oid
            tracked[revision] = files
        return tracked[revision]

    try:
        entries = json.loads(bounded_read(sys.stdin.buffer))
        baseline = ROOT / "scripts/quality/qodana-rule-baseline.json"
        rules = set(json.loads(baseline.read_bytes())["ruleBudgets"])
        rules.add("UseWithExpressionToCopyRecord")
        result = summarize(entries, tracked_by_revision, rules)
        if args.qodana_guard is not None:
            with args.qodana_guard.open("rb") as source:
                guard_input = bounded_read(source)
            guard_summary = subprocess.run(
                ["node", str(Path(__file__).with_name("summarize-qodana-guard.mjs"))],
                input=guard_input, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=30, check=True,
            )
            result["qodanaGuard"] = json.loads(guard_summary.stdout)
        options = {"separators": (",", ":")} if args.compact else {"indent": 2}
        print(json.dumps(result, **options))
    except (OSError, ValueError, TypeError, KeyError, RecursionError, subprocess.SubprocessError):
        print("Unable to summarize the supplied CI evidence.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
