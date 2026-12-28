"""Project local CI evidence onto bounded diagnostic fields."""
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
COMPILER_RULE = re.compile(r"(?:CS|TS|NG)[0-9]{4,6}")
COMPILERS = {"CS": "Roslyn", "TS": "TypeScript", "NG": "Angular"}
COMPILER_LINE = re.compile(
    r"(?P<path>.+?)\((?P<line>[1-9][0-9]{0,8}),(?P<column>[1-9][0-9]{0,8})\): "
    r"(?:fatal )?(?P<level>error|warning) (?P<rule>(?:CS|TS|NG)[0-9]{4,6}):"
)
TRX_NS = "{http://microsoft.com/schemas/VisualStudio/TeamTest/2010}"
CONCLUSIONS = {"success", "failure", "skipped", "cancelled", "timed_out", None}
KINDS = {"compiler", "sarif", "trx", "junit", "opengrep-exit"}


def positive(value):
    return type(value) is int and 0 < value <= 2**53 - 1


def bounded_read(source):
    data = source.read(MAX_REPORT_BYTES + 1)
    if len(data) > MAX_REPORT_BYTES:
        raise ValueError("Evidence exceeds the input bound.")
    return data


def diagnostic(tool, rule, path, line, column, level, tracked):
    path = path.replace("\\", "/") if isinstance(path, str) else None
    line = line if positive(line) else None
    column = column if line is not None and positive(column) else None
    if path not in tracked:
        path, line, column = None, None, None
    return {
        "tool": tool, "rule": rule, "path": path, "line": line, "column": column,
        "category": level,
    }


def compiler_results(data, tracked):
    results = []
    for line in data.decode("utf-8-sig").splitlines():
        match = COMPILER_LINE.match(line)
        if match:
            fields = match.groupdict()
            results.append(diagnostic(
                COMPILERS[fields["rule"][:2]], fields["rule"], fields["path"], int(fields["line"]),
                int(fields["column"]), fields["level"], tracked,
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


def summarize(entries, tracked_by_revision, allowed_rules):
    reports = []
    groups = {}
    seen = set()
    for entry in entries:
        revision = entry["revision"]
        kind = entry["kind"]
        identity = tuple(entry[field] for field in ("runId", "attempt", "jobId", "step"))
        conclusion = entry["conclusion"]
        if (not re.fullmatch(r"[0-9a-f]{40}", revision)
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
        path = entry.get("path")
        if path is None:
            report["evidence"] = "missing"
            continue
        try:
            with Path(path).open("rb") as source:
                data = bounded_read(source)
            if kind == "compiler":
                rows, omitted = compiler_results(data, tracked_by_revision(revision)), 0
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
    for _, group in sorted(groups.items()):
        group["occurrences"] = [
            {"jobId": job, "step": step, "count": count}
            for (job, step), count in sorted(group["occurrences"].items())
        ]
        diagnostics.append(group)
    return {"reports": reports, "diagnostics": diagnostics}


def main():
    tracked = {}

    def tracked_by_revision(revision):
        if revision not in tracked:
            output = subprocess.check_output(
                ["git", "ls-tree", "-r", "-z", "--name-only", revision],
                cwd=ROOT, stderr=subprocess.DEVNULL,
            )
            tracked[revision] = set(output.decode("utf-8", errors="surrogateescape").split("\0")) - {""}
        return tracked[revision]

    try:
        entries = json.loads(bounded_read(sys.stdin.buffer))
        baseline = ROOT / "scripts/quality/qodana-rule-baseline.json"
        rules = set(json.loads(baseline.read_bytes())["ruleBudgets"])
        rules.add("UseWithExpressionToCopyRecord")
        print(json.dumps(summarize(entries, tracked_by_revision, rules), indent=2))
    except (OSError, ValueError, TypeError, KeyError, subprocess.CalledProcessError):
        print("Unable to summarize the supplied CI evidence.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
