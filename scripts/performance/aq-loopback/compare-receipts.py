#!/usr/bin/env python3
"""Offline arithmetic and receipt consistency checks for AQ qualification.md.

This does not execute a workload, attest a build, validate resource isolation,
prove external evidence, or authorize performance qualification or release.
"""

import argparse
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import re
import sys


TREATMENTS = {"2394": "submission", "2525": "submission", "2430": "summary"}
STREAMS = {"submission": (10_000, "201", 2_000), "summary": (2_000, "200", 3_000)}
WORKLOAD = {
    "presentations": 100, "submissionOffers": 10_000, "submissionRatePerSecond": 20,
    "summaryOffers": 2_000, "summaryRatePerSecond": 4, "guestSessions": 20,
    "requestDeadlineSeconds": 30, "maximumPending": 128,
}
EVENTS = ("measurement", "api_reconciliation", "postgres_reconciliation", "reconciliation_completed")
PHASES = ("setupStartedUtc", "offersStartedUtc", "offersCompletedUtc", "drainCompletedUtc")
NON_HTTP_OUTCOMES = {"timeout", "transport_error", "contract_error", "client_not_started"}
MAX_INPUT_BYTES = 1_048_576


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate JSON field")
        result[key] = value
    return result


def reject_constant(_):
    raise ValueError("Non-finite JSON number")


def decode(raw):
    return json.loads(raw, parse_float=Decimal, parse_constant=reject_constant,
                      object_pairs_hook=unique_object)


def read_bounded(path):
    with path.open("rb") as stream:
        raw = stream.read(MAX_INPUT_BYTES + 1)
    require(0 < len(raw) <= MAX_INPUT_BYTES, "Empty or oversized evidence file")
    return raw


def fields(record, names):
    require(type(record) is dict and set(record) == set(names), "Unexpected or missing evidence fields")


def digest(value, length):
    return type(value) is str and re.fullmatch(rf"[0-9a-f]{{{length}}}", value) is not None


def count(value):
    require(type(value) is int and value >= 0, "Invalid outcome or reconciliation count")
    return value


def number(value):
    require(type(value) in (int, Decimal), "Missing or invalid numeric evidence")
    result = Decimal(value)
    require(result.is_finite() and result >= 0, "Invalid numeric evidence")
    # The producer emits nonnegative, millisecond/second values rounded to
    # three decimal places. Reject unsupported precision and absurd exponents.
    require(result <= Decimal("1000000000") and result.as_tuple().exponent >= -3,
            "Numeric evidence is outside the recorded precision or bounds")
    return result


def timestamp(value):
    require(type(value) is str, "Missing phase timestamp")
    parsed = datetime.fromisoformat(value)
    require(parsed.utcoffset() is not None, "Phase timestamp has no UTC offset")
    return parsed


def load_plan(raw, expected_digest):
    require(digest(expected_digest, 64) and sha256(raw).hexdigest() == expected_digest,
            "Comparison plan digest mismatch")
    plan = decode(raw)
    fields(plan, ("schemaVersion", "treatment", "control", "candidate", "driverSha256", "fixtureArtifactSha256"))
    require(type(plan["schemaVersion"]) is int and plan["schemaVersion"] == 1, "Unsupported plan version")
    require(type(plan["treatment"]) is str and plan["treatment"] in TREATMENTS,
            "Unsupported treatment; #2435 needs separate verified flag/route evidence")
    for role in ("control", "candidate"):
        identity = plan[role]
        fields(identity, ("productSha", "productTree", "applicationArtifactSha256"))
        require(digest(identity["productSha"], 40) and digest(identity["productTree"], 40)
                and digest(identity["applicationArtifactSha256"], 64), "Invalid pinned Product identity")
    require(plan["control"]["productSha"] != plan["candidate"]["productSha"]
            and plan["control"]["productTree"] != plan["candidate"]["productTree"],
            "Control and treatment need distinct reviewed source revisions")
    require(digest(plan["driverSha256"], 64) and digest(plan["fixtureArtifactSha256"], 64),
            "Invalid pinned driver or fixture digest")
    return plan


def read_stream(record, name):
    fields(record, ("outcomes", "p95Ms", "p99Ms"))
    planned, success_code, _ = STREAMS[name]
    outcomes = record["outcomes"]
    require(type(outcomes) is dict and bool(outcomes), "Missing stream outcomes")
    for label, value in outcomes.items():
        require(label in NON_HTTP_OUTCOMES or re.fullmatch(r"[1-5][0-9]{2}", label) is not None,
                "Unsupported outcome class")
        count(value)
    require(sum(outcomes.values()) == planned, "Outcome counts do not account for all original offers")
    require(outcomes.get("client_not_started", 0) < planned, "No completed attempts for percentile comparison")
    p95, p99 = number(record["p95Ms"]), number(record["p99Ms"])
    require(p99 >= p95, "Percentiles are inconsistent")
    return {"successes": outcomes.get(success_code, 0), "outcomes": outcomes, "p95Ms": p95, "p99Ms": p99}


def read_arm(raw, plan, expected_arm):
    lines = raw.splitlines()
    require(len(lines) == len(EVENTS), "Expected one complete timed receipt with four events")
    records = [decode(line) for line in lines]
    require(all(type(row) is dict for row in records), "Invalid receipt record")
    require(tuple(row.get("event") for row in records) == EVENTS, "Missing, duplicate or reordered receipt events")
    measurement, api, postgres, completion = records
    fields(measurement, ("event", "arm", *WORKLOAD, "productSha", "productTree", "durationSeconds", "provenance",
                         "phases", "postgresReconciliationEnabled", "outcomes", "duplicateReceipts",
                         "provisionalP95LimitsMs", "withinP95Limits"))
    require(measurement["arm"] == expected_arm, "Receipt does not match the frozen arm order")
    for key, value in WORKLOAD.items():
        require(type(measurement[key]) is int and measurement[key] == value, "Original workload changed")
    identity = plan["control" if expected_arm == "control" else "candidate"]
    require(all(measurement[key] == identity[key] for key in ("productSha", "productTree")),
            "Product commit or tree does not match the plan")
    provenance = measurement["provenance"]
    fields(provenance, ("driverSha256", "declaredApplicationArtifactSha256", "declaredFixtureArtifactSha256"))
    require(provenance == {"driverSha256": plan["driverSha256"],
                           "declaredApplicationArtifactSha256": identity["applicationArtifactSha256"],
                           "declaredFixtureArtifactSha256": plan["fixtureArtifactSha256"]},
            "Declared artifact or driver digest differs from the plan")
    number(measurement["durationSeconds"])
    phases = measurement["phases"]
    fields(phases, PHASES)
    fields(completion, ("event", "completedUtc"))
    times = [timestamp(phases[key]) for key in PHASES] + [timestamp(completion["completedUtc"])]
    require(times == sorted(times) and times[1] < times[2], "Invalid setup, offer, drain or reconciliation order")
    require(measurement["postgresReconciliationEnabled"] is True, "Independent PostgreSQL readback is required")
    require(count(measurement["duplicateReceipts"]) == 0, "Duplicate acknowledged submission receipt")
    fields(measurement["outcomes"], STREAMS)
    streams = {name: read_stream(measurement["outcomes"][name], name) for name in STREAMS}
    limits = {name: limit for name, (_, _, limit) in STREAMS.items()}
    fields(measurement["provisionalP95LimitsMs"], limits)
    require(all(type(measurement["provisionalP95LimitsMs"][name]) is int
                and measurement["provisionalP95LimitsMs"][name] == limit for name, limit in limits.items()),
            "Original p95 limits changed")
    within = all(streams[name]["p95Ms"] <= limit for name, limit in limits.items())
    require(measurement["withinP95Limits"] is within, "Reported latency result does not reconcile")
    submissions = streams["submission"]["successes"]
    fields(api, ("event", "campaignCounter", "targets", "sameCounts"))
    require(api["sameCounts"] is True and count(api["campaignCounter"]) == submissions,
            "API reconciliation did not match acknowledged writes")
    require(type(api["targets"]) is list and len(api["targets"]) == WORKLOAD["presentations"],
            "Incomplete API target reconciliation")
    positions = set()
    acknowledged = 0
    for row in api["targets"]:
        fields(row, ("position", "acknowledged", "summary", "counter"))
        position = count(row["position"])
        require(position not in positions and 1 <= position <= WORKLOAD["presentations"], "Invalid target position")
        positions.add(position)
        values = [count(row[key]) for key in ("acknowledged", "summary", "counter")]
        require(values[0] == values[1] == values[2], "Target reconciliation mismatch")
        acknowledged += values[0]
    require(acknowledged == submissions, "Target acknowledgement total mismatch")
    fields(postgres, ("event", "campaignCounter", "targetCount", "sameCounts", "sameReceipts"))
    require(postgres["sameCounts"] is True and postgres["sameReceipts"] is True
            and count(postgres["campaignCounter"]) == submissions
            and count(postgres["targetCount"]) == WORKLOAD["presentations"],
            "PostgreSQL reconciliation did not match acknowledged writes")
    workload_pass = within and all(streams[name]["successes"] == planned for name, (planned, _, _) in STREAMS.items())
    return {"arm": expected_arm, "sha256": sha256(raw).hexdigest(), "productSha": identity["productSha"],
            "productTree": identity["productTree"], "streams": streams, "workloadCriteriaMet": workload_pass,
            "started": times[0], "completed": times[-1]}


def repeatability(first, second):
    result = {}
    same_pass = first["workloadCriteriaMet"] == second["workloadCriteriaMet"]
    for name, (planned, _, _) in STREAMS.items():
        a, b = first["streams"][name], second["streams"][name]
        percentage_points = Decimal(100 * abs(a["successes"] - b["successes"])) / planned
        difference = abs(a["p95Ms"] - b["p95Ms"])
        tolerance = (a["p95Ms"] + b["p95Ms"]) / 20
        result[name] = {"completionDifferencePercentagePoints": percentage_points,
                        "absoluteP95DifferenceMs": difference, "p95ToleranceMs": tolerance,
                        "withinTolerance": percentage_points <= 2 and difference <= tolerance}
    return {"sameWorkloadResult": same_pass, "streams": result,
            "repeatable": same_pass and all(row["withinTolerance"] for row in result.values())}


def comparison(control, treatment, primary, margins):
    secondary = next(name for name in STREAMS if name != primary)
    delta = control["streams"][primary]["p95Ms"] - treatment["streams"][primary]["p95Ms"]
    secondary_delta = abs(control["streams"][secondary]["p95Ms"] - treatment["streams"][secondary]["p95Ms"])
    no_loss = all(treatment["streams"][name]["successes"] >= control["streams"][name]["successes"] for name in STREAMS)
    return {"primaryReductionMs": delta, "primaryMarginMs": margins[primary],
            "secondaryAbsoluteDifferenceMs": secondary_delta, "secondaryMarginMs": margins[secondary],
            "noCompletionLoss": no_loss,
            "improved": delta > margins[primary] and secondary_delta <= margins[secondary] and no_loss}


def evaluate(plan, raw_receipts):
    treatment = plan["treatment"]
    order = ("control", "control", "control", "control", "control", treatment, treatment, "control")
    require(len(raw_receipts) in (4, 8), "Expected four A/A controls or the complete eight-arm comparison")
    complete = len(raw_receipts) == len(order)
    arms = [read_arm(raw, plan, expected) for raw, expected in zip(raw_receipts, order[:len(raw_receipts)], strict=True)]
    require(len({arm["sha256"] for arm in arms}) == len(arms), "A receipt was reused")
    require(all(a["completed"] <= b["started"] for a, b in zip(arms, arms[1:])),
            "Receipt phases overlap or do not follow the frozen arm order")
    aa = [repeatability(arms[0], arms[1]), repeatability(arms[2], arms[3])]
    repeatable = all(pair["repeatable"] for pair in aa)
    margins = ({name: max(pair["streams"][name]["absoluteP95DifferenceMs"] for pair in aa) for name in STREAMS}
               if repeatable else None)
    primary = TREATMENTS[treatment]
    pairs = ([comparison(arms[4], arms[5], primary, margins), comparison(arms[7], arms[6], primary, margins)]
             if repeatable and complete else [])
    return {
        "schemaVersion": 1, "stage": "comparison" if complete else "repeatability", "treatment": treatment, "primaryStream": primary,
        "receiptConsistency": "PASS", "repeatability": aa, "repeatabilityEstablished": repeatable,
        "repeatabilityMarginsMs": margins, "comparisons": pairs,
        "numericalImprovement": all(pair["improved"] for pair in pairs) if repeatable and complete else None,
        "allRecordedWorkloadCriteriaMet": all(arm["workloadCriteriaMet"] for arm in arms),
        "treatmentWorkloadCriteriaMet": all(arms[index]["workloadCriteriaMet"] for index in (5, 6)) if complete else None,
        "arms": [{key: value for key, value in arm.items() if key not in ("started", "completed")} for arm in arms],
        "performanceQualification": "NOT_EVALUATED", "releaseDisposition": "RELEASE_NO_GO",
        "unverifiedExternalEvidence": ["reviewed premeasurement plan and sole treatment delta", "running artifact identity",
                                       "resource isolation and pacing", "fresh fixtures and independent readback evidence",
                                       "authorized invalidation, shared-network and recovery", "adopted acceptance and operational approval"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", required=True, type=Path)
    parser.add_argument("--plan-sha256", required=True)
    parser.add_argument("receipts", nargs="+", type=Path, help="Four A/A controls, optionally followed by control treatment treatment control")
    args = parser.parse_args()
    try:
        require(len(args.receipts) in (4, 8), "Expected four or eight receipt paths")
        plan = load_plan(read_bounded(args.plan), args.plan_sha256)
        result = evaluate(plan, [read_bounded(path) for path in args.receipts])
        result["planSha256"] = args.plan_sha256
        print(json.dumps(result, default=str, indent=2, sort_keys=True, allow_nan=False))
    except (ValueError, TypeError, KeyError, OSError, ArithmeticError) as error:
        # Never echo receipt fields, paths or raw parser exceptions.
        print(f"AQ comparison evidence rejected ({type(error).__name__}).", file=sys.stderr)
        return 2
    return 0  # Arithmetic completed; not a workload, qualification or release pass.


if __name__ == "__main__":
    sys.exit(main())
