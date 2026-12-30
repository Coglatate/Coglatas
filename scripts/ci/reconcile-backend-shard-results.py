"""Compare local VSTest TRX results without creating or admitting a CI verdict."""

import argparse
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import re

from ci_safe_xml import parse_xml_file


NS = "{http://microsoft.com/schemas/VisualStudio/TeamTest/2010}"
LANES = ("control", "provider", "architecture", "remaining")


def read_results(path):
    root = parse_xml_file(path)
    sections = root.findall(f"{NS}Results")
    if root.tag != f"{NS}TestRun" or len(sections) != 1 or not len(sections[0]):
        raise ValueError("Expected one populated VSTest Results section.")
    results = Counter()
    for result in sections[0]:
        name = result.get("testName")
        outcome = result.get("outcome")
        if result.tag != f"{NS}UnitTestResult" or not name or not outcome:
            raise ValueError("Expected named VSTest results with outcomes.")
        results[name, outcome] += 1
    return results


def reconcile_results(expected, worker_results):
    if len(worker_results) < 2:
        raise ValueError("At least two shard reports are required.")
    observed = Counter()
    seen_names = set()
    counts = []
    for results in worker_results:
        names = {name for name, _ in results}
        if seen_names & names:
            raise ValueError("A test display name appears in more than one shard.")
        seen_names.update(names)
        observed.update(results)
        counts.append(results.total())
    if expected != observed:
        raise ValueError("Shard results differ from the control in names, multiplicities or outcomes.")
    outcomes = Counter()
    for (_, outcome), count in observed.items():
        outcomes[outcome] += count
    return {"total": observed.total(), "shardCounts": counts, "outcomes": dict(outcomes)}


def reconcile(control, shards):
    return reconcile_results(read_results(control), [read_results(path) for path in shards])


def native_identity(lane):
    expected = {
        "sourceSha": os.environ["GITHUB_SHA"],
        "runId": os.environ["GITHUB_RUN_ID"],
        "runAttempt": os.environ["GITHUB_RUN_ATTEMPT"],
        "lane": lane,
    }
    if not re.fullmatch(r"[0-9a-f]{40}", expected["sourceSha"]) or any(
        not re.fullmatch(r"[1-9][0-9]*", expected[key]) for key in ("runId", "runAttempt")
    ):
        raise ValueError("Expected native checkout and run identity.")
    return expected


def receipt(path, lane):
    results = read_results(path)
    if any(outcome != "Passed" for _, outcome in results):
        raise ValueError("Only successful observed results can produce a shard receipt.")
    rows = sorted((sha256(name.encode("utf-8")).hexdigest(), outcome, count)
                  for (name, outcome), count in results.items())
    return {**native_identity(lane), "results": rows}


def read_receipt(path, lane):
    with path.open("rb") as source:
        raw = source.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError("Shard receipt exceeds its fixed bound.")
    data = json.loads(raw)
    if raw != (json.dumps(data, sort_keys=True) + "\n").encode("utf-8"):
        raise ValueError("Expected a canonical shard receipt.")
    expected = native_identity(lane)
    if not isinstance(data, dict) or set(data) != {*expected, "results"} or any(
        data[key] != value for key, value in expected.items()
    ):
        raise ValueError("Shard receipt has the wrong checkout, run, attempt or lane.")
    rows = data["results"]
    if not isinstance(rows, list) or not 0 < len(rows) <= 20_000:
        raise ValueError("Shard receipt is empty or exceeds its row limit.")
    results = Counter()
    for row in rows:
        if (not isinstance(row, list) or len(row) != 3 or not isinstance(row[0], str)
                or not re.fullmatch(r"[0-9a-f]{64}", row[0]) or row[1] != "Passed"
                or type(row[2]) is not int or not 0 < row[2] <= 20_000
                or (row[0], row[1]) in results):
            raise ValueError("Malformed or duplicate shard result.")
        results[row[0], row[1]] = row[2]
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--emit-receipt", choices=LANES, metavar="LANE")
    mode.add_argument("--compare-receipts", action="store_true")
    parser.add_argument("control", type=Path)
    parser.add_argument("shards", nargs="*", type=Path)
    args = parser.parse_args()
    if args.emit_receipt:
        if args.shards:
            parser.error("Pass exactly one TRX file when emitting a receipt.")
        result = receipt(args.control, args.emit_receipt)
    elif args.compare_receipts:
        paths = [args.control, *args.shards]
        if len(paths) != len(LANES):
            parser.error("Supply the control, provider, architecture, and remainder receipts in that order.")
        expected, *workers = [read_receipt(path, lane) for path, lane in zip(paths, LANES, strict=True)]
        result = reconcile_results(expected, workers)
    else:
        result = reconcile(args.control, args.shards)
    print(json.dumps(result, sort_keys=True))
