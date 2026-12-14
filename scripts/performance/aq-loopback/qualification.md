# AQ original-rate comparison protocol

This protocol governs evidence for the four independent AQ treatments. Keep the
workload and provisional latency gates from `aq-loopback.py`. Record the
candidate and resource choices before measured execution.

## Preparation and environment

During feature implementation, run the network-free `verify-contracts.py` and
`verify-phase-receipt.py` checks. Use the separate untimed, disposable fixture
smoke for API and PostgreSQL reconciliation. Start timed A/A and treatment runs
only after the approved feature implementation milestone is complete.

CircleCI is the selected future timed environment, subject to an eligible
no-cost public-project offering. Verify current plan and license eligibility
before provisioning. Record the exact executor image and resource classes for
the generator, Product, and PostgreSQL. Verify actual CPU, memory, storage and
I/O allocations and isolation in every arm. If the executor cannot support the
original workload under matched, verifiable conditions, keep performance
qualification pending. Use public Product source and synthetic fixtures only.

## Run admission

- Use an exclusive synthetic environment or equivalent isolation with reserved
  CPU and memory for the generator, Product, and PostgreSQL and fixed storage
  and I/O allocation. Record CPU model and allocation, CPU quota and throttling,
  memory limits and pressure, storage, network topology, and concurrent activity.
  Verify the allocations at the start and end of each arm. Keep the resources
  free of builds, suites, and unrelated containers during measurement.
- Record the reviewed Product SHA and tree, running application and fixture
  hashes, runner hash, .NET and PostgreSQL versions, pool settings, feature flags,
  warmup and instrumentation. Pin the same environment, fixture and harness
  across arms. Restore a fresh disposable database for each arm, warm the
  schemas, verify that all summaries are empty, and use synthetic actors and
  data. Use the reusable post-window PostgreSQL observer on every arm.
- Run 100 presentations, 10,000 submission offers at 20/s and 2,000 summary
  offers at 4/s, with 20 guest sessions, 128 outstanding requests at most and a
  30-second deadline. Retain all outcomes and missed offers. Submit p95 must be
  at most 2,000 ms and summary p95 at most 3,000 ms. A workload pass requires all
  10,000 HTTP 201s, all 2,000 HTTP 200s, and successful reconciliation.
- An arm is invalid for comparison if its provenance, resource isolation, fixture
  reset, pacing evidence, or post-window reconciliation is missing or fails.
  Retain the original receipts and documented invalidation reason. Missed
  offers, HTTP failures, and deadlines caused by the arm count as workload
  outcomes. Resource contamination or damaged instrumentation must have
  independent evidence to invalidate a run.

## A/A repeatability

Run two consecutive pairs of the identical control on fresh fixtures. Before
measurement, freeze the arm order, environment and comparison method. Evaluate
submission and summary streams separately. For each pair, require the successful
completion fractions to agree within two percentage points, the tolerance used
in the previous bounded [repeatability check][bounded]. Require the absolute
p95 difference to stay within 10% of the pair median p95 and require the same
workload pass/fail result in both arms. Retain p99 and outcome classes for
diagnosis. The 10% criterion applies to comparisons only. The absolute workload
gates above apply independently.

If any pair is invalid or fails repeatability, retain the evidence and resolve
the discrepancy before attempting a new full A/A sequence. Once repeatability
passes, record each stream's largest qualifying paired absolute p95 difference
as its repeatability margin, in milliseconds. A repeatable workload failure
permits comparative diagnosis and yields no workload acceptance credit.

For each pair and stream, compute the percentage-point difference as
`100 × abs(successes_A − successes_B) / planned_offers`. Use the original
10,000 or 2,000 offers as the denominator, including missed offers. Compute
the latency difference as `abs(p95_A − p95_B)` and the tolerance as
`0.10 × (p95_A + p95_B) / 2`. Read p95 and p99 from the recorded stream over
all completed attempts, including failures. Missing percentiles prevent a
repeatability decision. Retain the receipt precision for the calculations.

## Independent comparisons

For each PR, run one control–treatment pair and one treatment–control pair.
Use the same control source and settings for #2394, #2525 and #2430. Qualify
the disabled #2435 binary with its own A/A because its same-binary control
includes the Test-only route. Preserve one reviewed feature delta at a time.

The baseline loopback CLI labels cover #2394, #2525, and #2430. For #2435,
retain the exact candidate-specific Test-only harness and document the queue
flag state for each arm. Verify route selection and the disabled default in the
untimed preflight. The baseline CLI's `--arm` label alone does not switch the
queue flag or prove route selection.

| Candidate | Sole treatment delta | Separate verification |
| --- | --- | --- |
| [#2394][2394] | Current-code predicate included in target admission read | Rotation, final slot, rollback, replay and expiry |
| [#2525][2525] | Existing ordered capacity locks batched in one command | Same lock order, last slot, rollback and replay |
| [#2430][2430] | Reduced summary projection | Typed values, authorization, result stop, invalidation and repeatable-read snapshot |
| [#2435][2435] | Test-only queue enabled on the identical binary used by its disabled control | Whole Product build, two-host PostgreSQL behavior and live Test gating |

For each pair, compare the primary stream's p95 (summary for #2430, submission
for the other candidates). Call it an improvement only if it decreases by more
than its A/A margin in both orders, neither stream loses successful completions
in either order, and the other stream's p95 stays within its A/A margin of the
matched control. Report per-arm p99 and outcome counts. Use the full workload
gate and durable correctness requirements to determine qualification independently
of the comparative result.

For example, valid, passing A/A pairs with submission p95s of 1,000/1,040 and
1,020/1,050 ms establish a submission margin of 40 ms. Treatment improvements
of 50 and 40 ms in opposite orders fail the improvement criterion because
both orderings must exceed the margin. An arm can still meet the absolute
latency and durable-write gates.

Reconcile acknowledged receipts with API summaries, campaign counters, all
per-target counters, durable PostgreSQL submission rows and one matching audit
per submission. Verify transactionally consistent invalidation and outbox
records separately with an authorized synthetic recipient. Retain receipts,
phase boundaries, artifact digests, diagnostics, comparison calculations and
the reviewed functional evidence for each exact revision. Reestablish A/A after
a material change to the control, fixture, harness or resource envelope.

## Evidence outside the loopback comparison

The loopback receipt covers the pinned diagnostic workload. Retain separate
exact-candidate evidence for shared-peer behavior, last-slot races, retries,
failure and recovery. Reuse the hosted PostgreSQL AQ rate-limiting, capacity,
admission, and restore cases for their scoped correctness assertions. Record
the results of a separate representative shared-network and recovery exercise
before claiming environment qualification. A loopback result does not qualify
a school workload or constitute release approval.

## Offline comparison receipt checks

Run `python verify-comparison.py` during implementation; the synthetic controls
open no sockets and do not run a workload. After authorized measurements, use
`compare-receipts.py` to check receipt consistency and calculate the frozen
A/A and opposite-order A/B comparisons for #2394, #2525 and #2430.

Before measurement, retain a reviewed JSON plan with `schemaVersion: 1`,
`treatment` (one of the three PR numbers as a string), `control` and
`candidate` objects containing `productSha`, `productTree` and
`applicationArtifactSha256`, and the common `driverSha256` and
`fixtureArtifactSha256`. Retain the plan's SHA-256 and independent review
evidence. Use the exact retained plan digest, not a newly selected digest
after inspecting outcomes.

First evaluate the four A/A controls. Do not start treatment comparisons if
repeatability is not established or independent admission evidence is absent.
After authorized A/B measurements, evaluate the same four controls followed
by control, treatment, treatment, control.

```sh
python compare-receipts.py --plan "$plan" --plan-sha256 "$reviewed_plan_sha256" \
  "$aa1" "$aa2" "$aa3" "$aa4" > repeatability.json
python compare-receipts.py --plan "$plan" --plan-sha256 "$reviewed_plan_sha256" \
  "$aa1" "$aa2" "$aa3" "$aa4" "$ab_control" "$ab_treatment" \
  "$ba_treatment" "$ba_control" > comparison.json
```

Exit code zero means the consistency checks and arithmetic completed, not
that repeatability, improvement, workload criteria or qualification passed.
Exit code two rejects malformed or inconsistent evidence. The evaluator keeps
per-arm p99 and all outcome counts, reports workload criteria separately, and
never returns a performance or release qualification. The original receipts
and independent build identity, resource, pacing, fixture reset, authorized
invalidation and recovery evidence remain required. #2435 is not supported by
this evaluator: the separate same-binary, flag and route evidence contract
must be established first.

## Separate #2435 same-binary evidence consistency

The additive [queue comparison contract](queue-comparison.md) provides an
offline evaluator for this distinct treatment. It preserves the original
workload and arithmetic and requires explicit per-arm flag and independently
collected route evidence. The #2435 candidate also provides the guarded
complete-process capture and offline collection step documented in
[queue registration preflight](queue-registration-preflight.md) and
[queue comparison](queue-comparison.md). These do not establish real
environment evidence, authorize timed execution, or make a qualification
decision. The existing three-treatment evaluator still rejects #2435.

[bounded]: https://github.com/Coglatate/Coglatas/pull/2637#issuecomment-7454821479
[2394]: https://github.com/Coglatate/Coglatas/pull/2394
[2525]: https://github.com/Coglatate/Coglatas/pull/2525
[2430]: https://github.com/Coglatate/Coglatas/pull/2430
[2435]: https://github.com/Coglatate/Coglatas/pull/2435
