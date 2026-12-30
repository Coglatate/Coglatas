"""Validate the two native outputs of a single pinned scan before publication."""
import hashlib
import json
import os
import re
import subprocess
import sys
import traceback
from collections import Counter
from pathlib import Path

ENGINE = "2.2.0"
RULES = "f1d2b562b414783763fd02a6ed2736eaed622efa"
RULE_COUNT = 261  # Unique descriptors in the pinned pack after ID collisions.


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def product_files(tracked):
    files = {p for p in tracked if p.startswith(("src/", "frontend/src/", "frontend/public/"))
             and p.endswith((".cs", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs"))}
    for suffix in (".cs", ".ts", ".js"):
        require(any(p.endswith(suffix) for p in files), "missing product language")
    return files


def validate(native, sarif, tracked, expected_rules=RULE_COUNT):
    require(native["version"] == ENGINE and native["errors"] == [] and native["skipped_rules"] == [],
            "scanner errors, skipped rules or wrong version")
    require(isinstance(native["paths"]["scanned"], list) and isinstance(native["results"], list),
            "invalid native collections")
    scanned = set(native["paths"]["scanned"])
    product = product_files(tracked)
    require(product <= scanned, f"missing {len(product - scanned)} product targets")
    run, = sarif["runs"]
    require(isinstance(run["results"], list), "invalid SARIF results")
    invocation, = run["invocations"]
    driver = run["tool"]["driver"]
    require(sarif["version"] == "2.1.0" and driver["name"] == "Opengrep"
            and driver["semanticVersion"] == ENGINE, "wrong SARIF producer")
    require(invocation["executionSuccessful"] is True and invocation["toolExecutionNotifications"] == []
            and invocation.get("toolConfigurationNotifications", []) == []
            and invocation.get("exitCode", 0) == 0 and "exitSignalName" not in invocation
            and "exitSignalNumber" not in invocation and "processStartFailureMessage" not in invocation,
            "incomplete invocation")
    rules = {r["id"]: r for r in driver["rules"]}
    require(len(rules) == len(driver["rules"]) == expected_rules, "unexpected rule inventory")

    records = {}
    for row in native["results"]:
        extra = row["extra"]
        fingerprint = extra["fingerprint"]
        require(re.fullmatch(r"[a-f0-9]{128}_[0-9]+", fingerprint) and fingerprint not in records,
                "invalid or duplicate native identity")
        require(row["check_id"] in rules and row["path"] in scanned and row["path"] in tracked,
                "unattributed finding")
        require(type(extra["is_ignored"]) is bool, "invalid suppression")
        records[fingerprint] = row

    # Construct a minimal publication copy. Raw messages and snippets can include source.
    results = []
    for finding in run["results"]:
        fingerprint = finding["fingerprints"]["matchBasedId/v1"]
        row = records.pop(fingerprint, None)
        require(row and row["check_id"] == finding["ruleId"], "conflicting finding identity")
        location, = finding["locations"]
        physical = location["physicalLocation"]
        require(physical["artifactLocation"]["uri"] == row["path"], "conflicting source")
        region = {}
        for edge in ("start", "end"):
            for key, suffix in (("line", "Line"), ("col", "Column")):
                value = row[edge][key]
                require(type(value) is int and value > 0 and physical["region"][edge + suffix] == value,
                        "conflicting location")
                region[edge + suffix] = value
        require((region["startLine"], region["startColumn"]) <= (region["endLine"], region["endColumn"]),
                "reversed location")
        default = rules[row["check_id"]].get("defaultConfiguration", {}).get("level", "warning")
        level = finding.get("level", default)
        require(level in ("none", "note", "warning", "error"), "invalid SARIF level")
        result = {
            "ruleId": row["check_id"],
            "level": level,
            "message": {"text": "OpenGrep finding for " + row["check_id"]},
            "fingerprints": {"matchBasedId/v1": fingerprint},
            "locations": [{"physicalLocation": {
                "artifactLocation": {"uri": row["path"], "uriBaseId": "%SRCROOT%"},
                "region": region}}],
        }
        require(bool(finding.get("suppressions")) == row["extra"]["is_ignored"], "conflicting suppression")
        if row["extra"]["is_ignored"]:
            result["suppressions"] = [{"kind": "inSource"}]
        results.append(result)
    require(not records, "missing SARIF findings")
    # Driver descriptors come from the pinned external rules, independent of the target.
    return {"version": "2.1.0", "runs": [{
        "tool": {"driver": driver}, "results": results, "properties": {"ruleRevision": RULES},
        "invocations": [{"executionSuccessful": True, "toolExecutionNotifications": []}],
    }]}


def git(*args):
    return subprocess.check_output(["git", *args], text=True).rstrip("\n")


def verify_revision(sha, actual, rules):
    require(re.fullmatch("[a-f0-9]{40}", sha) and actual == sha and rules == RULES,
            "unexpected checkout or rules revision")


def failure_counts(native):
    # OpenGrep can provide free-form data. Only disclose fixed categories and totals.
    categories = {"Timeout", "PartialParsing", "Syntax error", "Parse error", "Rule parse error"}
    counts = Counter()
    for error in native["errors"]:
        kind = error["type"]
        if isinstance(kind, list) and kind:
            kind = kind[0]
        counts[kind if isinstance(kind, str) and kind in categories else "other"] += 1
    return dict(counts)


def main():
    directory = Path(os.environ["RUNNER_TEMP"]) / "opengrep-report"
    if sys.argv[1:] == ["--failure-summary"]:
        print(json.dumps(failure_counts(json.loads((directory / "scan.json").read_bytes()))))
        sys.exit(1)
    verify_revision(os.environ["GITHUB_SHA"], git("rev-parse", "HEAD"),
                    git("-C", ".opengrep-upstream", "rev-parse", "HEAD"))
    tracked = set(git("ls-files", "-z").split("\0"))
    native = (directory / "scan.json").read_bytes()
    sarif = (directory / "native.sarif").read_bytes()
    report = validate(json.loads(native), json.loads(sarif), tracked)
    publication = json.dumps(report).encode("utf-8")
    (directory / "results.sarif").write_bytes(publication)
    print(json.dumps({"revision": os.environ["GITHUB_SHA"], "engine": ENGINE, "rules": RULES,
                      "productTargets": len(product_files(tracked)), "effectiveRules": RULE_COUNT,
                      "findings": len(report["runs"][0]["results"]),
                      "jsonSha256": hashlib.sha256(native).hexdigest(),
                      "publicationSha256": hashlib.sha256(publication).hexdigest(),
                      "sarifSha256": hashlib.sha256(sarif).hexdigest()}))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Never print source data from an exception or an untrusted scanner output.
        line = traceback.extract_tb(error.__traceback__)[-1].lineno
        sys.exit(f"OpenGrep evidence rejected ({type(error).__name__}, line {line})")
