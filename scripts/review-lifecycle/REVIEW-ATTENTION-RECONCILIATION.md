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

Scheduled runs are read-only, including when the repository switch is enabled.
Separate apply jobs are limited to an explicitly dispatched apply and run only when
`REVIEW_RECONCILIATION_ENABLED` is `true`, at least one relevant registry label
has an active explicitly matching automation owner, and the run's `main` SHA
still matches the current default branch. Registry activation, label creation,
and enablement are separately reviewed operations. An individual apply job
re-fetches PR, label, and native review evidence and validates live metadata;
it never executes PR code. Jobs serialize per PR with the manual review canary,
use a maximum of two concurrent writers, and retain per-item receipts for seven
days. A failed item does not cancel other matrix items. GitHub concurrency can
cancel older pending jobs in the same group; an authorized manual batch must
repair any missed item. Each job retains and verifies an intent artifact before
attempting at most one mutation. Outcome receipts begin in runner temporary
storage and are uploaded after execution; abrupt runner loss or cancellation can
prevent their upload. The intent does not prove whether a POST completed and
does not fence separate runs. Inspect GitHub state and run logs before recovering
an uncertain item. Do not enable unattended writes without a verified cross-run
uncertainty gate.

Resolved labels are reported for manual review under the current registry.
The adapters also support a targeted removal operation when a future reviewed
registry and schema explicitly designate that specific label's removal policy
as `exclusive-automation`, with active matching automation ownership and a
derived namespace that does not permit manual assignment. The current schema
does not permit this field and the current policy does not authorize removal;
this code alone does not enable deletion. Policy adoption must expressly decide
how existing manually applied labels are handled before that gate is activated.
Removal requires a complete empty current observation, repeated fresh PR and
label evidence, matching live metadata, a current main/checkout revision check,
a before-write receipt and a verified
after-state. After recording the intent, it checks the PR, labels, label metadata,
and trusted revision again before deletion. An uncertain outcome stops further writes for that PR. No unrelated
labels are deliberately removed. GitHub provides no atomic compare-and-swap;
the executor reports observed races and uncertain writes without retrying a
write. This does not establish reviewer eligibility, approval, merge policy,
request age, complete lifecycle reconciliation, automatic cleanup, or rollback.
If a write has begun and its outcome or postcondition is uncertain, processing
stops for that PR before attempting another attention label. Other PR jobs may
continue independently and need their own receipt review.
