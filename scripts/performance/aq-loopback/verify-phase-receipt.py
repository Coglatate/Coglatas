#!/usr/bin/env python3
"""Check a closed diagnostic host receipt without connecting to Product or PostgreSQL."""

import argparse
from collections import Counter
from copy import deepcopy
from datetime import datetime
import json
import math
from pathlib import Path

BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 20, 30]
OUTCOMES = ("success", "error")
TRANSACTION_ENDS = ("committed", "rolled_back", "disposed")
PHASES = ("authority_lock", "parent_group_lock", "campaign_lock", "target_lock", "receipt_lock",
          "schema_read", "receipt_read", "persist", "other")
REQUIRED_FOR_TWO_WRITES = (
    "ef.aq.command.authority_lock.success",
    "ef.aq.command.campaign_lock.success",
    "ef.aq.command.target_lock.success",
    "ef.aq.command.receipt_lock.success",
    "ef.aq.command.schema_read.success",
    "ef.aq.command.receipt_read.success",
    "ef.aq.command.persist.success",
    "ef.aq.transaction.end.committed",
    "ef.aq.transaction.occupied.committed",
    "ef.aq.lock.campaign.held_until_end.committed",
    "ef.aq.lock.target.held_until_end.committed",
)
TIMINGS = {
    *(f"coglatas.aq.admission.duration.{value}" for value in ("success", "rejected", "error", "canceled", "other")),
    *(f"http.server.request.duration.{value}" for value in ("submission", "summary", "other")),
    "db.client.operation.duration",
    *(f"ef.connection.open.{value}" for value in OUTCOMES),
    *(f"ef.aq.command.{phase}.{value}" for phase in PHASES for value in OUTCOMES),
    *(f"ef.aq.transaction.{phase}.{value}" for phase in ("end", "occupied") for value in TRANSACTION_ENDS),
    *(f"ef.aq.lock.{kind}.held_until_end.{value}" for kind in ("campaign", "target") for value in TRANSACTION_ENDS),
}
ROUTE_COUNTERS = {
    "coglatas.aq.synthetic_submission.direct",
    "coglatas.aq.synthetic_submission.queue_acquisition",
}
GAUGES = {
    *(f"db.client.connection.count.{value}" for value in ("idle", "used", "other")),
    "db.client.connection.max",
    "db.client.connection.npgsql.pending_requests",
    "db.client.connection.npgsql.timeouts",
}


def numeric(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate diagnostic JSON field")
        result[key] = value
    return result


def reject_constant(_):
    raise ValueError("Non-finite diagnostic JSON number")


def decode_window(raw):
    return json.loads(raw, object_pairs_hook=unique_object, parse_constant=reject_constant)


def validate(window):
    if type(window) is not dict or set(window) != {"at", "elapsedMs", "durationBucketUpperSeconds", "metrics"}:
        raise ValueError("Unexpected diagnostic window fields")
    if type(window["at"]) is not str or datetime.fromisoformat(window["at"]).utcoffset() is None:
        raise ValueError("Missing diagnostic timestamp offset")
    bounds = window["durationBucketUpperSeconds"]
    if (not numeric(window["elapsedMs"]) or type(bounds) is not list
            or any(not numeric(value) for value in bounds) or bounds != BUCKETS):
        raise ValueError("Invalid diagnostic duration bounds")
    if type(window["metrics"]) is not dict:
        raise ValueError("Invalid diagnostic metrics object")
    counts = {}
    for name, row in window["metrics"].items():
        if name not in TIMINGS and name not in GAUGES and name not in ROUTE_COUNTERS:
            raise ValueError("Unexpected diagnostic metric name")
        if type(row) is not dict or set(row) != {"Count", "Sum", "Max", "DurationBuckets"}:
            raise ValueError("Unexpected diagnostic metric fields")
        if type(row["Count"]) is not int or row["Count"] < 1 or not numeric(row["Sum"]) or not numeric(row["Max"]):
            raise ValueError("Invalid aggregate metric")
        histogram = row["DurationBuckets"]
        if (type(histogram) is not list or len(histogram) != len(BUCKETS) + 1
                or any(type(value) is not int or value < 0 for value in histogram)
                or sum(histogram) != (row["Count"] if name in TIMINGS else 0)):
            raise ValueError("Invalid diagnostic metric histogram")
        if name in ROUTE_COUNTERS and (row["Sum"] != row["Count"] or row["Max"] != 1):
            raise ValueError("Invalid route invocation counter")
        counts[name] = row["Count"]
    return counts


def offline_contract():
    metric = "ef.aq.command.campaign_lock.success"
    fixture = {"at": "2026-01-01T00:00:00+00:00", "elapsedMs": 2000, "durationBucketUpperSeconds": BUCKETS,
               "metrics": {metric: {"Count": 2, "Sum": .002, "Max": .001, "DurationBuckets": [2] + [0] * len(BUCKETS)}}}
    assert validate(fixture) == {metric: 2}
    for name in ROUTE_COUNTERS:
        route = deepcopy(fixture)
        route["metrics"] = {name: {"Count": 2, "Sum": 2, "Max": 1, "DurationBuckets": [0] * (len(BUCKETS) + 1)}}
        assert validate(route) == {name: 2}
        for key, value in (("Sum", 1), ("Max", 2), ("Count", True), ("DurationBuckets", [1] + [0] * len(BUCKETS))):
            invalid = deepcopy(route)
            invalid["metrics"][name][key] = value
            reject(invalid)
    for name in ("SELECT * FROM synthetic_private", "synthetic-tenant", "postgres://synthetic-secret", "ef.raw.command"):
        invalid = deepcopy(fixture)
        invalid["metrics"][name] = invalid["metrics"].pop(metric)
        reject(invalid)
    for field in ("sql", "connectionString", "transactionId", "entryRef"):
        invalid = deepcopy(fixture)
        invalid["metrics"][metric][field] = "synthetic-forbidden"
        reject(invalid)


def reject(window):
    try:
        validate(window)
    except ValueError:
        return
    raise AssertionError("An open diagnostic field was accepted")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--two-write-smoke-receipt", type=Path)
    args = parser.parse_args()
    offline_contract()
    if args.two_write_smoke_receipt is None:
        print("Offline closed provider-phase aggregation contract passed.")
        return 0
    counts = Counter()
    with args.two_write_smoke_receipt.open(encoding="utf-8") as receipt:
        for window in receipt:
            counts.update(validate(decode_window(window)))
    if not counts["ef.connection.open.success"] or any(counts[phase] != 2 for phase in REQUIRED_FOR_TWO_WRITES):
        raise ValueError("The disposable two-write smoke did not emit the expected phase observations")
    print(json.dumps({"qualifiedDiagnosticSmoke": True, "phaseCounts": {key: counts[key] for key in REQUIRED_FOR_TWO_WRITES}}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
