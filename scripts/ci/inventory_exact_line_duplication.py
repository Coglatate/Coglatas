#!/usr/bin/env python3
"""Diagnostic exact repeated-line inventory, not a Sonar CPD replacement.

Within each language, index windows of ten consecutive nonblank physical
lines after stripping leading/trailing whitespace. Only disjoint occurrences
qualify (different files, or nonoverlapping ranges of one file). Count the
union of participating physical lines, not the sum of overlapping windows.
No source excerpts, paths, or matching hashes are published. The denominator
is changed nonblank physical lines, NOT executable lines or tokens.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
import os
from pathlib import Path
import re

from inventory_changed_csharp_coverage import changed_lines, git
from inventory_changed_native_lines import compile_pattern, relative_source
from verify_native_coverage_evidence import digest, owned_file, validate_identity

ROOT = Path(__file__).resolve().parents[2]
SCOPE = "governance/quality-analysis-scope.properties"
WINDOW = 10
FAMILIES = {
    ".cs": "csharp", ".py": "python", ".js": "javascript",
    ".mjs": "javascript", ".cjs": "javascript", ".ts": "typescript",
    ".mts": "typescript", ".cts": "typescript", ".tsx": "typescript",
    ".jsx": "javascript", ".html": "html", ".css": "css", ".scss": "scss",
}


def exclusions(text: str) -> list[re.Pattern]:
    pairs = {}
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if not sep or key in pairs:
            raise ValueError("Invalid scope property")
        pairs[key] = value
    if pairs.get("source.encoding") != "UTF-8" or not pairs.get("duplication.exclusions"):
        raise ValueError("Missing duplication scope")
    return [compile_pattern(value) for value in pairs["duplication.exclusions"].split(",")]


def read_source(root: Path, name: str, sha: str) -> list[str]:
    relative_source(name)
    path = root / name
    if any(root.joinpath(*name.split("/")[:i]).is_symlink()
           for i in range(1, len(name.split("/")) + 1)) or not path.is_file():
        raise ValueError("Unsafe duplication source")
    raw = path.read_bytes()
    if raw != git(root, "show", sha + ":" + name):
        raise ValueError("Duplication source differs from Git")
    if b"\0" in raw:
        raise ValueError("NUL in duplication source")
    # Only LF defines physical line positions; remove one final empty record.
    text = raw.decode("utf-8-sig")
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return [line.strip() for line in lines]


def duplicate_lines(sources: dict[str, list[str]], width: int = WINDOW) -> tuple[dict[str, set[int]], int]:
    if type(width) is not int or width < 2:
        raise ValueError("Invalid duplicate window")
    windows = defaultdict(list)
    for name, lines in sources.items():
        for offset in range(len(lines) - width + 1):
            block = lines[offset:offset + width]
            if not all(block):
                continue
            # Exact tuple equality, no collision-dependent matching.
            windows[tuple(block)].append((name, offset + 1))
    marked = defaultdict(set)
    groups = 0
    for occurrences in windows.values():
        if len(occurrences) < 2:
            continue
        names = {name for name, _ in occurrences}
        qualified = []
        if len(names) > 1:
            qualified = occurrences
        else:
            first = min(start for _, start in occurrences)
            last = max(start for _, start in occurrences)
            qualified = [(name, start) for name, start in occurrences
                         if start - first >= width or last - start >= width]
        if len(qualified) < 2:
            continue
        groups += 1
        for name, start in qualified:
            marked[name].update(range(start, start + width))
    return dict(marked), groups


def summarize(sources: dict[str, list[str]], changes: dict[str, set[int]], width: int = WINDOW) -> dict:
    duplicated, groups = duplicate_lines(sources, width)
    changed_nonblank = duplicate_changed = 0
    for name, lines in changes.items():
        if name not in sources:
            raise ValueError("Changed duplication source missing")
        text = sources[name]
        if any(line < 1 or line > len(text) for line in lines):
            raise ValueError("Changed duplication line outside source")
        relevant = {line for line in lines if text[line - 1]}
        changed_nonblank += len(relevant)
        duplicate_changed += len(relevant & duplicated.get(name, set()))
    return {
        "files": len(sources),
        "nonblankLines": sum(bool(line) for lines in sources.values() for line in lines),
        "repeatedWindowGroups": groups,
        "duplicatedNonblankLines": sum(map(len, duplicated.values())),
        "changedNonblankLines": changed_nonblank,
        "duplicatedChangedNonblankLines": duplicate_changed,
        "changedRepeatedLineRatio": {"numerator": duplicate_changed, "denominator": changed_nonblank}
        if changed_nonblank else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = ROOT.resolve()
    sha, run, attempt = (os.environ[key] for key in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"))
    if git(root, "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Checkout differs from run SHA")
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    validate_identity(sha, tree, run, attempt)
    policy = owned_file(root, SCOPE)
    if policy.read_bytes() != git(root, "show", sha + ":" + SCOPE):
        raise ValueError("Duplication scope differs from Git")
    excluded = exclusions(policy.read_text(encoding="utf-8"))
    def included(name):
        return Path(name).suffix in FAMILIES and not any(p.fullmatch(name) for p in excluded)
    changes = changed_lines(root, args.base, sha, include=included, pathspecs=())
    names = git(root, "ls-files", "-z").decode("utf-8").split("\0")
    names = [name for name in names if included(name)]
    if not names:
        raise ValueError("No duplication subjects")
    summaries = {}
    for family in sorted(set(FAMILIES.values())):
        members = {name: read_source(root, name, sha) for name in names
                   if FAMILIES[Path(name).suffix] == family}
        summaries[family] = summarize(members, {name: lines for name, lines in changes.items()
                                               if FAMILIES[Path(name).suffix] == family})
    result = {"schemaVersion": 1, "metric": "EXACT_REPEATED_NONBLANK_PHYSICAL_LINES",
              "windowLines": WINDOW, "status": "INVENTORY_COMPLETE",
              "baseSha": args.base, "sourceSha": sha, "treeSha": tree,
              "runId": run, "attempt": attempt, "scopeSha256": digest(policy),
              "families": summaries, "qualityStatus": "NOT_EVALUATED",
              "releaseAdmission": "NOT_EVALUATED"}
    output = args.output.resolve()
    output.relative_to(root / "artifacts")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, indent=2, sort_keys=True)
        stream.write("\n")
    print("Exact repeated-line inventory complete; quality NOT_EVALUATED")


if __name__ == "__main__":
    main()
