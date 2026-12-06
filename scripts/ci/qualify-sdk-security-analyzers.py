#!/usr/bin/env python3
"""Qualify a built-in SDK security analyzer on synthetic compile-only controls.

No product inspection, third-party analyzer install, network package sources,
or release admission is performed.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from inventory_sdk_security import aggregate_sarif, load_json

ROOT = Path(__file__).resolve().parents[2]
RULE = "CA5394"
EXPECTED_ANALYZERS = (
    "Microsoft.CodeAnalysis.NetAnalyzers.dll",
    "Microsoft.CodeAnalysis.CSharp.NetAnalyzers.dll",
)
ANALYSIS_PROPERTIES = (
    "-p:EnableNETAnalyzers=true",
    "-p:AnalysisModeSecurity=All",
    "-p:RunAnalyzers=true",
    "-p:RunAnalyzersDuringBuild=true",
)
PROJECT = """<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net11.0</TargetFramework>
    <OutputType>Library</OutputType>
    <EnableNETAnalyzers>true</EnableNETAnalyzers>
    <RunAnalyzers>true</RunAnalyzers>
    <RunAnalyzersDuringBuild>true</RunAnalyzersDuringBuild>
    <TreatWarningsAsErrors>false</TreatWarningsAsErrors>
    <NuGetAudit>false</NuGetAudit>
    <ErrorLog>$(MSBuildProjectDirectory)/control.sarif,version=2.1</ErrorLog>
  </PropertyGroup>
</Project>
"""
CONTROLS = {
    "positive": "using System; public static class Fixture { public static int Sample(Random random) => random.Next(10); }\n",
    "negative": "using System.Security.Cryptography; public static class Fixture { public static int Sample() => RandomNumberGenerator.GetInt32(10); }\n",
    # Only a synthetic fixture: verify that a suppressed diagnostic is still
    # visible to our inventory, never change a product suppression.
    "suppressed": "#pragma warning disable CA5394\nusing System; public static class Fixture { public static int Sample(Random random) => random.Next(10); }\n",
}


def digest(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def command(args: list[str], cwd: Path, log: Path | None = None) -> str:
    process = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, check=False)
    if log is not None:
        log.write_text(process.stdout, encoding="utf-8")
    if process.returncode:
        raise RuntimeError(f"Command failed: {args[0]} (exit {process.returncode}); see {log}")
    return process.stdout


def selected_analyzers(sdk: Path, raw: str) -> dict:
    """Require the actual evaluated SDK-owned analyzer items, never guessed paths."""
    root = (sdk / "Sdks/Microsoft.NET.Sdk/analyzers").resolve(strict=True)
    items = json.loads(raw)["Items"]["Analyzer"]
    if not isinstance(items, list):
        raise ValueError("Expected MSBuild Analyzer item list")
    result = {}
    for name in EXPECTED_ANALYZERS:
        matches = []
        for item in items:
            full = item.get("FullPath")
            if isinstance(full, str) and Path(full).name == name:
                matches.append(Path(full))
        if len(matches) != 1:
            raise ValueError(f"Expected exactly one evaluated SDK analyzer: {name}")
        selected = matches[0]
        if not selected.is_absolute():
            raise ValueError(f"Non-absolute evaluated analyzer path: {name}")
        actual = selected.resolve(strict=True)
        try:
            actual.relative_to(root)
        except ValueError as exc:
            raise ValueError(f"Analyzer is not owned by the selected SDK: {name}") from exc
        if not actual.is_file() or not actual.stat().st_size:
            raise ValueError(f"Empty or invalid SDK analyzer: {name}")
        result[name] = {"path": actual.relative_to(sdk).as_posix(), "sha256": digest(actual)}
    return result


def qualify(output: Path) -> dict:
    sha = os.environ["GITHUB_SHA"]
    run = os.environ["GITHUB_RUN_ID"]
    attempt = os.environ["GITHUB_RUN_ATTEMPT"]
    if not re.fullmatch(r"[0-9a-f]{40}", sha) or not all(
        re.fullmatch(r"[1-9][0-9]*", item) for item in (run, attempt)
    ):
        raise ValueError("Invalid CI identity")
    if command(["git", "rev-parse", "HEAD"], ROOT).strip() != sha:
        raise ValueError("Wrong source revision")
    sdk_version = json.loads((ROOT / "global.json").read_text(encoding="utf-8"))["sdk"]["version"]
    if command(["dotnet", "--version"], ROOT).strip() != sdk_version:
        raise ValueError("SDK differs from the repository pin")
    matches = []
    for row in command(["dotnet", "--list-sdks"], ROOT).splitlines():
        match = re.fullmatch(r"([^ ]+) \[(.+)\]", row)
        if match and match.group(1) == sdk_version:
            matches.append(Path(match.group(2)) / sdk_version)
    if len(matches) != 1:
        raise ValueError("Cannot identify the selected SDK")
    sdk = matches[0].resolve()
    distribution = sdk.parent.parent
    output.mkdir(parents=True, exist_ok=False)
    notices = {}
    for name in ("LICENSE.txt", "ThirdPartyNotices.txt"):
        source = distribution / name
        if not source.is_file() or not source.stat().st_size:
            raise ValueError(f"Missing installed distribution notice: {name}")
        if name == "LICENSE.txt":
            license_text = source.read_text(encoding="utf-8", errors="strict").lower()
            if "mit license" not in license_text and "permission is hereby granted" not in license_text:
                raise ValueError("Installed license requires separate review")
        shutil.copyfile(source, output / name)
        notices[name] = digest(output / name)
    analyzer_files = None

    results = []
    with tempfile.TemporaryDirectory(prefix="qsec-sdk-control-") as temporary:
        root = Path(temporary)
        (root / "global.json").write_text(
            json.dumps({"sdk": {"version": sdk_version, "rollForward": "disable"}}), encoding="utf-8")
        (root / "NuGet.Config").write_text(
            '<?xml version="1.0" encoding="utf-8"?><configuration><packageSources><clear/></packageSources></configuration>',
            encoding="utf-8")
        for name, source in CONTROLS.items():
            work = root / name
            work.mkdir()
            project = work / "Fixture.csproj"
            project.write_text(PROJECT, encoding="utf-8")
            (work / "Fixture.cs").write_text(source, encoding="utf-8")
            command(["dotnet", "restore", str(project), "--configfile", str(root / "NuGet.Config")],
                    work, output / f"{name}-restore.log")
            evaluated = command(["dotnet", "msbuild", str(project), "-nologo",
                                 "-getItem:Analyzer", *ANALYSIS_PROPERTIES],
                                work, output / f"{name}-analyzer-items.json")
            selected = selected_analyzers(sdk, evaluated)
            if analyzer_files is not None and selected != analyzer_files:
                raise ValueError("Control builds selected different SDK analyzer binaries")
            analyzer_files = selected
            log = output / f"{name}-build.log"
            text = command(["dotnet", "build", str(project), "--no-restore",
                            "--disable-build-servers", "-t:Rebuild", "-p:UseSharedCompilation=false",
                            *ANALYSIS_PROPERTIES], work, log)
            if re.search(r"\b(?:warning|error)\s+(?:AD0001|AD0002|CS8032|CS8034|CS9057)\s*:", text):
                raise ValueError("Compiler reported an analyzer loading or execution failure")
            found = bool(re.search(r"\bwarning\s+" + RULE + r"\s*:", text))
            if found != (name == "positive"):
                raise ValueError(f"Unexpected {RULE} detection in {name} control")
            # Exercise the product inventory parser against genuine compiler
            # output from this SDK, not only hand-authored JSON fixtures.
            sarif = work / "control.sarif"
            document = load_json(sarif)
            aggregate = aggregate_sarif(document)
            matching = [item for item in document["runs"][0].get("results", [])
                        if item.get("ruleId") == RULE]
            active = [item for item in matching if not item.get("suppressions")]
            suppressed = [item for item in matching
                          if any(entry.get("kind") == "inSource"
                                 for entry in item.get("suppressions", []))]
            if bool(active) != (name == "positive") or bool(suppressed) != (name == "suppressed"):
                raise ValueError("Native compiler SARIF did not match the synthetic control")
            if name == "negative" and matching:
                raise ValueError("Unexpected synthetic negative-control result")
            if name == "suppressed" and not aggregate["descriptorSuppression"].get("inSource"):
                raise ValueError("Synthetic source-suppression metadata missing")
            retained = output / f"{name}-synthetic.sarif"
            shutil.copyfile(sarif, retained)
            results.append({"control": name, "expectedDiagnostic": name == "positive",
                            "diagnosticObserved": found, "buildLogSha256": digest(log),
                            "evaluatedAnalyzerItemsSha256": digest(output / f"{name}-analyzer-items.json"),
                            "syntheticSarifSha256": digest(retained),
                            "nativeSarifAggregate": aggregate})
    return {"schemaVersion": 1, "sourceSha": sha, "runId": run, "attempt": attempt,
            "sdkVersion": sdk_version, "rule": RULE, "controls": results,
            "distributionNotices": notices, "evaluatedSdkAnalyzers": analyzer_files,
            "status": "SYNTHETIC_CONTROL_PASS", "productSastStatus": "NOT_EVALUATED",
            "licenseReviewStatus": "NOTICE_CAPTURED_REVIEW_PENDING",
            "releaseAdmission": "NOT_EVALUATED"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    output.relative_to(ROOT / "artifacts")
    result = qualify(output)
    (output / "receipt.json").write_text(json.dumps(result, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"SDK synthetic security control passed: {RULE}; product SAST NOT_EVALUATED")
