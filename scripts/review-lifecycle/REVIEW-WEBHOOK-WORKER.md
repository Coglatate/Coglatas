# GitHub App review-attention webhook worker

This optional worker is an alternative to privileged PR-triggered Actions. It
accepts GitHub App webhook signals, verifies the HMAC over the exact raw body,
checks the signed repository and installation identities, and queues a bounded
PR identity. It then uses the existing review-attention adapters to refetch
current complete native requests and review threads. Payload text, event
headers, author identity, CI status, and the signal itself do not authorize a
label write. Native merge rules and approvals are unchanged. The newest signed
PR-update, review-submission or comment-update timestamp must be at most ten
minutes old. Review-thread resolution may have no recent signed timestamp even
for a genuine event; such events fail closed and need scheduled reconciliation.
GitHub documents `thread.updated_at` on the resolved-thread webhook as nullable;
it does not establish that the value advances when a thread is resolved or
unresolved. The worker does not use that field as freshness evidence without
verified semantics from real deliveries.
Real webhook coverage has not been demonstrated and is a deployment blocker.

The webhook event header and delivery identifier are not signed. They are used
only to select an allowed wake-up and deduplicate delivery, not as evidence of
review state. A unique SHA-256 digest of the signed body also prevents replay
with a changed delivery identifier. This cannot prove when an unseen signed
body was first delivered. The selected signed timestamp bounds it; fresh API reads
remain authoritative. This worker supports PR lifecycle, review, review-comment
and native review-thread events, including resolved and unresolved events, but
the existing adapters do not remove labels or implement initial PR defaults.

## Deployment prerequisites

Nothing in this PR deploys or activates a service. A production deployment
requires a separately reviewed GitHub App installation and webhook secret,
short-lived App JWT signer, a
trusted reviewed main checkout, durable private storage, monitoring, an HTTPS
reverse proxy that forwards raw unmodified bodies, and independent security
qualification. The listener binds **only** to `127.0.0.1`; it does not provide
TLS. The proxy must limit request size and time and must not expose secrets.
Absolute header/body deadlines, connection limits and rate limits must be
enforced and tested at the proxy: the single-threaded listener's socket timeout
alone is not an absolute slow-client deadline. This is a deployment blocker.
Do not run untrusted PR code in this service, its proxy, or token provisioning.
Subscribe only to pull request, pull request review, pull request review
comment, and pull request review thread events. GitHub documents the [webhook
events](https://docs.github.com/en/webhooks/webhook-events-and-payloads) and
[signature validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).

Supply the App installation ID in `REVIEW_WEBHOOK_INSTALLATION_ID` and a secret
of at least 32 bytes in `REVIEW_WEBHOOK_SECRET`. For apply mode, native review
observation, or scheduled repair, set
`REVIEW_APP_JWT_FILE` to a private absolute path containing a fresh short-lived
GitHub App JWT from a trusted external signer. The worker mints an installation
token for that exact installation and this repository ID only. Writer modes
request Contents read, Pull requests read, Issues write, Actions read, and
Variables read. The worker verifies returned permissions, expiry and accessible
repository before use. These modes require explicit credentials. Arrange
secure JWT refresh and isolation, and independently verify GitHub token-scoping
behavior before deployment. The `gh`
client and `git` must be available.

Create a new ledger on a durable private filesystem using an absolute path:

```sh
python3 -B scripts/review-lifecycle/review_webhook_worker.py --init-ledger --ledger /private/state/review-events.sqlite
python3 -B scripts/review-lifecycle/review_webhook_worker.py --ledger /private/state/review-events.sqlite --pause-file /private/state/pause --port 8080
```

The default is read-only. `REVIEW_WEBHOOK_APPLY=true` additionally permits the
existing active-registry and live-metadata gates to apply additive attention
labels. Do not set it before explicit production authorization. The worker
refuses a dirty or stale checkout relative to remote main and rechecks main, the local
registry file and the pause switch immediately before every write. A checked
out SHA is not an attestation of image integrity: the operator must deploy an
immutable reviewed image and protect its filesystem. A main update requires a
new trusted deployment.

## Monitoring and recovery

The SQLite ledger persists delivery digests and minimal PR identities, not
payload bodies, titles, comments or tokens. Each pre-write intent is committed
with SQLite `synchronous=FULL` before the API call. Durability depends on the
underlying filesystem and storage; qualify those guarantees in the target
environment and back up the ledger securely. Monitor `pending`, `failed`,
`expired`, `running`, and `uncertain` rows and the journal. The queue is bounded;
failed webhooks require manual redelivery or scheduled repair. Storage is capped
at 50,000 deliveries and 250,000 journal rows, with a 64 MiB free-space floor;
each accepted pending or running delivery reserves 12 journal entries, so the
service returns 503 before acknowledging work it cannot journal. It blocks
writes if storage subsequently fails. These limits do not reserve physical disk
space or eliminate filesystem failure. The service does
not automatically delete receipts or replay digests. A reviewed archival,
retention, capacity and alerting procedure remains a deployment blocker. GitHub does not
automatically guarantee redelivery of a failed webhook. Limit ledger growth and
retain digests according to an approved replay-retention policy; deleting a
digest weakens duplicate detection.

Create the configured pause file to stop a write before its intent is recorded.
This cannot cancel an in-flight POST. On an interrupted or uncertain write, the
PR is blocked from later deliveries; inspect live labels and native evidence,
the ledger journal and service logs before manually resolving the record under
an approved recovery procedure. A crash can leave a `.worker-lock` file: verify
that no old worker is running before removing it. At restart, previously
running deliveries become `uncertain`; they are not automatically retried.
The worker serializes its own per-PR events but cannot atomically lock GitHub
against humans or other workflows. Avoid concurrent writer deployments; the
existing adapter's preconditions and postconditions only detect observable
races, and GitHub has no label compare-and-swap. Scheduled repair remains
necessary for missed events, stale signals, failures, and state drift.

## Optional in-process scheduled repair

`REVIEW_WEBHOOK_SCHEDULE_ENABLED=true` enables a six-hour producer that collects
fresh open-PR identities, compares before/after counts, and atomically persists
at most five selected identities and a keyset cursor in the same durable ledger
and uncertainty fence as authenticated webhooks. It is disabled by default. A
round's fixed high-water PR number prevents newer higher-numbered arrivals from
indefinitely delaying older items. Equal counts do not prove an atomic snapshot,
churn can delay coverage, and an item delayed over ten minutes expires and
requires later repair. Repeating a window or restarting preserves its original
selection and cannot exceed its budget. The producer stops while the operator
pause file exists; the atomic queue transaction may finish if pause arrives after
its final check, but the consumer rechecks pause before any write. Scheduled
window records share a 50,000-row hard limit and are not automatically pruned.

Before scheduled selection or any worker write, this branch requires
`REVIEW_EXTERNAL_WRITERS_DISABLED=true`, explicit repository values `false` for
both `REVIEW_RECONCILIATION_ENABLED` and `REVIEW_THREAD_CANARY_ENABLED`, and no
queued, pending, waiting, requested or running executions of either known Actions
writer. With writers disabled, the worker requests Contents read, Pull requests
read, Actions read and Variables read. It accepts GitHub's Metadata read and
rejects other grants. It verifies the token before the startup checks, and
ensures it is valid before each scheduled window. Live token and endpoint
behavior must be verified before deployment. The acknowledgement represents
the operator's responsibility to disable independent services, which this code cannot discover. These checks are
not an atomic cross-system lock: an external writer or setting can change after
the check. Deployment still requires single-writer operational control, monitoring,
and a reviewed recovery procedure. No Actions workflow or production setting is
changed by this code.

For initial PR writes, the worker additionally inventories Actions workflows.
When `initial-pr-triage-canary.yml` is present, the repository variable
`INITIAL_PR_CANARY_APPLY_ENABLED` must be explicitly `false` and no active or
queued runs of that workflow may exist. Incomplete inventories fail closed.
This check is specific to the external worker and does not make the Actions
canary check its own running job. A setting or writer can change after the
check, so it is not an atomic cross-system lock.

The keyset algorithm and transactional window selection have local regression
tests, not a production coverage guarantee. The non-atomic API traversal,
delivery expiry, outages and recurring failures still require monitoring and
repair. Do not activate without independent sustained-churn qualification and a
reviewed policy for recovery and replay retention.
