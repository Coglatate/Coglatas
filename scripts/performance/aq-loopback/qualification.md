# AQ original-rate comparison protocol

This protocol governs evidence for the four independent AQ treatments. Keep the
workload and provisional latency gates from `aq-loopback.py`. Record the
candidate and resource choices before measured execution.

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

## Independent comparisons

For each PR, run one control–treatment pair and one treatment–control pair.
Use the same control source and settings for #2394, #2525 and #2430. Qualify
the disabled #2435 binary with its own A/A because its same-binary control
includes the Test-only route. Preserve one reviewed feature delta at a time.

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

[bounded]: https://github.com/Coglatate/Coglatas/pull/2637#issuecomment-7454821479
[2394]: https://github.com/Coglatate/Coglatas/pull/2394
[2525]: https://github.com/Coglatate/Coglatas/pull/2525
[2430]: https://github.com/Coglatate/Coglatas/pull/2430
[2435]: https://github.com/Coglatate/Coglatas/pull/2435
