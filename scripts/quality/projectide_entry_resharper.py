"""Exact, read-only Pure Core composition for the ordinary ReSharper PR gate."""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
from typing import Collection
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/ci"))
from ci_safe_xml import parse_xml_file
ENTRY_SOURCE_PREFIX = "tests/Coglatas.ProjectIde.Entry.Tests/"
PROJECT = ENTRY_SOURCE_PREFIX + "Coglatas.ProjectIde.Entry.Tests.csproj"
ENTRY_WITNESS_INPUTS = {
    "scripts/quality/projectide_entry_resharper.py",
    "scripts/quality/check-resharper-pr-sarif.py",
    ".github/workflows/resharper_pr.yml",
    "Coglatas.slnx",
}
PRODUCT = "94ed17f8d22c0d9bb2ed2bdd149a5c8357b654f3"


def evidence_directory(directory, scratch=None):
    """Use an existing evidence directory, bounded by runner scratch in hosted CI."""
    directory = Path(directory)
    if directory.is_symlink():
        raise ValueError("Evidence directory must not be a symlink")
    resolved = directory.resolve(strict=True)
    if not resolved.is_dir():
        raise ValueError("Evidence directory must be a directory")
    if scratch is not None:
        anchor = Path(scratch).resolve(strict=True)
        if resolved == anchor or not resolved.is_relative_to(anchor):
            raise ValueError("Evidence directory must be below runner scratch")
    return resolved


def report_file(report: Path, name: str) -> Path:
    """Resolve only fixed report members without following linked file entries."""
    if Path(name).name != name or name in ("", ".", ".."):
        raise ValueError("Invalid report member")
    path = report / name
    if path.is_symlink() or (path.exists() and (not path.is_file() or path.stat().st_nlink != 1)):
        raise ValueError("Report member must be an unlinked regular file")
    return path


def entry_source_path(root: Path, relative: str) -> Path:
    if not isinstance(relative, str) or "\\" in relative or not relative.startswith(ENTRY_SOURCE_PREFIX):
        raise ValueError("Invalid Entry source identity")
    parts = relative.split("/")
    if any(part in ("", ".", "..") for part in parts) or not relative.endswith(".cs"):
        raise ValueError("Invalid Entry source identity")
    path = root
    for part in parts:
        path = path / part
        if path.is_symlink():
            raise ValueError("Entry source must not traverse symlinks")
    if not path.resolve(strict=True).is_relative_to(root.resolve(strict=True)):
        raise ValueError("Entry source is outside the composition")
    if not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError("Entry source must be an unlinked regular file")
    return path


def execute(args: list[str], root: Path, log: Path | None = None) -> str:
    if log is not None:
        log = report_file(log.parent, log.name)
    result = subprocess.run(args, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, encoding="utf-8", errors="replace")
    if log is not None:
        log.write_text(result.stdout, encoding="utf-8")
    if result.returncode:
        raise ValueError(f"Command failed with exit {result.returncode}: {args[:3]}")
    return result.stdout.strip()


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_gate():
    spec = importlib.util.spec_from_file_location("sarif_gate", ROOT / "scripts/quality/check-resharper-pr-sarif.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def validate_report(path: Path, root: Path, revision: str) -> dict:
    value = json.loads(path.read_text(encoding="utf-8"))
    load_gate().validate_sarif(value)
    if len(value["runs"]) != 1:
        raise ValueError("Expected one complete InspectCode invocation")
    run = value["runs"][0]
    if run["tool"]["driver"].get("fullName") != "JetBrains Inspect Code 2026.2.2":
        raise ValueError("Unexpected InspectCode version")
    if [item.get("revisionId") for item in run.get("versionControlProvenance", [])] != [revision]:
        raise ValueError("SARIF revision does not match the exact composition")
    expected_uri = unquote(root.resolve().as_uri()).rstrip("/") + "/"
    actual_uri = unquote(run.get("originalUriBaseIds", {}).get("solutionDir", {}).get("uri", ""))
    if (actual_uri.casefold() if os.name == "nt" else actual_uri) != (expected_uri.casefold() if os.name == "nt" else expected_uri):
        raise ValueError("SARIF solution root mismatch")
    return run


def has_integrated_entry(root: Path) -> bool:
    return any(element.get("Path") == PROJECT
               for element in parse_xml_file(root / "Coglatas.slnx").iter("Project"))


def entry_source_witnesses(changed: Collection[str]) -> list[str]:
    if not any(path.startswith(ENTRY_SOURCE_PREFIX) or path in ENTRY_WITNESS_INPUTS for path in changed):
        return []
    changed_sources = sorted(path for path in changed
                             if path.startswith(ENTRY_SOURCE_PREFIX) and path.endswith(".cs"))
    return changed_sources or [
        ENTRY_SOURCE_PREFIX + "EntryContractTests.cs",
        ENTRY_SOURCE_PREFIX + "SourceAndRunEntryTests.cs",
    ]


def prepare(args) -> None:
    args.report = evidence_directory(args.report)
    sys.path.insert(0, str(ROOT / "tests/ci"))
    from projectide_entry_isolated import (PRODUCT_BASE, TEST_BASE, TEST_PATHS, REUSED_BASE,
                                           REUSED_HEAD, REUSED_PATHS, git, owned_commits)
    selected = args.projects.read_text().splitlines()
    # Once the independent Entry project belongs to the reviewed integration solution,
    # inspect that exact checkout rather than cherry-picking an older test branch.
    # Preserve the historical isolated-composition path below for the original PR.
    if has_integrated_entry(ROOT):
        changed = load_gate().read_changed_files(args.changed)
        source_paths = entry_source_witnesses(changed)
        if source_paths:
            if selected and Path(PROJECT).stem not in selected:
                raise ValueError("InspectCode scope excludes required integrated Entry witnesses")
            source_files = {path: entry_source_path(ROOT, path) for path in source_paths}
            candidate = git(ROOT, "rev-parse", "HEAD")
            receipt = dict(compositionCommit=candidate, integratedEntry=True,
                           projects=selected,
                           changedCompiledSources={path: digest(file) for path, file in source_files.items()})
            report_file(args.report, "composition.json").write_text(json.dumps(receipt, indent=2) + "\n",
                                                            encoding="utf-8")
        with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8") as output:
            output.write(f"RESHARPER_ROOT={ROOT}\n")
        return
    if Path(PROJECT).stem not in selected:
        # All unrelated PRs retain the existing shared-build inspection path.
        with Path(os.environ["GITHUB_ENV"]).open("a") as output:
            output.write(f"RESHARPER_ROOT={ROOT}\n")
        return
    if os.environ.get("GITHUB_HEAD_REF") != "test/projectide-pure-core-entry-20261107" or os.environ.get("GITHUB_BASE_REF") != "SecurityTestImplimation":
        raise ValueError("Independent entry composition is restricted to its existing Draft PR")
    head = os.environ["HEAD_SHA"]
    owned_commits(ROOT, PRODUCT_BASE, PRODUCT,
                  ("src/Coglatas.Domain/ProjectIde/", "tools/Coglatas.SecurityArchitecture/", "docs/verification/"))
    tests = owned_commits(ROOT, TEST_BASE, head, TEST_PATHS)
    reused = owned_commits(ROOT, REUSED_BASE, REUSED_HEAD, REUSED_PATHS)
    target = args.worktree.resolve()
    if target.exists():
        raise ValueError("Fresh analysis worktree required")
    git(ROOT, "worktree", "add", "--detach", str(target), PRODUCT)
    for commit in tests + reused:
        git(target, "-c", "commit.gpgsign=false", "-c", "user.name=Pure Core quality verification",
            "-c", "user.email=quality@example.invalid", "cherry-pick", commit)
    if git(target, "diff", PRODUCT, "HEAD", "--", "src", "tools"):
        raise ValueError("Independent tests changed Product source")
    # Settings and all ordinary solution projects must remain in scope.
    for path in (".editorconfig", "global.json", "Coglatas.slnx.DotSettings"):
        if git(ROOT, "ls-tree", "HEAD", "--", path) != git(target, "ls-tree", "HEAD", "--", path):
            raise ValueError("Composition changed shared inspection settings")
    baseline = parse_xml_file(ROOT / "Coglatas.slnx")
    solution = parse_xml_file(target / "Coglatas.slnx")
    if not {p.get("Path") for p in baseline.iter("Project")} <= {p.get("Path") for p in solution.iter("Project")}:
        raise ValueError("Composition lost ordinary solution projects")
    receipt = dict(productHead=PRODUCT, testHead=head, reusedTestHead=REUSED_HEAD,
                   analyzedRevision=git(ROOT, "rev-parse", "HEAD"),
                   compositionCommit=git(target, "rev-parse", "HEAD"),
                   compositionTree=git(target, "rev-parse", "HEAD^{tree}"), projects=selected)
    report_file(args.report, "composition.json").write_text(json.dumps(receipt, indent=2) + "\n")
    execute(["dotnet", "sln", "Coglatas.slnx", "add", PROJECT], target)
    receipt["analysisSolutionSha256"] = digest(target / "Coglatas.slnx")
    execute(["dotnet", "restore", "Coglatas.slnx", "--disable-parallel"], target, report_file(args.report, "composition-restore.log"))
    execute(["dotnet", "build", "Coglatas.slnx", "-c", "Release", "--no-restore", "-warnaserror"], target,
            report_file(args.report, "composition-build.log"))
    compiled = json.loads(execute(["dotnet", "msbuild", PROJECT, "-getItem:Compile", "-p:Configuration=Release"], target))
    sources = {Path(item["FullPath"]).resolve().relative_to(target).as_posix()
               for item in compiled["Items"]["Compile"]}
    gate = load_gate()
    changed = gate.read_changed_files(args.changed)
    expected = {p for p in changed if p.startswith("tests/Coglatas.ProjectIde.Entry.Tests/") and p.endswith(".cs")}
    if not expected or not expected <= sources:
        raise ValueError("Changed independent source missing from compiled project model")
    receipt["changedCompiledSources"] = {p: digest(entry_source_path(target, p)) for p in sorted(expected)}
    report_file(args.report, "composition.json").write_text(json.dumps(receipt, indent=2) + "\n")
    with Path(os.environ["GITHUB_ENV"]).open("a") as output:
        output.write(f"RESHARPER_ROOT={target}\n")


def verify(args) -> None:
    args.report = evidence_directory(args.report)
    receipt_path = report_file(args.report, "composition.json")
    if not receipt_path.exists():
        if Path(PROJECT).stem in args.projects.read_text().splitlines():
            raise ValueError("Required independent composition receipt is missing")
        return
    receipt = json.loads(receipt_path.read_text())
    root = Path(os.environ["RESHARPER_ROOT"]).resolve(strict=True)
    normal = validate_report(report_file(args.report, "inspectcode.sarif.json"), root, receipt["compositionCommit"])
    paths = receipt["changedCompiledSources"]
    if not isinstance(paths, dict) or not paths:
        raise ValueError("Missing changed Entry source identities")
    sources = {p: entry_source_path(root, p) for p in paths}
    originals = {p: file.read_bytes() for p, file in sources.items()}
    if any(hashlib.sha256(content).hexdigest() != paths[p] for p, content in originals.items()):
        raise ValueError("Entry source does not match its recorded digest")
    probe = report_file(args.report, "scope-probe.sarif.json")
    probe_log = report_file(args.report, "scope-probe.log")
    # A real WARNING in every changed source proves InspectCode actually visits
    # the files, including a clean report with zero findings. Never gate probes.
    try:
        for index, path in enumerate(paths):
            with sources[path].open("a", encoding="utf-8") as source:
                source.write(f"\ninternal sealed class InspectionScopeProbe{index} {{ private int scopeProbe = 1; public int Value => scopeProbe; }}\n")
        command = [os.environ["RESHARPER_JB"], "inspectcode", "Coglatas.slnx", f"--output={probe}",
                   "--severity=WARNING", "--no-swea", "--no-build", "--no-updates",
                   "--properties:Configuration=Release", "--properties:RunAnalyzers=false", "--verbosity=WARN"]
        command += [f"--project={project}" for project in receipt["projects"]]
        execute(command, root, probe_log)
        report = validate_report(probe, root, receipt["compositionCommit"])
        gate = load_gate()
        visited = {location[0] for item in report["results"]
                   if item.get("ruleId") == "InconsistentNaming" and "scopeProbe" in item.get("message", {}).get("text", "")
                   and (location := gate.first_location(item, root)) is not None}
        if not set(paths) <= visited:
            raise ValueError("InspectCode did not report the WARNING probe in every changed source")
    finally:
        for path, content in originals.items():
            sources[path].write_bytes(content)
    if any(digest(sources[p]) != expected for p, expected in paths.items()):
        raise ValueError("Analysis source restoration failed")
    receipt.update(scopeProbe="Passed", normalResultCount=len(normal["results"]),
                   sarifSha256=digest(report_file(args.report, "inspectcode.sarif.json")),
                   probeSarifSha256=digest(probe))
    report_file(args.report, "composition.json").write_text(json.dumps(receipt, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("prepare", "verify"))
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--projects", type=Path)
    parser.add_argument("--changed", type=Path)
    parser.add_argument("--worktree", type=Path)
    arguments = parser.parse_args()
    scratch = os.environ["RUNNER_TEMP"] if os.environ.get("GITHUB_ACTIONS") == "true" else None
    arguments.report = evidence_directory(arguments.report, scratch)
    (prepare if arguments.mode == "prepare" else verify)(arguments)
