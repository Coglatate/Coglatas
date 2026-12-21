"""Compare local VSTest TRX results without creating or admitting a CI verdict."""

import argparse
from collections import Counter
import json
from pathlib import Path

from ci_safe_xml import parse_xml_file


NS = "{http://microsoft.com/schemas/VisualStudio/TeamTest/2010}"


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


def reconcile(control, shards):
    if len(shards) < 2:
        raise ValueError("At least two shard reports are required.")
    expected = read_results(control)
    observed = Counter()
    seen_names = set()
    counts = []
    for path in shards:
        results = read_results(path)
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("control", type=Path)
    parser.add_argument("shards", nargs="+", type=Path)
    args = parser.parse_args()
    print(json.dumps(reconcile(args.control, args.shards), sort_keys=True))
