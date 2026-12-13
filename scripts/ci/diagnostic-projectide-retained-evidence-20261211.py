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
BASE = "35d236616fbe8904bb88758da6091b0bbe9388c9"
CASES = json.loads(r'''{"2546-entry":{"run":48579963406,"head":"36ac3777fa7b889d89433f6f6862c74186d9d0dd","merge":"ed8ea26588c36b2f37ece2331dd9109dc8de6271","tree":"b21e3e722c0def5f5c830166ff9f678499488c41","mode":"entry","archives":[[16423335054,"projectide-pure-entry-ubuntu-24.04-1",1151566,"2e99a3342bbb5c154c036ee4e6340bb01404ba04107056f3b43b8b6fa781b7a3"],[16421717256,"projectide-pure-entry-windows-latest-1",1150168,"b7a261603044219c4fa7114cb4e4673c45237bc00c7dda70d6c65d2981c65113"]]},"2228-entry":{"run":48663436274,"head":"4cc5b6de6fccd90879cd6366913fa7c09fd87e27","merge":"7792032678e9278f762d923e6b989e3a4633e2bf","tree":"fde2605b0c82e4a7b04f399f983b90ef1a8c8a9e","mode":"entry","archives":[[16463759080,"projectide-pure-entry-ubuntu-24.04-1",1150991,"ca15ed2f52cea123520dfbfdba720d0bebbc8584504536406edc95272013d5de"],[16463389349,"projectide-pure-entry-windows-latest-1",1149747,"2abbddf0f30c5ea9a993699c58ba3a3dad61cfd3bd525ae44ca263e976b99fd0"]]},"2228-parity":{"run":48663436332,"head":"4cc5b6de6fccd90879cd6366913fa7c09fd87e27","merge":"7792032678e9278f762d923e6b989e3a4633e2bf","tree":"fde2605b0c82e4a7b04f399f983b90ef1a8c8a9e","mode":"parity","archives":[[16464726196,"projectide-prototype-ubuntu-24.04-1",1985950,"c8d32b2ae17371947c68bbf9105486737557fbd06ac2fc22ecb501d37d02e1ed"],[16463499803,"projectide-prototype-windows-latest-1",1982026,"5ef59721f8b5e0f18b9348369159f463d0c7fc655c016d1b55fafa8452a6fdb8"]]},"2228-messaging":{"run":48663436431,"head":"4cc5b6de6fccd90879cd6366913fa7c09fd87e27","merge":"7792032678e9278f762d923e6b989e3a4633e2bf","tree":"fde2605b0c82e4a7b04f399f983b90ef1a8c8a9e","mode":"messaging","archives":[[16464504712,"functional-lane-functional-fast-collaboration-1",459,"a9898a01bf50f4e7bb642c28f8931d52804230032ac0234808bfbfcc6e503eca"],[16462868879,"functional-execution-diagnostics-functional-fast-collaboration-1",133748,"6030344c7e1762faca8f8373d2674051fd54834b777429cc403ecafd1d8ec8bd"],[16471242964,"functional-lane-functional-fast-collaboration-2",454,"3390d974af9ff115c11c93f3156b39b20d9b9b722a289a3953c489636f047ba5"],[16471673537,"functional-execution-diagnostics-functional-fast-collaboration-2",2562,"acb3f19ca7a391f613f07a2df1f176e0780519577193f11d0dc334c443517979"]]}}''')
# Later source-bound cases retain historical cases and their original base.
CASES.update(json.loads(r'''{"2228-current-entry":{"base":"959d6775fe847aa574d2b205dcddc0a456b37553","run":48987061015,"head":"a12134cd755c365829db2c28b9f1900e271cac3e","merge":"44a9c579d50538f3cc619d98e03d9d7d4c1197d2","tree":"da1ceb75e7a8ca0788ccae35c91ee626d2491d98","mode":"entry","archives":[[16621563995,"projectide-pure-entry-ubuntu-24.04-1",1151710,"c52b0355c16e3fa9ff056f819c768fe3ae57637b941b0dbef26b5eadef7f420d"],[16621539027,"projectide-pure-entry-windows-latest-1",1150256,"b7ea4d1d8b22749077a146d88989fb8c49ec7dd84ba112812113b2c7a48a955e"]]},"2228-current-parity":{"base":"959d6775fe847aa574d2b205dcddc0a456b37553","run":48987060990,"head":"a12134cd755c365829db2c28b9f1900e271cac3e","merge":"44a9c579d50538f3cc619d98e03d9d7d4c1197d2","tree":"da1ceb75e7a8ca0788ccae35c91ee626d2491d98","mode":"parity","archives":[[16621793413,"projectide-prototype-ubuntu-24.04-1",1983439,"7c27cfeca23809e07cc6a91868f297145aff20a75d109ac94f3bc09c4961e0bc"],[16622516335,"projectide-prototype-windows-latest-1",1981808,"8c833602294efd67f2fe750a6e9d4cfed8de2b7bbca05cefa8696eb46e359cab"]]},"2228-current-messaging":{"base":"959d6775fe847aa574d2b205dcddc0a456b37553","run":48987060988,"head":"a12134cd755c365829db2c28b9f1900e271cac3e","merge":"44a9c579d50538f3cc619d98e03d9d7d4c1197d2","tree":"da1ceb75e7a8ca0788ccae35c91ee626d2491d98","mode":"messaging-current","archives":[[16622412101,"functional-lane-functional-fast-collaboration-1",456,"3e7d1dc22b2ac4af7fada21a4890c9fbf873602bce931c5a51f1a1b8b8a1f7cb"],[16622616922,"functional-execution-diagnostics-functional-fast-collaboration-1",2543,"dbc844f37789056b7edbc3920e0b30734c788b37f5e46e474e6e508eab937d14"]]}}'''))
CASES.update(json.loads(r'''{"2827-current-entry":{"base":"959d6775fe847aa574d2b205dcddc0a456b37553","run":48994431449,"head":"3e11d989252c93910f0c0e7ad5ed581c8f01da0e","merge":"c2034f10fd43ba42840f224d6bc1243e8e4515da","tree":"89ad29be73eb8dd8b0410c273926d2d28cefff68","mode":"entry","archives":[[16624904235,"projectide-pure-entry-ubuntu-24.04-1",1151189,"dcb396e02fe7f785fb4e3f40d6a6a8d0a92b148da8d14fd6f892a6c3065be152"],[16624988011,"projectide-pure-entry-windows-latest-1",1148648,"c34b79a4afc8414d621b641085f9419b972ca9d2b1b076d13d97411c48f293fa"]]}}'''))
# Current R06/R09 source-bound cases; retained historical cases remain unchanged.
CASES.update(json.loads(r'''{"2228-r09-entry":{"base":"2a796d176e57b07fe7a55dfd8cb41d498be38a75","head":"3421b6c8eb18b3e3298ac71abd6cccf4af70c631","merge":"d69eccf17452544a448a58b7c9d503e98e0bcffa","tree":"20002296e7d2334bbb0bb70646d658906092d84b","run":49107591087,"mode":"entry","archives":[[16673458571,"projectide-pure-entry-ubuntu-24.04-1",1150955,"fa8d07c13726fd5b206dc5ee93a11f854062095aa895efaabf833e966a3dbc7a"],[16674090595,"projectide-pure-entry-windows-latest-1",1150856,"80d2b808cded87ff78659bc35a7067ebb2c10f0ae31862f134ad7ab6677b5068"]]},"2228-r09-parity":{"base":"2a796d176e57b07fe7a55dfd8cb41d498be38a75","head":"3421b6c8eb18b3e3298ac71abd6cccf4af70c631","merge":"d69eccf17452544a448a58b7c9d503e98e0bcffa","tree":"20002296e7d2334bbb0bb70646d658906092d84b","run":49107591104,"mode":"parity","archives":[[16673294273,"projectide-prototype-ubuntu-24.04-1",1984425,"d923187a705f8020e5aac2e1701be438a43cf0b0531f2660ddd868d095a272ea"],[16674065474,"projectide-prototype-windows-latest-1",1983436,"d49389d4f1c8a12fb74093f3564c0671a0b5aae44ae70ae4c75706b10b1e5514"]]},"2228-r09-messaging":{"base":"2a796d176e57b07fe7a55dfd8cb41d498be38a75","head":"3421b6c8eb18b3e3298ac71abd6cccf4af70c631","merge":"d69eccf17452544a448a58b7c9d503e98e0bcffa","tree":"20002296e7d2334bbb0bb70646d658906092d84b","run":49107591216,"mode":"messaging-current","archives":[[16674045723,"functional-lane-functional-fast-collaboration-1",454,"a000172fdf2bf88d3d32d5fc056928a741be7d6c574ecfe828247cd756c2a8f0"],[16673452988,"functional-execution-diagnostics-functional-fast-collaboration-1",2560,"a10df4195201760ac849c9bb1f88fc49fdb4dccb4c63112d39b86900108b030c"]]},"2550-r06-container":{"base":"2a796d176e57b07fe7a55dfd8cb41d498be38a75","head":"700f314f4e1da797f427ccd81201703611cbba2c","merge":"3271122ec645d40d4694ed02ff9a3382f3ebc614","tree":"f257278ab1ff7c0241c84966ec2f108f2666bfe6","run":49107709707,"mode":"container-receipts","producer_head":"1088e98858688d148a10b980848a4317352bb834","archives":[[16673737395,"qualification-2550-compose-default",289,"278fc8a41be83d6b65a96edfe44c11a742e17967aad0bb48784b1777a644338e"],[16673418696,"qualification-2550-compose-host",288,"9754cd8608aa30fc1cf6c33f394b88eb6fc4a22f76244fc1e0609f6c0b4f9a99"],[16673428265,"qualification-2550-prebuilt",295,"3457ca97d8a24afcf62e346174aba1b6a005eeaf86186430fa66d84d5556f9b3"]]}}'''))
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
    require(run["id"] == candidate["run"] and run["head_sha"] == candidate.get("producer_head", candidate["head"])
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
    if candidate["mode"] in {"entry", "parity", "container-receipts"}:
        return candidate["head"]
    if candidate["mode"] in {"messaging", "messaging-current"}:
        return candidate["merge"]
    raise ValueError("Unknown producer execution mode")

def require_source(observed, candidate):
    require(observed == expected_execution_sha(candidate), "Producer checkout identity mismatch")

def case_base(candidate):
    return candidate.get("base", BASE)

def checked_source(candidate):
    base = case_base(candidate)
    head = read_json(gh("git/commits/" + candidate["head"]))
    require(head["sha"] == candidate["head"] and head["tree"]["sha"] == candidate["tree"],
            "Candidate HEAD tree mismatch")
    commit = read_json(gh("git/commits/" + candidate["merge"]))
    require(commit["sha"] == candidate["merge"] and commit["tree"]["sha"] == candidate["tree"]
            and [p["sha"] for p in commit["parents"]] == [base, candidate["head"]],
            "Original merge identity mismatch")
    run = read_json(gh(f"actions/runs/{candidate['run']}"))
    if candidate["mode"] == "container-receipts":
        require(run["head_sha"] == candidate["producer_head"]
                and run["repository"]["id"] == REPO_ID
                and run["event"] == "push"
                and run["head_branch"] == "verification/projectide-aikido-focused-refresh-20261212"
                and run["path"] == ".github/workflows/projectide-aikido-focused-refresh.yml"
                and run["status"] == "completed"
                and run["run_attempt"] == 1 and run["conclusion"] == "success",
                "Container qualification producer mismatch")
        return
    paths = {"entry": ".github/workflows/projectide-entry-isolated.yml",
             "parity": ".github/workflows/projectide-artifact-candidates.yml",
             "messaging": ".github/workflows/ci.yml",
             "messaging-current": ".github/workflows/ci.yml"}
    require(run["head_sha"] == candidate["head"] and run["repository"]["id"] == REPO_ID
            and run["event"] == "pull_request" and run["path"] == paths[candidate["mode"]],
            "Workflow producer identity mismatch")
    require(len(run["pull_requests"]) == 1
            and run["pull_requests"][0]["head"]["sha"] == candidate["head"]
            and run["pull_requests"][0]["base"]["sha"] == base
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

def verify_current_messaging(candidate, archives):
    from functional_diagnostics import validate_diagnostics, validate_png
    from functional_evidence import validate_lane

    lane = only_json(archives[0])
    files = archives[1]
    data = only_json(files)
    validate_lane(lane, candidate["merge"], "functional-fast", str(candidate["run"]), "1")
    require(lane["suite"] == "collaboration", "Unexpected current lane")
    validate_diagnostics(data, lane)
    owners = {}
    for journey in data["journeys"]:
        require(journey["status"] == "PASS" and journey["evidenceState"] == "COMPLETE"
                and len(journey["attempts"]) == 1, "Current first-attempt evidence incomplete")
        item = journey["attempts"][0]
        require(item["retry"] == 0 and item["status"] == "passed", "Current owner not first-attempt PASS")
        browser = item["browser"]
        snapshot = browser["structuralSnapshot"] if browser is not None else None
        if snapshot is not None:
            png = files[snapshot["name"]]
            require(digest(png) == snapshot["sha256"], "Structural snapshot digest mismatch")
            validate_png(png)
        owners[journey["journeyId"]] = {"status": "PASS", "attempts": 1,
                                        "completed_steps": item["completedStepIds"]}
    required = {"MSG-01", "MSG-02", "MSG-03", "MSG-04", "MSG-THREAD",
                "MSG-THREAD-DENIAL", "MSG-RECOVERY"}
    require(set(owners) == {"FUNC-MSG-001", "FUNC-NOTIF-001"}
            and set(owners["FUNC-MSG-001"]["completed_steps"]) == required,
            "Current messaging owner step roster mismatch")
    return {"current_first_attempt": "PASS", "owners": owners,
            "historical_first_attempt": "FAIL", "historical_causal_fix": "NOT_ESTABLISHED",
            "merge_credit": False}

def container_receipt_fields(candidate, lane):
    fields = {"candidate": candidate["head"], "tree": candidate["tree"],
              "lane": lane, "cleanup": "PASS", "qualification": "PASS"}
    if lane in {"default", "host"}:
        identity = "1000" if lane == "default" else "1001"
        fields.update({"cold": "PASS", "warm": "PASS", "uid": identity, "gid": identity,
                       "incompatible_data_refused": "PASS"})
    elif lane == "prebuilt-security":
        fields.update({"prebuilt_image_nonroot": "PASS", "migration_and_ready": "PASS", "sec03": "PASS"})
    else:
        raise ValueError("Unknown container qualification lane")
    return fields

def verify_container_receipts(candidate, archives):
    lanes = ("default", "host", "prebuilt-security")
    require(len(archives) == len(lanes), "Container qualification archive roster mismatch")
    results = {}
    for lane, files in zip(lanes, archives):
        require(set(files) == {"receipt.txt"}, "Container receipt member roster mismatch")
        observed = {}
        for line in files["receipt.txt"].decode("utf-8").splitlines():
            key, sep, value = line.partition("=")
            require(bool(sep) and bool(key) and key not in observed, "Malformed or duplicate receipt field")
            observed[key] = value
        expected = container_receipt_fields(candidate, lane)
        require(observed == expected, "Container receipt source, identity, or qualification mismatch")
        results[lane] = {"qualification": "PASS", "receipt_sha256": digest(files["receipt.txt"])}
    return {"lanes": results, "diagnostic_producer": candidate["producer_head"],
            "synthetic_only": True, "real_data_migration": "NOT_QUALIFIED", "merge_credit": False}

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
    elif candidate["mode"] == "messaging-current":
        result = verify_current_messaging(candidate, archives)
    elif candidate["mode"] == "container-receipts":
        result = verify_container_receipts(candidate, archives)
    else:
        if candidate["mode"] == "entry":
            results = [verify_entry(a, candidate, canonical) for a in archives]
        else:
            results = [verify_parity(a, candidate, i) for i, a in enumerate(archives)]
        require(results[0][0] == results[1][0], "Cross-host test ID/name/outcome parity mismatch")
        result = {"cross_host_roster_parity": "PASS", "ubuntu": results[0][1], "windows": results[1][1]}
    report = {"case": case, "base": case_base(candidate), "source": candidate["head"], "execution_sha": expected_execution_sha(candidate),
              "test_merge": candidate["merge"],
              "tree": candidate["tree"], "producer_run": candidate["run"],
              "archive_ids": [a[0] for a in candidate["archives"]],
              "archive_integrity": "PASS", "evidence_audit": "PASS", "result": result, "merge_credit": False}
    text = json.dumps(report, sort_keys=True)
    Path(output).write_text(text + "\n", encoding="utf-8")
    print(text)

if __name__ == "__main__":
    main()
