#!/usr/bin/env python3
"""Build one #2435 observation from independent runtime and host route evidence.

No network access. The capture must span a dedicated process lifetime, with
every observed route invocation strictly inside the original driver's timed
offer/drain interval. Never estimate, subtract, or clip boundary buckets.
"""

import argparse
from datetime import timedelta
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import sys

_SPEC = importlib.util.spec_from_file_location(
    "aq_queue_comparison", Path(__file__).with_name("compare-queue-receipts.py"))
queue = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(queue)
aq = queue.aq


def utc(value):
    result = aq.timestamp(value)
    aq.require(result.utcoffset() == timedelta(0), "Route capture requires UTC timestamps")
    return result


def count_inside(bucket, offered, drained):
    aq.fields(bucket, ("count", "firstUtc", "lastUtc"))
    count = aq.count(bucket["count"])
    if count == 0:
        aq.require(bucket["firstUtc"] is None and bucket["lastUtc"] is None,
                   "Empty route bucket contains timestamps")
        return 0
    first, last = utc(bucket["firstUtc"]), utc(bucket["lastUtc"])
    # Strict bounds avoid crediting an ambiguous exact boundary, including
    # sub-microsecond producer precision rounded by the Python parser.
    aq.require(offered < first <= last < drained,
               "Observed route activity is outside or on the measurement boundary")
    aq.require(count != 1 or first == last, "One invocation has inconsistent timestamps")
    return count


def collect(plan, measurement_raw, runtime_raw, route_raw, enabled):
    original = {"control": plan["binary"], "driverSha256": plan["driverSha256"],
                "fixtureArtifactSha256": plan["fixtureArtifactSha256"]}
    arm = aq.read_arm(measurement_raw, original, "control")
    measurement = aq.decode(measurement_raw.splitlines()[0])
    offered = utc(measurement["phases"]["offersStartedUtc"])
    drained = utc(measurement["phases"]["drainCompletedUtc"])
    aq.require(offered < drained, "Empty measurement interval")

    runtime = aq.decode(runtime_raw)
    aq.fields(runtime, ("schemaVersion", "measurementSha256", "binary",
                        "normalizedConfigSha256", "environmentName",
                        "browserSmokeSeedEnabled", "queueFlagEnabled", "queueRegistered",
                        "routeObservationEnabled"))
    aq.require(type(runtime["schemaVersion"]) is int and runtime["schemaVersion"] == 1
               and runtime["measurementSha256"] == arm["sha256"]
               and runtime["routeObservationEnabled"] is True,
               "Runtime evidence is not bound to an observed measurement")

    route = aq.decode(route_raw)
    aq.fields(route, ("schemaVersion", "captureStartedUtc", "captureCompletedUtc",
                      "clockOrderValid", "invalidMeasurements", "runtimeRegistration", "direct", "queueAcquisition"))
    aq.require(type(route["schemaVersion"]) is int and route["schemaVersion"] == 2
               and route["clockOrderValid"] is True and aq.count(route["invalidMeasurements"]) == 0,
               "Incomplete or invalid route capture")
    start, end = utc(route["captureStartedUtc"]), utc(route["captureCompletedUtc"])
    aq.require(start < arm["started"] <= offered < drained <= arm["completed"] < end,
               "Route capture must bracket setup through reconciliation")
    registration = route["runtimeRegistration"]
    aq.fields(registration, ("observedAtUtc", "queueRegistered"))
    aq.require(start < utc(registration["observedAtUtc"]) < arm["started"],
               "Resolved registration must be observed before driver setup")
    aq.require(registration["queueRegistered"] is enabled
               and registration["queueRegistered"] is runtime["queueRegistered"]
               and registration["queueRegistered"] is runtime["queueFlagEnabled"],
               "Resolved queue registration differs from runtime evidence or the planned arm")
    direct = count_inside(route["direct"], offered, drained)
    acquisitions = count_inside(route["queueAcquisition"], offered, drained)

    result = {
        "schemaVersion": 1, "measurementSha256": arm["sha256"],
        "binary": runtime["binary"], "normalizedConfigSha256": runtime["normalizedConfigSha256"],
        "environmentName": runtime["environmentName"],
        "browserSmokeSeedEnabled": runtime["browserSmokeSeedEnabled"],
        "queueFlagEnabled": runtime["queueFlagEnabled"], "queueRegistered": runtime["queueRegistered"],
        "directAdmissionEntries": direct, "queueAcquisitions": acquisitions,
        "runtimeEvidenceSha256": sha256(runtime_raw).hexdigest(),
        "routeEvidenceSha256": sha256(route_raw).hexdigest(),
    }
    # Validate using the integrated evaluator's exact flag, binary, route,
    # count and original workload requirements before returning any evidence.
    queue.read_arm(measurement_raw, json.dumps(result).encode(), plan, enabled)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", required=True, type=Path)
    parser.add_argument("--plan-sha256", required=True)
    parser.add_argument("--measurement", required=True, type=Path)
    parser.add_argument("--runtime", required=True, type=Path)
    parser.add_argument("--route", required=True, type=Path)
    parser.add_argument("--queue-state", choices=("disabled", "enabled"), required=True)
    args = parser.parse_args()
    try:
        plan = queue.load_plan(aq.read_bounded(args.plan), args.plan_sha256)
        result = collect(plan, aq.read_bounded(args.measurement), aq.read_bounded(args.runtime),
                         aq.read_bounded(args.route), args.queue_state == "enabled")
        print(json.dumps(result, indent=2, sort_keys=True, allow_nan=False))
    except (ValueError, TypeError, KeyError, OSError, ArithmeticError) as error:
        print(f"AQ route observation rejected ({type(error).__name__}).", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
