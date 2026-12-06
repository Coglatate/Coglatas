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

ROOT = Path(__file__).resolve().parents[2]
RULE = "CA5394"
PROJECT = """<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net11.0</TargetFramework>
    <OutputType>Library</OutputType>
    <EnableNETAnalyzers>true</EnableNETAnalyzers>
    <RunAnalyzers>true</RunAnalyzers>
    <RunAnalyzersDuringBuild>true</RunAnalyzersDuringBuild>
    <TreatWarningsAsErrors>false</TreatWarningsAsErrors>
    <NuGetAudit>false</NuGetAudit>
  </PropertyGroup>
</Project>
"""
CONTROLS = {
    "positive": "using System; public static class Fixture { public static int Sample(Random random) => random.Next(10); }\n",
    "negative": "using System.Security.Cryptography; public static class Fixture { public static int Sample() => RandomNumberGenerator.GetInt32(10); }\n",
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
    analyzer_files = {}
    analyzer_root = sdk / "Sdks/Microsoft.NET.Sdk/analyzers/dotnet/cs"
    for name in ("Microsoft.CodeAnalysis.NetAnalyzers.dll", "Microsoft.CodeAnalysis.CSharp.NetAnalyzers.dll"):
        path = analyzer_root / name
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f"SDK analyzer missing: {name}")
        analyzer_files[name] = digest(path)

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
            log = output / f"{name}-build.log"
            text = command(["dotnet", "build", str(project), "--no-restore",
                            "--disable-build-servers", "-t:Rebuild", "-p:UseSharedCompilation=false",
                            "-p:AnalysisModeSecurity=All", "-p:RunAnalyzers=true",
                            "-p:RunAnalyzersDuringBuild=true"], work, log)
            found = bool(re.search(r"\bwarning\s+" + RULE + r"\s*:", text))
            if found != (name == "positive"):
                raise ValueError(f"Unexpected {RULE} detection in {name} control")
            results.append({"control": name, "expectedDiagnostic": name == "positive",
                            "diagnosticObserved": found, "buildLogSha256": digest(log)})
    return {"schemaVersion": 1, "sourceSha": sha, "runId": run, "attempt": attempt,
            "sdkVersion": sdk_version, "rule": RULE, "controls": results,
            "distributionNotices": notices, "analyzerSha256": analyzer_files,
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
