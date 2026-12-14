# Same-binary #2435 comparison evidence

Use the original-rate workload and admission criteria in qualification.md.
Do not run timed arms until the existing milestone and environment admission
requirements are satisfied. The candidate binary, fixture build and driver
must remain identical in every arm; only the effective synthetic queue flag
is changed. A/A consists of four disabled controls. The full sequence adds
disabled, enabled, enabled, disabled. This is a separate evidence protocol
from the three different-revision treatments.

## Frozen plan

Before measurement, retain an independently reviewed JSON plan:

- schemaVersion: integer 1; treatment: string "2435".
- binary: productSha and productTree (40 lowercase hex digits), plus
  applicationArtifactSha256 (64 lowercase hex digits).
- driverSha256, fixtureArtifactSha256 and normalizedConfigSha256:
  64 lowercase hex digits. The normalized configuration must include all
  workload-relevant effective settings, with only the queue flag and
  independently reviewed per-fixture ephemeral values normalized out.
  Never include credentials or raw secret values in an exported record.

Freeze the plan digest before the first measured arm.

## Per-arm evidence

Use the unmodified original-rate driver with the control label in every arm.
The label by itself does not establish a disabled queue. For each measurement,
retain a separate, independently collected JSON observation containing exactly:

| Field | Meaning |
| --- | --- |
| schemaVersion | Integer 1 |
| measurementSha256 | SHA-256 of the exact original NDJSON receipt bytes |
| binary | Observed running binary identity, same fields as the plan |
| normalizedConfigSha256 | Observed normalized effective configuration digest |
| environmentName | Test |
| browserSmokeSeedEnabled | Boolean true |
| queueFlagEnabled | Observed effective flag, boolean |
| queueRegistered | Observed resolved queue binding, boolean |
| directAdmissionEntries | Nonnegative integer, actual timed-window direct admission entries when no queue is present |
| queueAcquisitions | Nonnegative integer, actual timed-window queue acquisition invocations |
| runtimeEvidenceSha256 | Digest of separately retained per-arm runtime/configuration observation |
| routeEvidenceSha256 | Digest of separately retained per-arm route observation |

An independently qualified collector must record actual invocations during the
submission offer/drain window only, excluding fixture preparation and probes.
A direct entry is an admission path entered with no queue; a queue invocation
is a call to the candidate queue, even if rejected or cancelled. Do not
derive these counts from HTTP success counts or invent an observation.
The collector and its overhead must be identical in all arms. Retain the
underlying evidence and verify its provenance and window independently.
The candidate includes a guarded complete-process route capture and an offline
collector; see [registration and route capture](queue-registration-preflight.md).
These are implementation and regression controls, not qualified real evidence.

After an authorized arm and a clean stop of its dedicated Test host, retain
the original NDJSON measurement, independent runtime JSON, and completed
route sidecar. Use the frozen plan and its reviewed digest to build the
observation, with the planned flag state for that arm:

```sh
python collect-queue-observation.py --plan "$plan" --plan-sha256 "$reviewed_plan_sha256" \
  --measurement "$receipt" --runtime "$runtime_record" --route "$route_sidecar" \
  --queue-state "$planned_queue_state" > "$observation"
```

The collector rejects unclosed or inconsistent evidence, missing startup
registration, incorrect route selection, and activity on or outside the
timed boundary. It does not replace independent runtime identity, clock,
resource, isolation or reconciliation evidence. Retain the raw inputs and
use the observation only after the collector exits successfully.

The checker requires the expected effective flag and registration in each
arm, one exclusive active route with positive observed count, at least the
successful submissions and no more than started offers (the driver does
not retry). Missing evidence, contradictory counts, reused observation
digests, mismatched binary/configuration and invalid original workload or
reconciliation receipts are rejected. The comparison CLI also requires all
original runtime and route files, reconstructs every observation from their
exact bytes, and checks equality with the retained observation, including
both evidence digests. A missing, changed, swapped or malformed underlying
record cannot produce a comparison report. This checks consistency of
supplied evidence, not the truth of declarations or external provenance.

## Offline evaluation

```sh
python verify-comparison.py
python compare-queue-receipts.py --plan "$plan" --plan-sha256 "$reviewed_plan_sha256" \
  --observations "$obs1" "$obs2" "$obs3" "$obs4" \
  --runtime-records "$runtime1" "$runtime2" "$runtime3" "$runtime4" \
  --route-sidecars "$route1" "$route2" "$route3" "$route4" \
  --receipts "$aa1" "$aa2" "$aa3" "$aa4"
```

For an authorized full comparison, supply all eight paths in each of the
four evidence groups in frozen order. A successful report includes
retainedEvidenceConsistency: PASS; this does not attest external provenance. The existing repeatability, strict improvement,
secondary stream and completion-loss calculations are unchanged. Original
2,000/3,000 ms p95 limits and all 10,000/2,000 successful outcomes are
evaluated independently. Exit zero means consistency and arithmetic only.
Neither this evaluator nor synthetic tests establish performance acceptance,
deployment authority, production queue activation or release readiness.
