"""Read-only audit of pinned retained evidence. Never admits or merges a PR."""
from collections import Counter
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import subprocess
import sys
import xml.etree.ElementTree as ET
from zipfile import ZipFile

REPO = "Coglatate/Coglatas"
REPO_ID = 1261244608
BASE = "959d6775fe847aa574d2b205dcddc0a456b37553"
CASES = json.loads(r'''{"2546-entry":{"run":48898730201,"head":"306acd5223a31bd792006ad32f99dd7654f1982d","merge":"be34c47c44cd07e0f9c970e997d2cf1a3e0f5e5f","tree":"2a3e926dbd6709bb0881e9cfc7fc70f75c523714","mode":"entry","archives":[[16582370442,"projectide-pure-entry-ubuntu-24.04-1",1150103,"0a38b77acf8670551ab3cace49d82fed8951cc82c72b82b06090d7d81bf3683f"],[16581268901,"projectide-pure-entry-windows-latest-1",1150857,"33cce150e705259c9d540b209a876280db8b5b667dbf37c121333575adccfbeb"]]},"2552-entry":{"run":48898777210,"head":"3aa9ad5961f636d11845ecc3b7bb081da676f455","merge":"bb0f3153791f2b3b7cfedf162936b000468f2208","tree":"316dd2169036cb01bdc845d647c3daa41025ac37","mode":"entry","archives":[[16582117710,"projectide-pure-entry-ubuntu-24.04-1",1151960,"f4b384a101f9aece138a836beefe05e574577f7ee426ff11b35d83903708058c"],[16581268773,"projectide-pure-entry-windows-latest-1",1148902,"6ab72e4a568d3f8faf702c9848f4a01baae9fe66f8b0de3a7684b65b5bab3b74"]]}}''')
LIMIT = 64_000_000

def require(condition, message):
    if not condition:
        raise ValueError(message)

def gh(path):
    result = subprocess.run(["gh", "api", "--method", "GET", f"repos/{REPO}/{path}"],
                            capture_output=True, timeout=90)
    require(result.returncode == 0 and len(result.stdout) <= LIMIT, "Provider response unavailable or unbounded")
    return result.stdout

def read_json(raw):
    return json.loads(raw.decode("utf-8-sig"))

def digest(raw):
    return sha256(raw).hexdigest()

def open_archive(spec, candidate):
    ident, name, size, expected = spec
    meta = read_json(gh(f"actions/artifacts/{ident}"))
    run = meta["workflow_run"]
    require(meta["id"] == ident and meta["name"] == name and not meta["expired"]
            and meta["size_in_bytes"] == size and meta["digest"] == "sha256:" + expected,
            "Artifact metadata mismatch")
    require(run["id"] == candidate["run"] and run["head_sha"] == candidate["head"]
            and run["repository_id"] == run["head_repository_id"] == REPO_ID,
            "Artifact producer mismatch")
    raw = gh(f"actions/artifacts/{ident}/zip")
    require(len(raw) == size and digest(raw) == expected, "Provider ZIP digest mismatch")
    with ZipFile(BytesIO(raw)) as z:
        members = z.infolist()
        names = [item.filename for item in members]
        require(len(names) == len(set(names)) and sum(m.file_size for m in members) <= LIMIT,
                "Duplicate or unbounded archive members")
        require(all(not n.startswith("/") and ".." not in PurePosixPath(n).parts and "\\" not in n
                    for n in names) and z.testzip() is None, "Invalid archive member or CRC")
        return {m.filename: z.read(m) for m in members if not m.is_dir()}

def expected_execution_sha(candidate):
    """Supplemental producers explicitly checkout HEAD; ordinary CI tests its merge."""
    if candidate["mode"] in {"entry", "parity"}:
        return candidate["head"]
    if candidate["mode"] == "messaging":
        return candidate["merge"]
    raise ValueError("Unknown producer execution mode")

def require_source(observed, candidate):
    require(observed == expected_execution_sha(candidate), "Producer checkout identity mismatch")

def checked_source(candidate):
    head = read_json(gh("git/commits/" + candidate["head"]))
    require(head["sha"] == candidate["head"] and head["tree"]["sha"] == candidate["tree"],
            "Candidate HEAD tree mismatch")
    commit = read_json(gh("git/commits/" + candidate["merge"]))
    require(commit["sha"] == candidate["merge"] and commit["tree"]["sha"] == candidate["tree"]
            and [p["sha"] for p in commit["parents"]] == [BASE, candidate["head"]],
            "Original merge identity mismatch")
    run = read_json(gh(f"actions/runs/{candidate['run']}"))
    paths = {"entry": ".github/workflows/projectide-entry-isolated.yml",
             "parity": ".github/workflows/projectide-artifact-candidates.yml",
             "messaging": ".github/workflows/ci.yml"}
    require(run["head_sha"] == candidate["head"] and run["repository"]["id"] == REPO_ID
            and run["event"] == "pull_request" and run["path"] == paths[candidate["mode"]],
            "Workflow producer identity mismatch")
    require(len(run["pull_requests"]) == 1
            and run["pull_requests"][0]["head"]["sha"] == candidate["head"]
            and run["pull_requests"][0]["base"]["sha"] == BASE
            and run["pull_requests"][0]["base"]["ref"] == "projectide/integration-20261031",
            "Workflow PR source mismatch")
    require(run["status"] == "completed", "Incomplete source run")
    if candidate["mode"] != "messaging":
        require(run["run_attempt"] == 1 and run["conclusion"] == "success", "Source run not successful")
    else:
        require(run["run_attempt"] == 2 and run["conclusion"] == "failure", "Unexpected diagnostic run state")

def roster(raw):
    from projectide_core_isolated import inventory
    names = inventory(BytesIO(raw))
    root = ET.fromstring(raw)
    cases = sorted((r.attrib["testId"], r.attrib["testName"], r.attrib["outcome"])
                   for r in root.findall("{*}Results/{*}UnitTestResult"))
    require(len(cases) == len(names), "Raw TRX roster incomplete")
    return cases, names

def verify_entry(files, candidate, canonical):
    receipt = read_json(files["receipt.json"])
    require_source(receipt["integratedHead"], candidate)
    require_source(receipt["verificationCommit"], candidate)
    require(receipt["integratedTree"] == candidate["tree"]
            and receipt["mode"] == "INTEGRATED_PROJECTIDE_CANDIDATE"
            and receipt["executionScope"] == "PURE_CORE_ONLY" and receipt["adoptionCredit"] is False,
            "Entry source receipt mismatch")
    declared = receipt["artifactSha256"]
    require(set(declared) == set(files) - {"receipt.json"}, "Entry payload inventory mismatch")
    require(all(digest(files[name]) == expected for name, expected in declared.items()), "Entry payload digest mismatch")
    baseline = read_json((canonical / "tests/ci/projectide_integration_inventory.json").read_bytes())
    entry_baseline = read_json((canonical / "tests/Coglatas.ProjectIde.Entry.Tests/retained-test-identities.v1.json").read_bytes())
    from projectide_entry_isolated import require_pure_projectide_inventory, require_retained_entry_identities
    verification = receipt["verification"]
    for key in ("inventoryNegativeControls", "solutionBuild", "entryBuild", "nodeVectors"):
        require(verification[key] == "Passed", "Entry verification marker missing")
    rosters = {}
    for suite in ("projectIde", "entry", "architecture", "sourceTooling"):
        rows, names = roster(files[suite + ".trx"])
        require(read_json(files[suite + "-inventory.json"]) == names, "Entry inventory differs from raw TRX")
        require(verification[suite] == {"total": len(rows), "passed": len(rows), "failed": 0, "notExecuted": 0},
                "Entry receipt counters mismatch")
        if suite in baseline:
            require(set(baseline[suite]).issubset(names), "Retained baseline omitted")
        if suite == "projectIde":
            require_pure_projectide_inventory(names, baseline[suite])
        if suite == "entry":
            require_retained_entry_identities(names, entry_baseline)
        rosters[suite] = rows
    return rosters, {"payload_hashes": len(declared), "counts": {k: len(v) for k, v in rosters.items()}}

def verify_parity(files, candidate, host):
    require_source(files["candidate-sha.txt"].decode("utf-8-sig").strip(), candidate)
    partition = read_json(files["projectide-partition.json"])
    require_source(partition["source"], candidate)
    require(partition["pureResult"] == "Passed"
            and partition["requiredBackendQualificationSeparate"] is True, "Parity partition mismatch")
    declared = read_json(files["trx-digests.json"])
    require(isinstance(declared, list) and len(declared) == len({i["file"] for i in declared}),
            "Parity TRX manifest malformed")
    require(all(digest(files[i["file"]]) == i["sha256"] for i in declared),
            "Parity TRX digest mismatch")
    require({"projectide.trx", "architecture.trx"}.issubset({i["file"] for i in declared}),
            "Parity TRX manifest incomplete")
    receipt = read_json(files["operator-replay-receipt.json"])
    require_source(receipt["candidateHead"], candidate)
    require(receipt["executionScope"] == "SYNTHETIC_FIXED_SOURCE_ONLY"
            and receipt["projectIdeTrxSha256"] == digest(files["projectide.trx"])
            and receipt["operatorTrxSha256"] == digest(files["operator-replay.trx"]),
            "Operator replay receipt mismatch")
    rosters = {}
    for suite in ("projectide", "architecture", "operator-replay"):
        rows, names = roster(files[suite + ".trx"])
        if suite != "operator-replay":
            require(read_json(files[suite + "-inventory.json"]) == names, "Parity inventory mismatch")
        else:
            require(len(rows) == receipt["passingContractCases"], "Operator replay roster mismatch")
        rosters[suite] = rows
    require(partition["discovery"]["pure"] == sorted(n for _, n, _ in rosters["projectide"]),
            "Pure discovery differs from TRX")
    db_count = 0
    if host == 0 and partition["databaseResult"] == "Passed":
        rows, names = roster(files["projectide-postgresql.trx"])
        require(names == partition["discovery"]["postgresql"], "Database owner roster mismatch")
        db_count = len(rows)
    else:
        require(partition["databaseResult"] == ("NoCompiledDatabaseCases" if host == 0 else "DelegatedToUbuntuOwner"),
                "Unexpected database owner status")
    return rosters, {"trx_hashes": len(declared) + 1, "counts": {k: len(v) for k, v in rosters.items()}, "database_owner_cases": db_count}

def only_json(files):
    names = [n for n in files if n.endswith(".json")]
    require(len(names) == 1, "Diagnostic JSON roster mismatch")
    return read_json(files[names[0]])

def verify_messaging(candidate, archives):
    from functional_diagnostics import validate_diagnostics, validate_png
    from functional_evidence import FIELDS, JOURNEY_FIELDS, expected_owners, validate_lane
    reports = []
    for index in (0, 1):
        attempt = str(index + 1)
        lane = only_json(archives[2 * index])
        files = archives[2 * index + 1]
        data = only_json(files)
        require(set(lane) == FIELDS and lane["schemaVersion"] == 1
                and lane["commitSha"] == candidate["merge"] and lane["gate"] == "functional-fast"
                and lane["runId"] == str(candidate["run"]) and lane["runAttempt"] == attempt
                and lane["suite"] == "collaboration", "Lane identity mismatch")
        require(all(set(x) == JOURNEY_FIELDS and x["attempts"] == 1 for x in lane["journeys"])
                and sorted(x["journeyId"] for x in lane["journeys"]) == sorted(expected_owners("collaboration", "functional-fast")),
                "Lane owner coverage mismatch")
        statuses = {j["journeyId"]: j["status"] for j in lane["journeys"]}
        require(statuses == {"FUNC-MSG-001": "FAIL" if index == 0 else "PASS", "FUNC-NOTIF-001": "PASS"},
                "Unexpected original or diagnostic disposition")
        if index == 1:
            validate_lane(lane, candidate["merge"], "functional-fast", str(candidate["run"]), attempt)
        validate_diagnostics(data, lane)
        for journey in data["journeys"]:
            for record in journey["attempts"]:
                browser = record["browser"]
                snap = browser["structuralSnapshot"] if browser else None
                if snap is not None:
                    png = files[snap["name"]]
                    require(digest(png) == snap["sha256"], "Structural snapshot digest mismatch")
                    validate_png(png)
        owner = next(j for j in data["journeys"] if j["journeyId"] == "FUNC-MSG-001")
        require(owner["evidenceState"] == "COMPLETE" and len(owner["attempts"]) == 1, "Messaging evidence incomplete")
        item = owner["attempts"][0]
        browser = item["browser"]
        require(browser is not None, "Messaging browser observation missing")
        messaging = browser.get("messaging") or {}
        reports.append({"attempt": attempt, "status": owner["status"], "failed_step": item["failedStepId"],
                        "failure_kind": item["failureKind"], "completed_steps": item["completedStepIds"],
                        "projection_checkpoint": browser["projectionCheckpoint"],
                        "network_counts": dict(sorted(Counter(f"{e['operation']}:{e['event']}:{e['status']}" for e in browser["network"]).items())),
                        "network_truncated": browser["networkTruncated"], "console_counts": browser["consoleCounts"],
                        "messaging_events": dict(sorted(Counter(e["kind"] for e in messaging.get("events", [])).items())),
                        "authorization_control_counts": dict(sorted(Counter(e["kind"] for e in messaging.get("controls", [])).items())),
                        "composer_observed": any(e["composerPresent"] for e in messaging.get("events", []))})
    require(reports[0]["failed_step"] == "MSG-THREAD" and reports[0]["failure_kind"] == "TIMEOUT",
            "Historical failure classification changed")
    return {"attempts": reports, "first_attempt": "FAIL", "diagnostic_rerun": "PASS", "aggregate": "FAIL",
            "causal_fix": "NOT_ESTABLISHED", "merge_credit": False}

def main():
    case, root, output = sys.argv[1:]
    canonical = Path(root).resolve()
    sys.path.insert(0, str(canonical / "tests/ci"))
    sys.path.insert(0, str(canonical / "scripts/ci"))
    candidate = CASES[case]
    checked_source(candidate)
    archives = [open_archive(a, candidate) for a in candidate["archives"]]
    if candidate["mode"] == "messaging":
        result = verify_messaging(candidate, archives)
    else:
        if candidate["mode"] == "entry":
            results = [verify_entry(a, candidate, canonical) for a in archives]
        else:
            results = [verify_parity(a, candidate, i) for i, a in enumerate(archives)]
        require(results[0][0] == results[1][0], "Cross-host test ID/name/outcome parity mismatch")
        result = {"cross_host_roster_parity": "PASS", "ubuntu": results[0][1], "windows": results[1][1]}
    report = {"case": case, "source": candidate["head"], "execution_sha": expected_execution_sha(candidate),
              "test_merge": candidate["merge"],
              "tree": candidate["tree"], "producer_run": candidate["run"],
              "archive_ids": [a[0] for a in candidate["archives"]],
              "archive_integrity": "PASS", "evidence_audit": "PASS", "result": result, "merge_credit": False}
    text = json.dumps(report, sort_keys=True)
    Path(output).write_text(text + "\n", encoding="utf-8")
    print(text)

if __name__ == "__main__":
    main()
