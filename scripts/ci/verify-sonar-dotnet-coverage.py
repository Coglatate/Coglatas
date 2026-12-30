#!/usr/bin/env python3
"""Reject missing, empty or unmappable C# coverage before Sonar publication."""

from __future__ import annotations

import argparse
from collections.abc import Callable
import hashlib
from heapq import nsmallest
import json
import re
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

from ci_safe_xml import parse_xml_file

ROOT = Path(__file__).resolve().parents[2]
POINT_FIELDS = {
    "SequencePoint": ("sl", "sc", "el", "ec", "ordinal", "uspid"),
    "BranchPoint": ("sl", "offset", "offsetend", "path", "ordinal"),
}


def _production_file_ids(module: ET.Element, root: Path, report_root: str | None = None) -> dict[str, str]:
    """Map actual production source IDs without crediting tests or generated files."""
    files = {}
    for item in module.findall("./Files/File"):
        original = item.attrib["fullPath"]
        if report_root is not None and not original.startswith("/_/"):
            prefix = report_root + "/"
            if not original.startswith(prefix):
                raise ValueError("Coverage path is outside the recorded checkout root")
            original = "/_/" + original[len(prefix):]
        if original.startswith("/_/"):
            # The deterministic PDB prefix is a source identity, not a host
            # directory. Bind it to this checkout without changing report bytes.
            relative = original[3:]
            if (not relative or "\\" in relative or ":" in relative
                    or any(part in ("", ".", "..") for part in relative.split("/"))):
                raise ValueError("Invalid deterministic source path")
            path = root / relative
        else:
            path = Path(original)
        path = (root / path).resolve()
        relative = path.relative_to(root.resolve())
        # Tests/tools can be measured but cannot satisfy production coverage.
        if (relative.parts[0] == "src" and path.suffix == ".cs"
                and not {"bin", "obj"}.intersection(relative.parts)):
            if not path.is_file():
                raise ValueError("Coverage references missing production source")
            files[item.attrib["uid"]] = relative.as_posix()
    return files


def verify_report(report: Path, root: Path) -> dict:
    """Check actual sequence points, not the report's claimed summary totals."""
    document = parse_xml_file(report)
    if document.tag != "CoverageSession":
        raise ValueError("Expected OpenCover CoverageSession")
    production_files: set[str] = set()
    points = covered = 0
    for module in document.findall("./Modules/Module"):
        files = _production_file_ids(module, root)
        for point in module.findall(".//SequencePoint"):
            visits = int(point.attrib["vc"])
            if visits < 0:
                raise ValueError("Negative visit count")
            if point.attrib["fileid"] in files:
                production_files.add(files[point.attrib["fileid"]])
                points += 1
                covered += visits > 0
    if not points or not covered:
        raise ValueError("No executed production sequence points")
    return {
        "reportSha256": hashlib.sha256(report.read_bytes()).hexdigest(),
        "productionFiles": len(production_files),
        "sequencePoints": points,
        "visitedSequencePoints": covered,
    }


def native_production_points(
    report: Path, root: Path, tracked: set[str], *, report_root: str | None = None
) -> dict[tuple, int]:
    """Read native sequence and branch visit counts without modifying report bytes."""
    if report_root is not None and (
        not report_root.startswith("/") or "\\" in report_root or ":" in report_root
        or any(part in ("", ".", "..") for part in report_root[1:].split("/"))
    ):
        raise ValueError("Expected an absolute Linux checkout root without a trailing slash")
    document = parse_xml_file(report)
    if document.tag != "CoverageSession":
        raise ValueError("Expected OpenCover CoverageSession")

    points = {}
    for module in document.findall("./Modules/Module"):
        identifiers = [item.attrib["uid"] for item in module.findall("./Files/File")]
        known_ids = set(identifiers)
        if len(identifiers) != len(known_ids):
            raise ValueError("Duplicate OpenCover file identity")
        files = _production_file_ids(module, root, report_root)
        if set(files.values()) - tracked:
            raise ValueError("Untracked production coverage source")
        for cls in module.findall("./Classes/Class"):
            for method in cls.findall("./Methods/Method"):
                file_ref = method.find("FileRef")
                for tag, attributes in POINT_FIELDS.items():
                    for point in method.findall(f"./{tag}s/{tag}"):
                        uid = point.get("fileid") or (file_ref.get("uid") if file_ref is not None else None)
                        if uid not in known_ids:
                            raise ValueError("Unmapped native point file identity")
                        if uid not in files:
                            continue
                        coordinates = tuple(int(point.attrib[name]) for name in attributes)
                        visits = int(point.attrib["vc"])
                        owner = (module.findtext("ModuleName"), cls.findtext("FullName"), method.findtext("Name"))
                        if not all(owner) or visits < 0 or coordinates[0] < 1 or min(coordinates) < 0:
                            raise ValueError("Invalid native point identity or visit count")
                        key = (tag, *owner, files[uid], *coordinates)
                        if key in points:
                            raise ValueError("Duplicate native point identity")
                        points[key] = visits
    if not points:
        raise ValueError("No tracked native coverage points")
    return points


def native_visit_difference(key: tuple, control: int, shards: list[int]) -> dict:
    """Describe an observed delta, without attributing a cause to the collector."""
    kind, module, owner, method, source, *coordinates = key
    total = sum(shards)
    if control == total or control < 0 or len(shards) < 2 or min(shards) < 0:
        raise ValueError("Expected unequal nonnegative control and combined shard visits")
    return {
        "kind": kind, "module": module, "class": owner, "method": method, "source": source,
        "coordinates": dict(zip(POINT_FIELDS[kind], coordinates, strict=True)),
        "controlVisits": control, "shardVisits": list(shards), "combinedVisits": total,
        "difference": ("shards-only" if not control else "control-only" if not total
                       else "count-increase" if total > control else "count-decrease"),
        "cause": "UNRESOLVED",
    }


def compare_coverage_shards(
    control: Path, shards: list[Path], root: Path, tracked: set[str], *,
    report_root: str | None = None, include_visit_counts: bool = False,
    record_difference: Callable[[dict], None] | None = None,
) -> dict:
    if record_difference is not None and not include_visit_counts:
        raise ValueError("A discrepancy register requires complete visit counts")
    if len(shards) < 2 or len({path.resolve() for path in [control, *shards]}) != len(shards) + 1:
        raise ValueError("Supply distinct reports for the control and at least two shards")
    expected = native_production_points(control, root, tracked, report_root=report_root)
    observed = {}
    lane_visits = []
    for report in shards:
        points = native_production_points(report, root, tracked, report_root=report_root)
        # A union can hide a point omitted by just one collector. Missing visits
        # are unknown, even if another shard already accounts for the total.
        if include_visit_counts and points.keys() != expected.keys():
            raise ValueError("Incomplete native point inventory for visit counts")
        if record_difference is not None:
            lane_visits.append(points)
        for key, visits in points.items():
            observed[key] = observed.get(key, 0) + visits
        del points

    missing = changed = 0
    count_differences = {"SequencePoint": 0, "BranchPoint": 0}
    for key, control_visits in expected.items():
        shard_visits = observed.get(key)
        if shard_visits is None:
            missing += 1
        elif control_visits != shard_visits:
            count_differences[key[0]] += 1
            changed += bool(control_visits) != bool(shard_visits)
            # Private offline sink only. Preserve failure semantics and bounded CI output.
            if record_difference is not None:
                record_difference(native_visit_difference(key, control_visits, [lane[key] for lane in lane_visits]))
    extra = len(observed) - len(expected) + missing

    visit_counts = {
        "observedCountsEqual": not (missing or extra or any(count_differences.values())),
        "differingSequencePoints": count_differences["SequencePoint"],
        "differingBranchPoints": count_differences["BranchPoint"],
    }
    if missing or extra or changed:
        # Keep failure output small and exclude labels from the collector.
        examples = nsmallest(
            8,
            ((key[4], key[5:], key[0], bool(expected[key]), bool(observed[key]))
             for key in expected if key in observed and bool(expected[key]) != bool(observed[key])),
        )
        details = [{"source": path, "coordinates": coordinates, "kind": kind,
                    "controlVisited": control_hit, "shardsVisited": shard_hit}
                   for path, coordinates, kind, control_hit, shard_hit in examples]
        count_detail = f"visit counts: {json.dumps(visit_counts)}; " if include_visit_counts else ""
        raise ValueError(
            f"Native coverage differs: {missing} missing, {extra} extra, {changed} changed hit states; "
            f"{count_detail}changed hit examples: {json.dumps(details)}"
        )

    result = {"scope": "OFFLINE_COVERAGE_COMPARISON_ONLY", "shards": len(shards)}
    for tag in ("SequencePoint", "BranchPoint"):
        visits = [count for key, count in expected.items() if key[0] == tag]
        if not visits:
            raise ValueError(f"No native {tag} coverage to compare")
        result[tag] = {"total": len(visits), "visited": sum(count > 0 for count in visits)}
    if include_visit_counts:
        # Raw execution frequency depends on the test host and workload topology.
        result["visitCounts"] = visit_counts
    return result


def select_collector_report(folder: Path) -> tuple[Path, int]:
    """Require one collector report and only identical native VSTest copies."""
    reports = sorted(folder.glob("**/coverage.opencover.xml"))
    primary = [p for p in reports if p.parent.parent == folder and re.fullmatch(
        r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", p.parent.name)]
    if len(primary) != 1:
        print(json.dumps({"reportCount": len(reports), "collectorCount": len(primary)}))
        raise ValueError("Expected one fresh backend collector report")
    selected = primary[0]
    digest = hashlib.sha256(selected.read_bytes()).hexdigest()
    for path in reports:
        path.resolve().relative_to(folder.resolve())
        if path == selected:
            continue
        parts = path.relative_to(folder).parts
        if (len(parts) != 4 or parts[1] != "In" or not re.fullmatch(
                r"_" + re.escape(parts[2]) + r"_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}_\d{2}", parts[0])):
            raise ValueError("Unexpected additional coverage report layout")
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError("VSTest attachment differs from collector report")
    return selected, len(reports) - 1


def main() -> None:
    folder = ROOT / "artifacts/sonar-dotnet"
    report, copies = select_collector_report(folder)
    result = verify_report(report, ROOT)
    # Import one validated report rather than both collector and TRX attachment.
    publication = folder / "verified.opencover.xml"
    publication.write_bytes(report.read_bytes())
    if hashlib.sha256(publication.read_bytes()).hexdigest() != result["reportSha256"]:
        raise ValueError("Coverage changed while preparing publication")
    result.update({"collectorReport": report.relative_to(ROOT).as_posix(),
                   "identicalVSTestCopies": copies})
    result.update({
        "sourceSha": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "treeSha": subprocess.check_output(
            ["git", "rev-parse", "HEAD^{tree}"], cwd=ROOT, text=True).strip(),
        "scope": "DOTNET_COVERAGE_IMPORT_ONLY_NOT_RELEASE_ACCEPTANCE",
    })
    (folder / "receipt.json").write_text(
        json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result))


def cli() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compare-shards", type=Path, nargs="+", metavar="REPORT",
                        help="Offline comparison of one OpenCover control and at least two shard reports")
    parser.add_argument("--report-root", metavar="LINUX_CHECKOUT",
                        help="Original absolute Linux checkout root shared by the offline reports")
    args = parser.parse_args()
    if args.report_root is not None and not args.compare_shards:
        parser.error("--report-root requires --compare-shards")
    if not args.compare_shards:
        main()
        return

    tracked = set(subprocess.check_output(
        ["git", "ls-files", "-z", "--", "src"], cwd=ROOT, encoding="utf-8").split("\0"))
    control, *shards = args.compare_shards
    result = compare_coverage_shards(control, shards, ROOT, tracked, report_root=args.report_root)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    cli()
