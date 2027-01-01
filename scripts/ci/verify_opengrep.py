"""Validate the two native outputs of a single pinned scan before publication."""
import hashlib
import json
import os
import re
import subprocess
import sys
import traceback
from collections import Counter
from pathlib import Path, PurePosixPath

ENGINE = "2.2.0"
RULES = "f1d2b562b414783763fd02a6ed2736eaed622efa"
RULE_INVENTORY = "e9ca0086e32789ecfb638c8cdd37f5b443acbe0d60b1f1ca2209586e0dcd6161"
LEVELS = {"INFO": "note", "WARNING": "warning", "ERROR": "error"}
SUFFIXES = (".cs", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs")
RULE_COUNT = 261  # Unique descriptors in the pinned pack after ID collisions.


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def product_files(tracked):
    files = {p for p in tracked if p.startswith(("src/", "frontend/src/", "frontend/public/"))
             and p.endswith(SUFFIXES)}
    for suffix in (".cs", ".ts", ".js"):
        require(any(p.endswith(suffix) for p in files), "missing product language")
    return files


def inventory_digest(levels):
    rows = []
    for key, level in levels.items():
        require(re.fullmatch(r"[A-Za-z0-9_.-]+", key) and level in LEVELS.values(),
                "invalid rule descriptor")
        rows.append(f"{key}\t{level}")
    return hashlib.sha256("\n".join(sorted(rows)).encode("ascii")).hexdigest()


def scope_counts(tracked, scanned):
    groups = {}
    for path in sorted(tracked):
        if not path.endswith(SUFFIXES):
            continue
        if path.startswith(("src/", "frontend/src/", "frontend/public/")):
            family = "product"
        elif path.startswith(("scripts/", ".github/")):
            family = "operations"
        elif path.startswith(("tests/", "test/")):
            family = "tests"
        elif path.startswith("coglatas-frontend/"):
            family = "retired"
        else:
            family = "other"
        key = family + PurePosixPath(path).suffix
        counts = groups.setdefault(key, {"tracked": 0, "scanned": 0})
        counts["tracked"] += 1
        counts["scanned"] += int(path in scanned)
    return groups


def validate(native, sarif, tracked, expected_rules=RULE_COUNT, expected_inventory=RULE_INVENTORY):
    require(native["version"] == ENGINE and native["errors"] == [] and native["skipped_rules"] == [],
            "scanner errors, skipped rules or wrong version")
    require(isinstance(native["paths"]["scanned"], list) and isinstance(native["results"], list),
            "invalid native collections")
    scanned = set(native["paths"]["scanned"])
    require(len(scanned) == len(native["paths"]["scanned"]) and all(
        isinstance(path, str) and path for path in scanned), "invalid scanned paths")
    product = product_files(tracked)
    skipped = native["paths"].get("skipped", [])
    require(isinstance(skipped, list) and all(isinstance(item["path"], str)
            and item["path"] not in product for item in skipped), "skipped product target")
    require(product <= scanned, f"missing {len(product - scanned)} product targets")
    run, = sarif["runs"]
    require(isinstance(run["results"], list), "invalid SARIF results")
    invocation, = run["invocations"]
    driver = run["tool"]["driver"]
    require(sarif["version"] == "2.1.0" and driver["name"] == "Opengrep"
            and driver["semanticVersion"] == ENGINE, "wrong SARIF producer")
    require(invocation["executionSuccessful"] is True and invocation["toolExecutionNotifications"] == []
            and invocation.get("toolConfigurationNotifications", []) == []
            and type(invocation.get("exitCode", 0)) is int and invocation.get("exitCode", 0) == 0 and "exitSignalName" not in invocation
            and "exitSignalNumber" not in invocation and "processStartFailureMessage" not in invocation,
            "incomplete invocation")
    rules = {r["id"]: r for r in driver["rules"]}
    require(len(rules) == len(driver["rules"]) == expected_rules, "unexpected rule inventory")

    levels = {key: rule["defaultConfiguration"]["level"] for key, rule in rules.items()}
    require(inventory_digest(levels) == expected_inventory, "unexpected rule identity or severity")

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
    seen_fingerprints = set()
    for finding in run["results"]:
        fingerprint = finding["fingerprints"]["matchBasedId/v1"]
        require(re.fullmatch(r"[a-f0-9]{128}_[0-9]+", fingerprint) and fingerprint not in seen_fingerprints,
                "invalid or duplicate SARIF identity")
        seen_fingerprints.add(fingerprint)
        rule_id = finding["ruleId"]
        require(rule_id in rules, "unknown SARIF rule")
        if "ruleIndex" in finding:
            index = finding["ruleIndex"]
            require(type(index) is int and 0 <= index < len(rules)
                    and driver["rules"][index]["id"] == rule_id, "conflicting SARIF rule index")
        suppressions = finding.get("suppressions", [])
        require(suppressions in ([], [{"kind": "inSource"}]), "invalid SARIF suppression")
        suppressed = bool(suppressions)
        row = records.pop(fingerprint, None)
        # OpenGrep 2.2.0 includes in-source suppressions in SARIF and omits them from JSON.
        require(row is not None or suppressed, "missing native finding")
        location, = finding["locations"]
        physical = location["physicalLocation"]
        path = physical["artifactLocation"]["uri"]
        require(path in tracked and path in scanned, "unattributed SARIF finding")
        if row is not None:
            require(row["check_id"] == rule_id and row["path"] == path, "conflicting finding identity")
            require(row["extra"]["is_ignored"] == suppressed, "conflicting suppression")
        region = {}
        for edge in ("start", "end"):
            for key, suffix in (("line", "Line"), ("col", "Column")):
                value = physical["region"][edge + suffix]
                require(type(value) is int and value > 0, "invalid SARIF location")
                if row is not None:
                    native_value = row[edge][key]
                    require(type(native_value) is int and native_value == value, "conflicting location")
                region[edge + suffix] = value
        require((region["startLine"], region["startColumn"]) <= (region["endLine"], region["endColumn"]),
                "reversed location")
        default = levels[rule_id]
        level = finding.get("level", default)
        require(level in ("none", "note", "warning", "error"), "invalid SARIF level")
        if row is not None:
            require(LEVELS.get(row["extra"]["severity"]) == level, "conflicting native severity")
        result = {
            "ruleId": rule_id,
            "level": level,
            "message": {"text": "OpenGrep finding for " + rule_id},
            "fingerprints": {"matchBasedId/v1": fingerprint},
            "locations": [{"physicalLocation": {
                "artifactLocation": {"uri": path, "uriBaseId": "%SRCROOT%"},
                "region": region}}],
        }
        if suppressed:
            result["suppressions"] = [{"kind": "inSource"}]
        results.append(result)
    require(not records, "missing SARIF findings")
    # Only forward descriptor fields bound to the reviewed inventory.
    driver = {"name": "Opengrep", "semanticVersion": ENGINE,
              "rules": [{"id": key, "defaultConfiguration": {"level": level}}
                        for key, level in levels.items()]}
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


def verify_clean_inputs():
    # The rules checkout is nested and deliberately untracked by the product repo.
    for root in (".", ".opengrep-upstream"):
        require(not git("-C", root, "status", "--porcelain", "--untracked-files=no"),
                "tracked inputs differ from checkout")
    require(not git("-C", ".opengrep-upstream", "ls-files", "--others", "--",
                    "csharp", "javascript", "typescript"), "untracked rule input")


def main():
    directory = Path(os.environ["RUNNER_TEMP"]) / "opengrep-report"
    if sys.argv[1:] == ["--failure-summary"]:
        print(json.dumps(failure_counts(json.loads((directory / "scan.json").read_bytes()))))
        sys.exit(1)
    verify_revision(os.environ["GITHUB_SHA"], git("rev-parse", "HEAD"),
                    git("-C", ".opengrep-upstream", "rev-parse", "HEAD"))
    verify_clean_inputs()
    tree = git("rev-parse", "HEAD^{tree}")
    tracked = set(git("ls-files", "-z").rstrip("\0").split("\0"))
    native = (directory / "scan.json").read_bytes()
    sarif = (directory / "native.sarif").read_bytes()
    scan = json.loads(native)
    report = validate(scan, json.loads(sarif), tracked)
    report["runs"][0]["properties"].update(revision=os.environ["GITHUB_SHA"], tree=tree,
                                          ruleInventorySha256=RULE_INVENTORY)
    publication = json.dumps(report).encode("utf-8")
    (directory / "results.sarif").write_bytes(publication)
    results = report["runs"][0]["results"]
    suppressed_count = sum("suppressions" in result for result in results)
    print(json.dumps({"revision": os.environ["GITHUB_SHA"], "engine": ENGINE, "rules": RULES,
                      "tree": tree, "ruleInventorySha256": RULE_INVENTORY,
                      "scope": scope_counts(tracked, set(scan["paths"]["scanned"])),
                      "productTargets": len(product_files(tracked)), "effectiveRules": RULE_COUNT,
                      "findings": len(results), "suppressedFindings": suppressed_count,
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
