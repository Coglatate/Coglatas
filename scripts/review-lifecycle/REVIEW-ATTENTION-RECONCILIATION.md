# Bounded review-attention reconciliation

The scheduled workflow observes open pull requests every six hours. It obtains
paginated PR identities and compares the returned count with independent native
counts before and after traversal. A changed count, duplicate, low API budget,
or exhausted page budget fails selection. Equal counts do not make the capture
atomic or prove no transient changes occurred.

Each scheduled run selects at most 30 PRs from one of four number-based shards.
For an unchanged PR set, successive visits rotate through every page of that
shard. Changing PR membership or delayed schedules can alter coverage, so use
the run summary and investigate failed or skipped items. Manual dispatch uses
an ascending `after` cursor and reports `nextAfter` for a subsequent batch;
restart from zero periodically to catch reopened or changed items.

The observation job is read-only. The separate apply jobs run only when
`REVIEW_RECONCILIATION_ENABLED` is `true`, at least one relevant registry label
has an active explicitly matching automation owner, and the run's `main` SHA
still matches the current default branch. Registry activation, label creation,
and enablement are separately reviewed operations. An individual apply job
re-fetches PR, label, and native review evidence and validates live metadata;
it never executes PR code. Jobs serialize per PR with the manual review canary,
use a maximum of two concurrent writers, and retain per-item receipts for seven
days. A failed item does not cancel other matrix items. GitHub concurrency can
cancel older pending jobs in the same group; the next rotation or manual batch
must repair any missed item. Receipts begin in runner temporary storage and
are uploaded after execution; abrupt runner loss or cancellation can prevent
upload, so they are not a durable write-ahead journal. Inspect GitHub state and
run logs before recovering an uncertain item.

Only approved additions are attempted. Resolved labels are reported for manual
review and are not automatically removed because ownership of later manual
changes cannot yet be established. GitHub provides no atomic compare-and-swap;
the executor reports observed races and uncertain writes without retrying a
write. This does not establish reviewer eligibility, approval, merge policy,
request age, complete lifecycle reconciliation, automatic cleanup, or rollback.
If a write has begun and its outcome or postcondition is uncertain, processing
stops for that PR before attempting another attention label. Other PR jobs may
continue independently and need their own receipt review.

## Event-driven reconciliation

The read-only Review Attention Signal workflow runs for PR lifecycle, review,
and review-comment events. Its completion can trigger the separate default-
branch Review Attention Event Reconciliation workflow. The latter resolves the
run through the GitHub API, requires the expected workflow identity, a recent
successful supported event, the immutable repository identity and exactly one
associated PR, then independently re-fetches the open PR. It checks current main
and reuses the existing registry-owned, disabled-by-default apply gates. No PR
code or triggering workflow artifact is executed by the privileged job.

Signals with no unique associated PR, stale runs, failed jobs, closed PRs, and
API failures stop without writing. GitHub may omit PR associations, particularly
for forks; such events must be recovered by scheduled reconciliation. Review
thread resolution has no event trigger in this bridge, so the schedule remains
necessary. The existing limitations on non-atomic writes, artifact retention,
manual removal and incomplete lifecycle coverage still apply. This workflow is
not activated by merging it: attention labels must also be approved, active and
provisioned, and the existing `REVIEW_RECONCILIATION_ENABLED` switch must be set.
