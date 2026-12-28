# Inactive durable export operational metrics

The explicitly constructed, disposable Coglatas.Aq.DurableExport meter
observes returned work-page and maintenance-pass receipts. It is not registered
in a production host, worker, collector or alerting system. The caller must
establish maintenance authority and approve access to operational telemetry.
No requester, tenant, request, claim, artifact, cursor, source, path, session,
error message or arbitrary user-provided label is emitted.

| Instrument | Type | Single fixed tag |
| --- | --- | --- |
| coglatas.aq.export.attempt.observed | Counter | outcome: no_eligible_work, unavailable, contended, attempt_limit_reached, ready, retry_queued, failed |
| coglatas.aq.export.reconciliation.observed | Counter | outcome: expired, exhausted, unchanged |
| coglatas.aq.export.cleanup.observed | Counter | outcome: without_error, failed |
| coglatas.aq.export.queue.observed | Histogram | state: total, queued_eligible, recovery_eligible, live_building, ready, expiry_due, attempts_exhausted, future_transition, terminal |

Counters describe observed outcomes from completed receipts, not distinct
requests, durable transition totals, delivered exports or deleted bytes.
Repeated publication repeats observations. Without-error cleanup can be a
no-op or replay; unchanged reconciliation can be a stale candidate. Zero
counter increments are omitted. Queue histograms include zero buckets and
describe distributions of separate scoped observations. Do not sum them as
a global instantaneous queue depth or infer authority from an empty receipt.

Validate the entire count partition and page bounds before emitting any
measurements. Negative, overlapping, incomplete and oversized selections
fail rather than publishing misleading partial counts. Recording is a
separate operation after the existing business/maintenance receipt returns;
telemetry failures cannot undo previous durable work. There is no exactly-once
metrics publication, durable cursor, exception-to-success conversion, or
automatic retry. Keep collection and notification configuration separate.

Unit tests subscribe to the real .NET MeterListener, check exact instrument
names, values and fixed labels, invalid-receipt rejection and empty health.
No production wiring, thresholds, timing, performance benchmark, new package
or migration. Numerical assurance remains NOT_EVALUATED under #1128.
Fresh CI must qualify this candidate. RELEASE_NO_GO.

## Explicit maintenance host connection

`FeedbackExportMaintenanceHosting.Add` optionally creates a single, host-owned
meter when `recordOperationalMetrics` is true. The default is false; normal
application startup, collector configuration and production activation are
unchanged. Existing registrations cannot silently replace this meter.

The maintenance cycle records a validated page only after acknowledging its
continuation and receiving the completed, disposed page scope. It records
completed scope receipts through the existing reconciliation, cleanup and
queue instruments, and counts unavailable requester scopes separately without
fabricating empty health observations. A malformed page, cancellation before
acknowledgment or unknown work failure does not publish that page.

| Instrument | Fixed outcome labels |
| --- | --- |
| coglatas.aq.export.maintenance.page.observed | completed |
| coglatas.aq.export.maintenance.scope.observed | completed, unavailable |
| coglatas.aq.export.maintenance.cycle.observed | sweep_completed, authority_unavailable, page_budget_exhausted |

The cycle instrument counts returned cycle outcomes, not durable jobs or
proof that every request was processed. A telemetry exception after page
acknowledgment propagates to the host failure policy without reversing the
in-memory continuation or durable writes; partial observations are not a
transaction or a delivery receipt. No tenant/requester identifiers, cursor,
source, storage key, arbitrary labels or failure details are emitted. New
regressions exercise the actual cycle and the opt-in DI registration. No
collector, alert thresholds, production activation or new schema/route.
Fresh hosted CI is required.
