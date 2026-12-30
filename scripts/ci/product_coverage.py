"""Advisory projection of the existing Linux OpenCover and Angular LCOV producers."""
from __future__ import annotations

from collections import Counter, defaultdict
from hashlib import sha256
from importlib import import_module
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from ci_safe_xml import parse_xml_file
from verify_angular_coverage_scope import digest, inventory, lcov, product_web_path

dotnet = import_module("verify-sonar-dotnet-coverage")
ROOT = Path(__file__).resolve().parents[2]


def require(valid, message):
    if not valid:
        raise ValueError(message)


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.PIPE).decode("utf-8").rstrip("\n")


def revision_identity(root, event, payload, tested):
    """Resolve only immutable event SHAs. Never substitute today's base for a tested parent."""
    require(re.fullmatch("[a-f0-9]{40}", tested) and git(root, "rev-parse", "HEAD") == tested, "wrong checkout")
    tree = git(root, "rev-parse", "HEAD^{tree}")
    if event == "pull_request":
        pr = payload["pull_request"]
        base, head = pr["base"]["sha"], pr["head"]["sha"]
        require(git(root, "show", "-s", "--format=%P", tested).split() == [base, head], "wrong merge parents")
    elif event == "merge_group":
        group = payload["merge_group"]
        base, head = group["base_sha"], group["head_sha"]
        require(re.fullmatch("[a-f0-9]{40}", base) and base != head and head == tested, "wrong group")
        git(root, "merge-base", "--is-ancestor", base, tested)
    elif event == "workflow_dispatch":
        require(payload["ref"] in ("main", "refs/heads/main"), "only Main snapshots")
        base = head = tested
    else:
        raise ValueError("unsupported evidence event")
    return dict(event=event, base=base, head=head, tested=tested, tree=tree)


def family(path):
    if path.startswith("src/") and path.endswith(".cs") and not {"obj", "bin"}.intersection(path.split("/")):
        return "dotnet"
    if product_web_path(path):
        return "angular"
    return None


def changes(root, base, tested):
    """Use blob pairs so a rename does not count unchanged lines as new."""
    records = git(root, "diff", "--raw", "-z", "--no-abbrev", "--no-ext-diff", "--no-textconv",
                  "--find-renames", base, tested, "--").split("\0")
    it = iter(records)
    changed, stats = {}, Counter()
    for header in it:
        if not header:
            break
        old_mode, mode, before, after, status = header.split()
        old = next(it)
        path = next(it) if status.startswith("R") else old
        if status == "D" or (status.startswith("R") and not family(path)):
            if family(old):
                stats["deleted"] += 1
            continue
        if not family(path):
            continue
        require(mode in {"100644", "100755"} and status[0] in "AMR", "unsupported product change")
        if status.startswith("R"):
            stats["renamed"] += 1
        if status == "A" or family(old) != family(path):
            blob = subprocess.check_output(["git", "cat-file", "blob", after], cwd=root)
            require(b"\0" not in blob, "unsupported binary addition")
            lines = set(range(1, blob.count(b"\n") + int(bool(blob) and not blob.endswith(b"\n")) + 1))
        else:
            require(old_mode[1:] in {"100644", "100755"}, "unsupported original mode")
            patch = git(root, "diff", "--no-color", "--no-ext-diff", "--no-textconv",
                        "--unified=0", before, after)
            lines = set()
            for start, count in re.findall(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+)?)? @@", patch, re.M):
                lines.update(range(int(start), int(start) + int(count or 1)))
            require(before == after or "@@ " in patch, "unsupported binary change")
        changed[path] = lines
    return changed, dict(stats)


def measurements(root, xml, angular, receipt):
    tracked = set()
    for item in git(root, "ls-tree", "-rz", "HEAD", "--", "src", "frontend").split("\0"):
        if item.startswith(("100644 blob ", "100755 blob ")):
            tracked.add(item.split("\t", 1)[1])
    scope = inventory(angular, tracked)
    rows, disagreements = lcov(angular)
    require(not disagreements, "LCOV summary conflict")
    lines = {path: {line: hits > 0 for line, hits in values.items()}
             for path, values in rows.items() if product_web_path(path)}
    branches = defaultdict(Counter)
    points = dotnet.native_production_points(xml, root, tracked)
    visited = sequences = 0
    sources = set()
    for (kind, _, _, _, path, line, *_), hit in points.items():
        # Both incumbent Booleans and the #3466 visit counts project to hit states.
        hit = bool(hit)
        if kind == "SequencePoint":
            sources.add(path)
            sequences += 1
            file = lines.setdefault(path, {})
            file[line] = file.get(line, False) or hit
            visited += hit
        else:
            branches[path][line, hit] += 1
    require(visited and all(type(receipt[key]) is int and receipt[key] == count for key, count in (
        ("visitedSequencePoints", visited), ("sequencePoints", sequences), ("productionFiles", len(sources))
    )), "sequence inventory differs from producer")
    for path in lines.keys() | branches.keys():
        last = max([*lines.get(path, {}), *(n for n, _ in branches.get(path, {}))], default=0)
        with (root / path).open("rb") as source:
            require(last <= sum(1 for _ in source), "measurement outside source")
    return lines, branches, scope["nonProduct"]["files"]


def summarize(lines, branches, changed):
    totals = {key: Counter() for key in ("dotnet", "angular")}
    for path in lines.keys() | changed.keys() | branches.keys():
        result = totals[family(path)]
        added, counted = changed.get(path, set()), lines.get(path, {})
        measured = added.intersection(counted)
        result.update(lines=len(counted), covered=sum(counted.values()), changed=len(added),
                      measured=len(measured), coveredChanged=sum(counted[n] for n in measured),
                      unmapped=len(added - measured))
        if family(path) == "dotnet":
            for (n, hit), count in branches.get(path, {}).items():
                result.update(branchPoints=count, hitBranchPoints=count * hit,
                              changedBranchPoints=count * (n in added),
                              hitChangedBranchPoints=count * (n in added and hit))
    return totals


def projection(lines):
    """An exact per-file line and hit-state commitment, independent of native percentages."""
    return {path: sha256(json.dumps(sorted(rows.items())).encode()).hexdigest()
            for path, rows in lines.items() if rows}


def compare_baseline(root, base, candidate):
    """Compare two already validated snapshots. Never fetch or guess a replacement base."""
    require(base["event"] == "workflow_dispatch" and candidate["event"] in ("pull_request", "merge_group")
            and base["tested"] == base["head"] == base["base"] == candidate["base"]
            and base["tree"] == git(root, "rev-parse", candidate["base"] + "^{tree}")
            and candidate["tree"] == git(root, "rev-parse", candidate["tested"] + "^{tree}"),
            "unrelated baseline")
    summary = {}
    for kind in ("dotnet", "angular"):
        before, after = base["totals"][kind], candidate["totals"][kind]
        for record in (before, after):
            require(type(record["lines"]) is int and type(record["covered"]) is int
                    and 0 < record["covered"] <= record["lines"], "invalid denominator")
        summary[kind] = {
            "before": [before["covered"], before["lines"]],
            "after": [after["covered"], after["lines"]],
            "lowerRatio": after["covered"] * before["lines"] < before["covered"] * after["lines"],
            "denominator": "REVIEW_REQUIRED" if before["lines"] != after["lines"] else "SAME_SIZE_ONLY",
        }
    return summary


def compare_import(snapshot, observed, project, analysis):
    """Compare a restricted offline export. No credentials or live analyzer access."""
    require(snapshot["event"] == "workflow_dispatch" and snapshot["tested"] == snapshot["head"]
            and snapshot["tested"] == snapshot["base"] and observed["ref"] == "refs/heads/main"
            and observed["scope"] == "product" and observed["complete"] is True
            and observed["status"] == "SUCCESS" and project and analysis
            and observed["analysis"] == analysis and observed["project"] == project, "untrusted analysis")
    for name in ("tested", "tree", "reports"):
        require(observed[name] == snapshot[name], "analysis provenance mismatch")
    expected = snapshot["projection"]
    require({family(path) for path in expected} == {"dotnet", "angular"}, "missing product family")
    actual = {}
    for row in observed["files"]:
        path = row["path"]
        require(path in expected and path not in actual, "unexpected or duplicate source")
        actual[path] = {}
        for number, hits in row["lines"]:
            require(type(number) is int and number > 0 and number not in actual[path]
                    and type(hits) is int and hits >= 0, "invalid imported line")
            actual[path][number] = hits > 0
    require(projection(actual) == expected, "incomplete or divergent line import")
    return "MATCHED_LINE_STATES_ONLY"


def read_json(path):
    def unique(pairs):
        value = dict(pairs)
        require(len(value) == len(pairs), "conflicting JSON")
        return value
    return json.loads(path.read_bytes(), object_pairs_hook=unique)


def evaluate(root, identity, run, attempt, frontend, folder):
    xml, trx = folder / "verified.opencover.xml", folder / "backend-tests.trx"
    angular = root / "frontend/coverage/frontend/lcov.info"
    receipt = read_json(folder / "receipt.json")
    binaries = read_json(folder / "binary-provenance.json")
    require(receipt["sourceSha"] == binaries["sourceSha"] == identity["tested"]
            and receipt["treeSha"] == identity["tree"] and binaries["runId"] == run
            and binaries["attempt"] == attempt and binaries["productionBinariesUnchanged"] is True
            and binaries["trxSha256"] == digest(trx) and receipt["reportSha256"] == digest(xml),
            "wrong backend receipt")
    require(frontend["identity"] == identity and frontend["run"] == run and frontend["attempt"] == attempt
            and frontend["digest"] == digest(angular), "wrong Angular receipt")
    counters = parse_xml_file(trx).find("./{*}ResultSummary/{*}Counters")
    require(counters is not None and int(counters.get("executed", "0")) > 0
            and type(frontend["tests"]) is int and frontend["tests"] > 0, "no executed tests")
    git(root, "diff", "--quiet", "HEAD", "--", "src", "frontend/src", "frontend/public")
    changed, moves = changes(root, identity["base"], identity["tested"])
    lines, branches, excluded = measurements(root, xml, angular, receipt)
    require(receipt["reportSha256"] == digest(xml) and frontend["digest"] == digest(angular),
            "report changed")
    return {**identity, "run": run, "attempt": attempt, "mode": "REPORT_ONLY",
            "reports": {"angular": frontend["digest"], "dotnet": receipt["reportSha256"]},
            "angularTests": frontend["tests"], "backendExecuted": int(counters.get("executed")),
            "totals": summarize(lines, branches, changed), "paths": moves, "excludedAngularFiles": excluded,
            "baseline": "BLOCKED_WITHOUT_MATCHED_BASE_REPORTS", "projection": projection(lines)}


def main():
    env = os.environ
    event = env["GITHUB_EVENT_NAME"]
    identity = revision_identity(ROOT, event, read_json(Path(env["GITHUB_EVENT_PATH"])), env["GITHUB_SHA"])
    if event == "workflow_dispatch":
        require(env["GITHUB_REF"] == "refs/heads/main", "wrong Main ref")
    run, attempt = env["GITHUB_RUN_ID"], env["GITHUB_RUN_ATTEMPT"]
    temp = Path(env["RUNNER_TEMP"])
    receipt = temp / "angular-product.json"
    if sys.argv[1:] == ["capture"]:
        stats = read_json(temp / "angular-product-tests.json")
        count = stats["numPassedTests"]
        require(type(count) is int and count > 0 and stats["success"] is True
                and count == stats["numTotalTests"], "incomplete Angular tests")
        receipt.write_text(json.dumps(dict(identity=identity, run=run, attempt=attempt, tests=count,
                                           digest=digest(ROOT / "frontend/coverage/frontend/lcov.info"))))
        return
    require(sys.argv[1:] == ["report"], "unknown operation")
    result = evaluate(ROOT, identity, run, attempt, read_json(receipt), ROOT / "artifacts/sonar-dotnet")
    if env.get("QE_VALIDATED_BASE"):
        result["baseline"] = compare_baseline(ROOT, read_json(Path(env["QE_VALIDATED_BASE"])), result)
    (temp / "product-coverage.json").write_text(json.dumps(result, sort_keys=True))
    # Paths and line commitments stay on the runner.
    del result["projection"]
    print(json.dumps({**result, "workflow": env["GITHUB_WORKFLOW_SHA"]}, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(f"BLOCKED product coverage evidence ({type(error).__name__})")
