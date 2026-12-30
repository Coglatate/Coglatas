"""Inventory original Angular LCOV using the historical QSEC product scope."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess


ROOT = Path(__file__).resolve().parents[2]
ANGULAR_TEST_DATA = {
    "frontend/src/app/features/aq/aq-attempt-order.vectors.json",
    "frontend/src/app/features/aq/aq-draft-order.vectors.json",
}


def relative_source(name: str) -> str:
    if (not isinstance(name, str) or not name or name.startswith("/")
            or "\\" in name or ":" in name
            or any(part in ("", ".", "..") for part in name.split("/"))):
        raise ValueError("Invalid repository-relative source path")
    return name


def language(name: str) -> str | None:
    suffix = Path(name).suffix
    if suffix == ".py":
        return "python"
    if suffix in (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts"):
        return "web"
    if name.startswith("frontend/") and suffix == ".html":
        return "web"
    return None


def product_web_path(name: str) -> bool:
    """The active Angular source/public tree; test, story and mock bodies are not product code."""
    parts = relative_source(name).split("/")
    return (language(name) == "web"
            and (name.startswith("frontend/src/") or name.startswith("frontend/public/"))
            and not {"test", "tests", "testing", "__tests__", "mocks", "fixtures", "stories"}.intersection(parts)
            and not re.search(r"\.(?:spec|test|stories|story|mock|fixture|d)\.(?:[cm]?js|[cm]?ts|jsx|tsx|html)$", parts[-1]))


def uint(text: str) -> int:
    if not re.fullmatch(r"[0-9]+", text):
        raise ValueError("Invalid native line/count")
    return int(text)


def add_line(rows: dict[int, int], number: str, visits: str) -> None:
    line, count = uint(number), uint(visits)
    if not line or line in rows:
        raise ValueError("Invalid or duplicate native line")
    rows[line] = count


def lcov(path: Path) -> tuple[dict[str, dict[int, int]], int]:
    files = {}
    current = None
    rows = {}
    totals = {}
    disagreements = 0
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("SF:"):
            if current is not None:
                raise ValueError("Unterminated LCOV record")
            current = relative_source(line[3:])
            if current in files:
                raise ValueError("Duplicate native source record")
            rows, totals = {}, {}
        elif line.startswith("DA:"):
            if current is None:
                raise ValueError("LCOV line outside source record")
            fields = line[3:].split(",")
            if len(fields) not in (2, 3):
                raise ValueError("Invalid LCOV line")
            add_line(rows, fields[0], fields[1])
        elif line.startswith(("LF:", "LH:")):
            key, value = line.split(":", 1)
            if current is None or key in totals:
                raise ValueError("Invalid LCOV summary")
            totals[key] = uint(value)
        elif line == "end_of_record":
            if current is None or set(totals) != {"LF", "LH"}:
                raise ValueError("Incomplete LCOV record")
            disagreements += totals != {"LF": len(rows), "LH": sum(v > 0 for v in rows.values())}
            files[current] = rows
            current = None
        # Branch and function rows are not used by this line-only metric.
    if current is not None or not files or not any(files.values()):
        raise ValueError("Empty or incomplete LCOV")
    return files, disagreements


def inventory(report: Path, tracked: set[str]) -> dict:
    sources, disagreements = lcov(report)
    totals = {
        kind: {"files": 0, "lineRecords": 0, "visitedLineRecords": 0}
        for kind in ("product", "nonProduct")
    }
    excluded = []
    for name, rows in sources.items():
        angular = name.startswith(("frontend/src/", "frontend/public/"))
        if name not in tracked or not angular or (language(name) != "web" and name not in ANGULAR_TEST_DATA):
            raise ValueError("Unexpected Angular LCOV source.")
        kind = "product" if product_web_path(name) else "nonProduct"
        if kind == "nonProduct":
            excluded.append(name)
        totals[kind]["files"] += 1
        totals[kind]["lineRecords"] += len(rows)
        totals[kind]["visitedLineRecords"] += sum(count > 0 for count in rows.values())
    if not totals["product"]["visitedLineRecords"]:
        raise ValueError("No visited Angular product lines.")
    return {
        **totals,
        "nonProductSources": sorted(excluded),
        "nativeSummaryDisagreements": disagreements,
    }


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("source_sha")
    parser.add_argument("report_sha256")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.source_sha):
        raise ValueError("Expected a full source commit SHA.")
    if digest(args.report) != args.report_sha256:
        raise ValueError("Angular LCOV digest differs from the producer receipt.")
    tree = subprocess.check_output(
        ["git", "ls-tree", "-r", "-z", args.source_sha, "--", "frontend"],
        cwd=ROOT,
    )
    tracked = set()
    for line in tree.decode("utf-8").split("\0"):
        if line:
            entry, name = line.split("\t", 1)
            if entry.startswith(("100644 blob ", "100755 blob ")):
                tracked.add(name)
    result = inventory(args.report, tracked)
    if digest(args.report) != args.report_sha256:
        raise ValueError("Angular LCOV changed during verification.")
    print(json.dumps({
        "sourceSha": args.source_sha,
        "reportSha256": args.report_sha256,
        **result,
    }, sort_keys=True))


if __name__ == "__main__":
    main()
