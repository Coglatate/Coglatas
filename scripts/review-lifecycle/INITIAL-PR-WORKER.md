# Initial PR worker integration

The disabled-by-default `INITIAL_PR_WEBHOOK_APPLY=true` switch allows the
existing authenticated review webhook worker to invoke the initial PR adapter
for eligible opened and ready-for-review events. The receiver first verifies
the signed raw body and installation/repository identity, then atomically
persists the reduced event projection with the delivery replay digest. The
existing per-PR claim covers both initial PR and review-attention operations.
The intent is recorded before a write and uncertain outcomes fence later work
on that PR. Contributor title and body are not retained.

This code does not enable or deploy the worker. It still requires approved
shared label ownership and the #3610 ownership integration, a separately
qualified GitHub App, token scope, TLS ingress, private durable SQLite storage,
operator pause, monitoring, replay retention, and an exclusive-writer plan.
The worker checks its external-writer gate before PR writes, including after
intent persistence. That gate checks known review Actions writers only; it
cannot discover independent PR writers or exclude them atomically. Operators
must establish and maintain exclusive ownership across all integrations.
The database and filesystem must be protected from modification; hashes in the
same database are integrity checks, not independent authentication. GitHub's
event and delivery headers are unsigned. Signed timestamps can become stale and
scheduled repair is still required; GitHub provides no label compare-and-swap.
An uncertain POST or verification result remains fenced for investigation.

Enabling the switch against an older ledger fails closed at startup because it
lacks the projection table. Do not replace an existing ledger or discard its
pending and uncertain deliveries. A reviewed migration and recovery procedure
is required before using an existing deployment. The switch is separate from
`REVIEW_WEBHOOK_APPLY`; enabling either requires an explicitly scoped App token.
This integration has not been deployed or verified against real GitHub events.
### Existing ledger upgrade

Before enabling PR-event capture on a ledger created by an earlier worker,
stop every worker and writer, retain and verify a recoverable SQLite backup,
and use the same canonical absolute ledger path used by the worker. Run
`python scripts/review-lifecycle/upgrade_pr_projection.py --ledger /absolute/path/to/ledger.sqlite`.
The offline tool obtains the worker lock, checks database integrity and the
recognized schema, and adds only the empty projection table in a transaction.
It refuses a running claim or a lock held by a worker. Existing uncertain
deliveries and journals remain unchanged; this operation does not resolve them.
Repeated upgrades validate the projection schema and perform no further change.
The lock is cooperative: aliases, different hosts, or external writers can evade
it, so operations must separately ensure all writers are stopped. Backups,
storage integrity and exclusive deployment remain operator responsibilities.

