#!/usr/bin/env python3
"""Inventory the existing SDK analysis profile for the five source projects.

Only aggregate diagnostics, file counts and evidence digests leave the
temporary build directory. This is not a new-code or security acceptance gate.
"""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

from ci_safe_xml import parse_xml_file

ROOT = Path(__file__).resolve().parents[2]
POLICY = "governance/sdk-security-inventory.json"
FAILURE_IDS = {"AD0001", "AD0002", "CS8032", "CS8034", "CS9057"}
TARGETS = """<Project>
  <Target Name="QsecRecordCompileInputs" BeforeTargets="CoreCompile"
          Condition="'$(TargetFramework)' == 'net11.0' And '$(MSBuildProjectExtension)' == '.csproj'">
    <PropertyGroup>
      <ErrorLog>$(QsecPrivateEvidence)/$(MSBuildProjectName).sarif,version=2.1</ErrorLog>
    </PropertyGroup>
    <WriteLinesToFile File="$(QsecPrivateEvidence)/$(MSBuildProjectName).analyzers"
                      Lines="@(Analyzer->'%(FullPath)')" Overwrite="true" />
    <WriteLinesToFile File="$(QsecPrivateEvidence)/$(MSBuildProjectName).compile"
                      Lines="@(Compile->'%(FullPath)')" Overwrite="true" />
    <WriteLinesToFile File="$(QsecPrivateEvidence)/$(MSBuildProjectName).profile"
                      Lines="$(MSBuildProjectFullPath);$(TargetFramework);$(EnableNETAnalyzers);$(AnalysisModeSecurity);$(RunAnalyzers);$(RunAnalyzersDuringBuild)"
                      Overwrite="true" />
  </Target>
</Project>
"""


def digest(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def load_json(path: Path) -> dict:
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate JSON key")
            result[key] = value
        return result
    value = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique)
    if not isinstance(value, dict):
        raise ValueError("Expected JSON object")
    return value


def resolve_descriptor(item: dict, descriptors: list[dict],
                       by_id: dict[str, list[int]]) -> tuple[str, dict]:
    """Resolve the compiler's driver descriptor; never collapse duplicate IDs.

    Roslyn writes a ruleIndex for each DiagnosticDescriptor. SARIF 2.1
    sections 3.27.6 and 3.52.5 permit multiple descriptors with one ID.
    Without an index only a unique exact ID is unambiguous in this profile.
    """
    reference = item.get("rule", {})
    if not isinstance(reference, dict) or reference.get("toolComponent"):
        raise ValueError("Unsupported compiler rule reference")
    direct_id, referenced_id = item.get("ruleId"), reference.get("id")
    for value in (direct_id, referenced_id):
        if value is not None and (not isinstance(value, str) or not value):
            raise ValueError("Invalid diagnostic identity")
    if direct_id is not None and referenced_id is not None and direct_id != referenced_id:
        raise ValueError("Conflicting diagnostic identities")
    rule = direct_id if direct_id is not None else referenced_id
    if not isinstance(rule, str) or not rule:
        raise ValueError("Missing diagnostic identity")

    indices = []
    for source, key in ((item, "ruleIndex"), (reference, "index")):
        if key in source:
            index = source[key]
            if type(index) is not int or index < 0 or index >= len(descriptors):
                raise ValueError("Invalid diagnostic descriptor index")
            indices.append(index)
    if indices:
        if len(set(indices)) != 1:
            raise ValueError("Conflicting diagnostic descriptor indices")
        descriptor = descriptors[indices[0]]
        if descriptor["id"] != rule:
            raise ValueError("Diagnostic descriptor ID does not match reference")
        return rule, descriptor

    matches = by_id.get(rule, [])
    if len(matches) > 1:
        raise ValueError("Ambiguous diagnostic descriptor without index")
    return rule, descriptors[matches[0]] if matches else {}


def descriptor_suppression_state(props: dict) -> tuple[bool, list[str]]:
    """Normalize the pinned compiler's documented string-valued flag.

    Roslyn's SarifV2ErrorLogger writes the literal string "true" when a
    descriptor has any suppression. Accept exact boolean equivalents for
    the supported profile, but never use truthiness for arbitrary strings.
    """
    flag = props.get("isEverSuppressed", False)
    if type(flag) is bool:
        suppressed = flag
    elif isinstance(flag, str) and flag in ("true", "false"):
        suppressed = flag == "true"
    else:
        raise ValueError("Invalid descriptor suppression flag")
    kinds = props.get("suppressionKinds", [])
    if (not isinstance(kinds, list)
            or any(not isinstance(kind, str) or kind not in ("external", "inSource")
                   for kind in kinds)
            or len(set(kinds)) != len(kinds)):
        raise ValueError("Invalid descriptor suppression kinds")
    if suppressed != bool(kinds):
        raise ValueError("Conflicting descriptor suppression metadata")
    return suppressed, kinds


def aggregate_sarif(document: dict) -> dict:
    if document.get("version") != "2.1.0":
        raise ValueError("Expected compiler SARIF 2.1")
    runs = document.get("runs")
    if not isinstance(runs, list) or len(runs) != 1:
        raise ValueError("Expected one compiler SARIF run")
    run = runs[0]
    driver = run["tool"]["driver"]
    if "compiler" not in driver["name"].lower() or not driver.get("version"):
        raise ValueError("Unexpected SARIF producer")
    descriptors = driver.get("rules", [])
    if not isinstance(descriptors, list):
        raise ValueError("Invalid diagnostic descriptor list")
    by_id = {}
    descriptor_suppression = Counter()
    security_descriptors, security_descriptor_suppression = Counter(), Counter()
    for index, descriptor in enumerate(descriptors):
        if not isinstance(descriptor, dict):
            raise ValueError("Invalid diagnostic descriptor")
        rule = descriptor.get("id")
        if not isinstance(rule, str) or not rule:
            raise ValueError("Missing descriptor identity")
        by_id.setdefault(rule, []).append(index)
        props = descriptor.get("properties", {})
        if not isinstance(props, dict) or not isinstance(props.get("category", ""), str):
            raise ValueError("Invalid descriptor properties")
        suppressed, kinds = descriptor_suppression_state(props)
        descriptor_suppression["everSuppressed"] += suppressed
        descriptor_suppression["external"] += "external" in kinds
        descriptor_suppression["inSource"] += "inSource" in kinds
        if props.get("category") == "Security":
            security_descriptors[rule] += 1
            security_descriptor_suppression["everSuppressed"] += suppressed
            security_descriptor_suppression["external"] += "external" in kinds
            security_descriptor_suppression["inSource"] += "inSource" in kinds
    results = run.get("results", [])
    if not isinstance(results, list):
        raise ValueError("Invalid diagnostic result list")
    levels, categories, security_levels = Counter(), Counter(), Counter()
    ca_count = suppressed_count = security_suppressed_count = 0
    for item in results:
        if not isinstance(item, dict):
            raise ValueError("Invalid diagnostic result")
        rule, descriptor = resolve_descriptor(item, descriptors, by_id)
        if rule in FAILURE_IDS:
            raise ValueError("Analyzer loading or execution failed")
        level = item.get("level", "warning")
        if level not in ("none", "note", "warning", "error"):
            raise ValueError("Invalid diagnostic level")
        levels[level] += 1
        ca_count += bool(re.fullmatch(r"CA[0-9]+", rule))
        category = descriptor.get("properties", {}).get("category", "")
        suppressions = item.get("suppressions", [])
        if not isinstance(suppressions, list) or any(not isinstance(entry, dict) for entry in suppressions):
            raise ValueError("Invalid diagnostic suppression list")
        suppressed = bool(suppressions)
        if category == "Security":
            categories["security"] += 1
            security_levels[level] += 1
            security_suppressed_count += suppressed
        elif category:
            categories["other-described"] += 1
        else:
            categories["unclassified"] += 1
        suppressed_count += suppressed
    return {
        "diagnostics": len(results),
        "caDiagnostics": ca_count,
        "levels": dict(sorted(levels.items())),
        "categories": dict(sorted(categories.items())),
        "reportedSuppressed": suppressed_count,
        "descriptorCount": len(descriptors),
        "duplicateRuleIdCount": sum(len(indices) > 1 for indices in by_id.values()),
        "descriptorSuppression": dict(sorted(descriptor_suppression.items())),
        # Descriptor metadata is not evidence that every rule executed.
        # Publish counts only; never publish product rule IDs, messages or paths.
        "securityDescriptorInventory": {
            "descriptors": sum(security_descriptors.values()),
            "distinctRuleIds": len(security_descriptors),
            "duplicateRuleIds": sum(count > 1 for count in security_descriptors.values()),
            **{key: security_descriptor_suppression[key]
               for key in ("everSuppressed", "external", "inSource")},
        },
        "securityDiagnosticInventory": {
            "reported": categories["security"],
            "reportedSuppressed": security_suppressed_count,
            "levels": dict(sorted(security_levels.items())),
        },
        "compilerVersion": driver["version"],
    }


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def run_private(args: list[str], log: Path, phase: str) -> None:
    with log.open("wb") as stream:
        result = subprocess.run(args, cwd=ROOT, stdout=stream,
                                stderr=subprocess.STDOUT, check=False)
    if result.returncode:
        # Never print raw compiler diagnostics or source locations.
        raise ValueError(f"{phase} failed (exit {result.returncode})")
    data = log.read_bytes()
    if not data:
        raise ValueError(f"{phase} produced no log")
    if phase == "Build" and re.search(
        rb"\b(?:warning|error)\s+(?:AD0001|AD0002|CS8032|CS8034|CS9057)\s*:", data
    ):
        raise ValueError("Build reported analyzer loading/execution failure")


def installed_sdk(version: str) -> Path:
    actual = subprocess.check_output(["dotnet", "--version"], cwd=ROOT, text=True).strip()
    if actual != version:
        raise ValueError("SDK pin mismatch")
    matches = []
    for line in subprocess.check_output(["dotnet", "--list-sdks"], cwd=ROOT, text=True).splitlines():
        match = re.fullmatch(r"([^ ]+) \[(.+)\]", line)
        if match and match.group(1) == version:
            matches.append(Path(match.group(2)) / version)
    if len(matches) != 1:
        raise ValueError("Ambiguous installed SDK")
    return matches[0].resolve(strict=True)


def require_sdk_analyzers(lines: list[str], sdk: Path, expected: dict) -> None:
    for name, entry in expected.items():
        matches = [Path(line) for line in lines if Path(line).name == name]
        if len(matches) != 1 or not matches[0].is_absolute():
            raise ValueError("Missing or ambiguous required analyzer")
        path = matches[0].resolve(strict=True)
        owned = (sdk / entry["path"]).resolve(strict=True)
        owned.relative_to(sdk)
        if path != owned or digest(path) != entry["sha256"]:
            raise ValueError("Analyzer differs from qualified SDK identity")


def source_projects() -> list[str]:
    document = parse_xml_file(ROOT / "Coglatas.slnx")
    return sorted(node.attrib["Path"] for node in document.iter("Project")
                  if node.attrib.get("Path", "").startswith("src/"))


def policy_pin(policy: dict) -> str:
    if policy["status"] != "INVENTORY_ONLY" or policy["schemaVersion"] != 1:
        raise ValueError("Invalid inventory policy")
    if sorted(policy["projects"]) != source_projects() or len(policy["projects"]) != 5:
        raise ValueError("Solution source-project scope changed")
    if git("status", "--porcelain", "--untracked-files=no"):
        raise ValueError("Tracked source is not clean")
    pin = load_json(ROOT / "global.json")["sdk"]["version"]
    if pin != policy["sdkVersion"]:
        raise ValueError("Repository SDK changed")
    return pin


def sdk_profile(policy: dict, pin: str) -> tuple[Path, dict]:
    expected = policy["syntheticControl"]
    sdk = installed_sdk(pin)
    for name, value in expected["distributionNotices"].items():
        if digest(sdk.parent.parent / name) != value:
            raise ValueError("Installed notice digest mismatch")
    props = policy["analysisProperties"]
    if props != {
        "EnableNETAnalyzers": "true", "AnalysisModeSecurity": "All",
        "RunAnalyzers": "true", "RunAnalyzersDuringBuild": "true",
    }:
        raise ValueError("Unexpected analysis profile")
    return sdk, props


def collect_product(policy: dict, sdk: Path, props: dict, *,
                    private_review_rows: list | None = None) -> dict:
    expected = policy["syntheticControl"]
    tracked = set(subprocess.check_output(
        ["git", "ls-files", "-z", "--", "src"], cwd=ROOT
    ).decode("utf-8").split("\0"))
    tracked_cs = {path for path in tracked if path.endswith(".cs")}
    if not tracked_cs:
        raise ValueError("No tracked source scope")
    reports, covered = [], set()
    with tempfile.TemporaryDirectory(prefix="qsec-private-sdk-") as temp:
        private = Path(temp)
        targets = private / "capture.targets"
        targets.write_text(TARGETS, encoding="utf-8")
        restore_log, build_log = private / "restore.log", private / "build.log"
        run_private(["dotnet", "restore", "Coglatas.slnx", "--verbosity", "minimal"],
                    restore_log, "Restore")
        run_private([
            "dotnet", "build", "Coglatas.slnx", "--configuration", "Release",
            "--no-restore", "--no-incremental", "--disable-build-servers", "-m:1",
            "-p:ContinuousIntegrationBuild=true", "-p:DeterministicSourcePaths=true",
            "-p:UseSharedCompilation=false",
            f"-p:CustomAfterMicrosoftCommonTargets={targets}",
            f"-p:QsecPrivateEvidence={private}",
            *[f"-p:{key}={value}" for key, value in props.items()],
        ], build_log, "Build")
        for relative in policy["projects"]:
            project = ROOT / relative
            profile = private / (project.stem + ".profile")
            analyzers = private / (project.stem + ".analyzers")
            sources = private / (project.stem + ".compile")
            sarif = private / (project.stem + ".sarif")
            for path in (profile, analyzers, sources, sarif):
                if not path.is_file() or not path.stat().st_size:
                    raise ValueError("Missing project compile evidence")
            lines = profile.read_text(encoding="utf-8-sig").splitlines()
            if lines != [str(project), policy["targetFramework"], "true", "All", "true", "true"]:
                raise ValueError("Effective project analysis profile differs")
            analyzer_lines = analyzers.read_text(encoding="utf-8-sig").splitlines()
            require_sdk_analyzers(analyzer_lines, sdk, expected["evaluatedSdkAnalyzers"])
            files = set()
            for line in sources.read_text(encoding="utf-8-sig").splitlines():
                file = Path(line).resolve(strict=True)
                files.add(file.relative_to(ROOT).as_posix())
            matched = files & tracked_cs
            if not matched:
                raise ValueError("No tracked C# sources compiled for project")
            covered |= matched
            document = load_json(sarif)
            summary = aggregate_sarif(document)
            if private_review_rows is not None:
                rows = local_security_rows(document)
                if len(rows) != summary["securityDiagnosticInventory"]["reported"]:
                    raise ValueError("Local security row accounting differs")
                private_review_rows.append({"project": relative, "sarifSha256": digest(sarif),
                                            "diagnostics": rows})
            reports.append({
                "project": relative, "trackedCompiledFiles": len(matched),
                "otherCompileInputs": len(files - matched),
                "analyzerCount": len(analyzer_lines),
                "inputListSha256": digest(sources), "analyzerListSha256": digest(analyzers),
                "profileSha256": digest(profile), "sarifSha256": digest(sarif),
                **summary,
            })
        build_digest = digest(build_log)
        restore_digest = digest(restore_log)
        targets_digest = digest(targets)
    if git("status", "--porcelain", "--untracked-files=no"):
        raise ValueError("Build modified tracked sources or dependency manifests")
    return {
        "sdkVersion": policy["sdkVersion"],
        "analysisProperties": props, "projects": reports,
        "trackedSourceCsFiles": len(tracked_cs),
        "trackedCompiledCsFiles": len(covered),
        "trackedCsFilesNotInCompileInputs": len(tracked_cs - covered),
        "buildLogSha256": build_digest, "restoreLogSha256": restore_digest,
        "temporaryTargetsSha256": targets_digest,
        "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED",
    }



def local_security_rows(document: dict) -> list[dict]:
    """Extract private location references only; never expose messages or other SARIF data."""
    aggregate_sarif(document)
    run = document["runs"][0]
    descriptors = run["tool"]["driver"].get("rules", [])
    by_id = {}
    for index, descriptor in enumerate(descriptors):
        by_id.setdefault(descriptor["id"], []).append(index)
    rows = []
    for item in run.get("results", []):
        rule, descriptor = resolve_descriptor(item, descriptors, by_id)
        if descriptor.get("properties", {}).get("category") != "Security":
            continue
        locations = item.get("locations", [])
        if not isinstance(locations, list) or any(not isinstance(loc, dict) for loc in locations):
            raise ValueError("Invalid local diagnostic locations")
        references = []
        for loc in locations:
            physical = loc.get("physicalLocation", {})
            if not isinstance(physical, dict):
                raise ValueError("Invalid local physical location")
            artifact, region = physical.get("artifactLocation", {}), physical.get("region", {})
            if not isinstance(artifact, dict) or not isinstance(region, dict):
                raise ValueError("Invalid local location reference")
            reference = {}
            for key in ("uri", "uriBaseId"):
                if key in artifact:
                    if not isinstance(artifact[key], str):
                        raise ValueError("Invalid local artifact reference")
                    reference[key] = artifact[key]
            for key in ("startLine", "startColumn", "endLine", "endColumn"):
                if key in region:
                    if type(region[key]) is not int or region[key] < 1:
                        raise ValueError("Invalid local diagnostic line reference")
                    reference[key] = region[key]
            if reference:
                references.append(reference)
        rows.append({"ruleId": rule, "level": item.get("level", "warning"),
                     "suppressed": bool(item.get("suppressions", [])), "locations": references})
    return rows


LOCAL_CI_MARKERS = ("CI", "GITHUB_ACTIONS", "GITHUB_SHA", "GITHUB_RUN_ID",
                    "GITHUB_RUN_ATTEMPT", "RUNNER_TEMP", "TF_BUILD", "GITLAB_CI",
                    "JENKINS_URL", "BUILDKITE", "TEAMCITY_VERSION")


def local_review_parent(parent: Path) -> Path:
    if any(key in os.environ for key in LOCAL_CI_MARKERS):
        raise ValueError("Private SDK review is refused in CI")
    if os.name != "posix":
        raise ValueError("Private SDK review requires POSIX permission enforcement")
    path = parent.expanduser().absolute()
    resolved = path.resolve(strict=True)
    if path != resolved or not resolved.is_dir() or resolved.is_relative_to(ROOT.resolve()):
        raise ValueError("Private SDK review requires a real directory outside the repository")
    info = resolved.stat()
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError("Private SDK review parent must be owner-only (0700)")
    return resolved


def review_local(policy: dict, parent: Path) -> Path:
    """Local diagnosis only, intentionally not a hosted qualification receipt."""
    parent = local_review_parent(parent)
    sha, tree = git("rev-parse", "HEAD"), git("rev-parse", "HEAD^{tree}")
    if not all(re.fullmatch(r"[a-f0-9]{40}", value) for value in (sha, tree)):
        raise ValueError("Invalid local checkout identity")
    pin = policy_pin(policy)
    sdk, props = sdk_profile(policy, pin)
    private_rows = []
    summary = collect_product(policy, sdk, props, private_review_rows=private_rows)
    if git("rev-parse", "HEAD") != sha or git("rev-parse", "HEAD^{tree}") != tree:
        raise ValueError("Local checkout changed during review")
    # Recheck the destination after the potentially long build, before writing.
    parent = local_review_parent(parent)
    output_dir = Path(tempfile.mkdtemp(prefix="qsec-private-sdk-review-", dir=parent))
    if stat.S_IMODE(output_dir.stat().st_mode) != 0o700:
        raise ValueError("Private review directory permissions differ")
    output = output_dir / "security-review.json"
    payload = {"schemaVersion": 1, "status": "LOCAL_PRIVATE_DIAGNOSTIC_REVIEW_ONLY",
               "sourceSha": sha, "treeSha": tree, "sdkVersion": pin,
               "syntheticControlStatus": "NOT_EXECUTED_IN_LOCAL_REVIEW",
               "qualityStatus": "NOT_EVALUATED", "releaseAdmission": "NOT_EVALUATED",
               "projects": private_rows, "aggregate": summary}
    descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, sort_keys=True)
        handle.write("\n")
    return output


def qualify(policy: dict, control: dict) -> dict:
    sha, run, attempt = (os.environ[key] for key in
                         ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    if git("rev-parse", "HEAD") != sha or not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise ValueError("Wrong source revision")
    if not all(re.fullmatch(r"[1-9][0-9]*", x) for x in (run, attempt)):
        raise ValueError("Invalid run identity")
    pin = policy_pin(policy)
    if any(control.get(key) != value for key, value in {
        "sourceSha": sha, "runId": run, "attempt": attempt, "sdkVersion": pin,
        "status": "SYNTHETIC_CONTROL_PASS", "rule": policy["syntheticControl"]["rule"],
    }.items()):
        raise ValueError("Current-run synthetic control not established")
    expected = policy["syntheticControl"]
    for key in ("distributionNotices", "evaluatedSdkAnalyzers"):
        if control[key] != expected[key]:
            raise ValueError("Installed SDK differs from qualified distribution")
    sdk, props = sdk_profile(policy, pin)
    tree = git("rev-parse", "HEAD^{tree}")
    summary = collect_product(policy, sdk, props)
    if git("rev-parse", "HEAD") != sha or git("rev-parse", "HEAD^{tree}") != tree:
        raise ValueError("Checkout changed during hosted inventory")
    return {"schemaVersion": 1, "status": "INVENTORY_COMPLETE",
            "sourceSha": sha, "treeSha": tree, "runId": run, "attempt": attempt, **summary}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--control", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--local-review-parent", type=Path)
    args = parser.parse_args()
    if args.local_review_parent is not None:
        if args.control is not None or args.output is not None:
            parser.error("Local private review cannot be combined with hosted receipt arguments")
        path = review_local(load_json(ROOT / POLICY), args.local_review_parent)
        print(f"Private local review created at {path}; not a qualification receipt")
        return
    if args.control is None or args.output is None:
        parser.error("Hosted inventory requires --control and --output")
    result = qualify(load_json(ROOT / POLICY), load_json(args.control))
    output = args.output.resolve()
    output.relative_to(ROOT / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2, sort_keys=True)
        handle.write("\n")
    print(f"SDK product inventory complete: {len(result['projects'])} source projects; quality NOT_EVALUATED")


if __name__ == "__main__":
    main()
