#!/usr/bin/env python3
"""Offline same-binary evidence checks for the Test-only #2435 treatment.

The original loopback driver uses its control label in every arm. The
reviewed plan and independent per-arm evidence record distinguish the
disabled/enabled queue. This tool checks consistency, not the authenticity
of external observations, actual deployment or performance qualification.
"""

import argparse
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import sys


_SPEC = importlib.util.spec_from_file_location(
    "aq_original_comparison", Path(__file__).with_name("compare-receipts.py"))
aq = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(aq)

ORDER = (False, False, False, False, False, True, True, False)
IDENTITY_FIELDS = ("productSha", "productTree", "applicationArtifactSha256")


def load_plan(raw, expected_digest):
    aq.require(aq.digest(expected_digest, 64) and sha256(raw).hexdigest() == expected_digest,
               "Queue comparison plan digest mismatch")
    plan = aq.decode(raw)
    aq.fields(plan, ("schemaVersion", "treatment", "binary", "driverSha256",
                     "fixtureArtifactSha256", "normalizedConfigSha256"))
    aq.require(type(plan["schemaVersion"]) is int and plan["schemaVersion"] == 1
               and plan["treatment"] == "2435", "Unsupported queue comparison plan")
    identity = plan["binary"]
    aq.fields(identity, IDENTITY_FIELDS)
    aq.require(all(aq.digest(identity[key], length) for key, length in
                   zip(IDENTITY_FIELDS, (40, 40, 64), strict=True)),
               "Invalid pinned same-binary identity")
    aq.require(all(aq.digest(plan[key], 64) for key in
                   ("driverSha256", "fixtureArtifactSha256", "normalizedConfigSha256")),
               "Invalid driver, fixture or normalized configuration digest")
    return plan


def read_arm(raw, raw_observation, plan, enabled):
    # Reuse the original strict receipt parser, including all workload,
    # threshold, reconciliation and phase constraints. Its driver label is
    # deliberately control for both flag states; that label is not evidence
    # that the queue was disabled.
    original_plan = {
        "control": plan["binary"],
        "driverSha256": plan["driverSha256"],
        "fixtureArtifactSha256": plan["fixtureArtifactSha256"],
    }
    arm = aq.read_arm(raw, original_plan, "control")
    observation = aq.decode(raw_observation)
    aq.fields(observation, ("schemaVersion", "measurementSha256", "binary",
                            "normalizedConfigSha256", "environmentName",
                            "browserSmokeSeedEnabled", "queueFlagEnabled", "queueRegistered",
                            "directAdmissionEntries", "queueAcquisitions",
                            "runtimeEvidenceSha256", "routeEvidenceSha256"))
    aq.require(type(observation["schemaVersion"]) is int and observation["schemaVersion"] == 1,
               "Unsupported queue observation version")
    aq.require(observation["measurementSha256"] == arm["sha256"],
               "Queue observation is not bound to this measurement")
    aq.require(observation["binary"] == plan["binary"]
               and observation["normalizedConfigSha256"] == plan["normalizedConfigSha256"],
               "Observed binary or normalized configuration differs from plan")
    aq.require(observation["environmentName"] == "Test"
               and observation["browserSmokeSeedEnabled"] is True,
               "Queue comparison requires the explicit Test fixture")
    aq.require(observation["queueFlagEnabled"] is enabled
               and observation["queueRegistered"] is enabled,
               "Effective flag or queue registration does not match the frozen arm")
    aq.require(all(aq.digest(observation[key], 64) for key in
                   ("runtimeEvidenceSha256", "routeEvidenceSha256")),
               "Missing independent runtime or route evidence reference")
    direct = aq.count(observation["directAdmissionEntries"])
    queued = aq.count(observation["queueAcquisitions"])
    stream = arm["streams"]["submission"]
    started = aq.WORKLOAD["submissionOffers"] - stream["outcomes"].get("client_not_started", 0)
    # These are independently observed timed-window invocation counts, not
    # counts inferred from successful responses. There is no driver retry.
    active, inactive = (queued, direct) if enabled else (direct, queued)
    aq.require(inactive == 0 and 0 < active <= started and active >= stream["successes"],
               "Observed admission route or invocation counts do not reconcile")
    arm.update(arm="queue_enabled" if enabled else "queue_disabled",
               queueObservationSha256=sha256(raw_observation).hexdigest(),
               runtimeEvidenceSha256=observation["runtimeEvidenceSha256"],
               routeEvidenceSha256=observation["routeEvidenceSha256"],
               directAdmissionEntries=direct, queueAcquisitions=queued)
    return arm


def evaluate(plan, raw_receipts, raw_observations):
    aq.require(len(raw_receipts) in (4, 8) and len(raw_observations) == len(raw_receipts),
               "Expected four A/A controls or eight arms with one observation per receipt")
    arms = [read_arm(raw, observed, plan, enabled)
            for raw, observed, enabled in zip(raw_receipts, raw_observations,
                                              ORDER[:len(raw_receipts)], strict=True)]
    for key in ("sha256", "queueObservationSha256", "runtimeEvidenceSha256", "routeEvidenceSha256"):
        aq.require(len({arm[key] for arm in arms}) == len(arms), "Per-arm evidence was reused")
    aq.require(all(a["completed"] <= b["started"] for a, b in zip(arms, arms[1:])),
               "Receipt phases overlap or do not follow the frozen arm order")
    aa = [aq.repeatability(arms[0], arms[1]), aq.repeatability(arms[2], arms[3])]
    repeatable = all(pair["repeatable"] for pair in aa)
    margins = ({name: max(pair["streams"][name]["absoluteP95DifferenceMs"] for pair in aa)
                for name in aq.STREAMS} if repeatable else None)
    complete = len(arms) == 8
    pairs = ([aq.comparison(arms[4], arms[5], "submission", margins),
              aq.comparison(arms[7], arms[6], "submission", margins)]
             if repeatable and complete else [])
    return {
        "schemaVersion": 1, "treatment": "2435",
        "stage": "comparison" if complete else "repeatability",
        "primaryStream": "submission", "receiptConsistency": "PASS",
        "repeatability": aa, "repeatabilityEstablished": repeatable,
        "repeatabilityMarginsMs": margins, "comparisons": pairs,
        "numericalImprovement": all(pair["improved"] for pair in pairs) if pairs else None,
        "allRecordedWorkloadCriteriaMet": all(arm["workloadCriteriaMet"] for arm in arms),
        "treatmentWorkloadCriteriaMet": all(arms[i]["workloadCriteriaMet"] for i in (5, 6)) if complete else None,
        "arms": [{key: value for key, value in arm.items() if key not in ("started", "completed")}
                 for arm in arms],
        "performanceQualification": "NOT_EVALUATED", "releaseDisposition": "RELEASE_NO_GO",
        "unverifiedExternalEvidence": [
            "reviewed plan and same-binary sole flag treatment",
            "authentic runtime identity, effective configuration and route observation",
            "resource isolation, pacing, fresh fixtures and independent readback",
            "authorized invalidation, shared-network, recovery and operational approval",
        ],
    }


def evaluate_retained(plan, raw_receipts, raw_observations, raw_runtime_records, raw_route_sidecars):
    """Reconstruct every observation from the separately retained raw bytes.

    This verifies the closed evidence chain, not external provenance. The
    pure evaluate() function remains available for synthetic arithmetic tests.
    """
    size = len(raw_receipts)
    aq.require(size in (4, 8) and all(len(records) == size for records in
               (raw_observations, raw_runtime_records, raw_route_sidecars)),
               "Expected four or eight complete retained evidence sets")
    # Import lazily: the collector itself reuses this module's receipt parser.
    spec = importlib.util.spec_from_file_location(
        "aq_retained_route_collector", Path(__file__).with_name("collect-queue-observation.py"))
    collector = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(collector)
    for measurement, observation, runtime, route, enabled in zip(
            raw_receipts, raw_observations, raw_runtime_records, raw_route_sidecars,
            ORDER[:size], strict=True):
        reconstructed = collector.collect(plan, measurement, runtime, route, enabled)
        # Also enforce the observation's strict field types, including integer
        # counts and exact booleans; Python equality alone equates bool and int.
        read_arm(measurement, observation, plan, enabled)
        aq.require(aq.decode(observation) == reconstructed,
                   "Retained runtime or route evidence differs from the observation")
    result = evaluate(plan, raw_receipts, raw_observations)
    result["retainedEvidenceConsistency"] = "PASS"
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", required=True, type=Path)
    parser.add_argument("--plan-sha256", required=True)
    parser.add_argument("--observations", required=True, nargs="+", type=Path,
                        help="One independently captured evidence record per arm")
    parser.add_argument("--receipts", required=True, nargs="+", type=Path,
                        help="Four A/A receipts or eight original-rate receipts")
    parser.add_argument("--runtime-records", required=True, nargs="+", type=Path,
                        help="Retained independent runtime JSON for each arm")
    parser.add_argument("--route-sidecars", required=True, nargs="+", type=Path,
                        help="Retained completed host route sidecar for each arm")
    args = parser.parse_args()
    try:
        size = len(args.receipts)
        aq.require(size in (4, 8) and all(len(paths) == size for paths in
                   (args.observations, args.runtime_records, args.route_sidecars)),
                   "Expected four or eight complete retained evidence sets")
        plan = load_plan(aq.read_bounded(args.plan), args.plan_sha256)
        result = evaluate_retained(plan, [aq.read_bounded(path) for path in args.receipts],
                                   [aq.read_bounded(path) for path in args.observations],
                                   [aq.read_bounded(path) for path in args.runtime_records],
                                   [aq.read_bounded(path) for path in args.route_sidecars])
        result["planSha256"] = args.plan_sha256
        print(json.dumps(result, default=str, indent=2, sort_keys=True, allow_nan=False))
    except (ValueError, TypeError, KeyError, OSError, ArithmeticError) as error:
        print(f"AQ queue comparison evidence rejected ({type(error).__name__}).", file=sys.stderr)
        return 2
    return 0  # Consistency and arithmetic only.


if __name__ == "__main__":
    sys.exit(main())
