#!/usr/bin/env python3
"""Summarize captured GitHub REST issue and label lists without making writes.

This is an inventory summary, not a review or migration readiness assessment.
The caller must separately retain and verify the pagination capture evidence.
"""

import argparse
import collections
import json
import sys
from pathlib import Path


def summarize(items, labels):
    if not isinstance(items, list) or not isinstance(labels, list):
        raise ValueError("both inputs must be JSON arrays")
    names = [label.get("name") for label in labels if isinstance(label, dict)]
    if len(names) != len(labels) or any(not isinstance(n, str) or not n for n in names):
        raise ValueError("each label must have a nonempty name")
    if len(set(names)) != len(names):
        raise ValueError("duplicate repository label names")
    numbers = set()
    counts = collections.Counter()
    usage = collections.Counter()
    unknown = collections.Counter()
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("number"), int) or isinstance(item.get("number"), bool):
            raise ValueError("each item must have a numeric issue number")
        number = item["number"]
        if number in numbers:
            raise ValueError(f"duplicate issue number: {number}")
        numbers.add(number)
        state = item.get("state")
        if state not in ("open", "closed") or not isinstance(item.get("labels"), list):
            raise ValueError(f"invalid state or labels for item {number}")
        kind = "pull_request" if "pull_request" in item else "issue"
        counts[f"{kind}_{state}"] += 1
        if not item["labels"]:
            counts[f"{kind}_unlabeled"] += 1
        item_names = []
        for label in item["labels"]:
            if not isinstance(label, dict) or not isinstance(label.get("name"), str):
                raise ValueError(f"invalid label on item {number}")
            item_names.append(label["name"])
        if len(item_names) != len(set(item_names)):
            raise ValueError(f"duplicate label on item {number}")
        for name in item_names:
            usage[name] += 1
            if name not in names:
                unknown[name] += 1
    return {
        "scope": "REST issue and label lists only; pagination completeness is not independently verified",
        "item_count": len(items),
        "item_counts": dict(sorted(counts.items())),
        "repository_label_count": len(names),
        "label_usage": {name: usage[name] for name in sorted(names)},
        "labels_missing_from_registry": dict(sorted(unknown.items())),
        "not_assessed": ["review history", "review requests", "review conversations", "issue types", "projects", "classification correctness", "external label dependencies"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("issues", type=Path)
    parser.add_argument("labels", type=Path)
    args = parser.parse_args()
    try:
        result = summarize(json.loads(args.issues.read_text()), json.loads(args.labels.read_text()))
    except (OSError, ValueError) as error:
        print(f"inventory error: {error}", file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, indent=2, sort_keys=True)
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
