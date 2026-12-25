# GitHub App review-attention webhook worker

This optional worker is an alternative to privileged PR-triggered Actions. It
accepts GitHub App webhook signals, verifies the HMAC over the exact raw body,
checks the signed repository and installation identities, and queues a bounded
PR identity. It then uses the existing review-attention adapters to refetch
current complete native requests and review threads. Payload text, event
headers, author identity, CI status, and the signal itself do not authorize a
label write. Native merge rules and approvals are unchanged. The PR update
timestamp in the signed body must be at most ten minutes old; valid events
without a recent PR timestamp fail closed and need scheduled reconciliation.

The webhook event header and delivery identifier are not signed. They are used
only to select an allowed wake-up and deduplicate delivery, not as evidence of
review state. A unique SHA-256 digest of the signed body also prevents replay
with a changed delivery identifier. This cannot prove when an unseen signed
body was first delivered. The signed PR timestamp bounds it; fresh API reads
remain authoritative. This worker supports PR lifecycle, review, review-comment
and native review-thread events, including resolved and unresolved events, but
the existing adapters do not remove labels or implement initial PR defaults.

## Deployment prerequisites

Nothing in this PR deploys or activates a service. A production deployment
requires a separately reviewed GitHub App installation and webhook secret,
restricted installation token with the required repository permissions, a
trusted reviewed main checkout, durable private storage, monitoring, an HTTPS
reverse proxy that forwards raw unmodified bodies, and independent security
qualification. The listener binds **only** to `127.0.0.1`; it does not provide
TLS. The proxy must limit request size and time and must not expose secrets.
Do not run untrusted PR code in this service, its proxy, or token provisioning.
Subscribe only to pull request, pull request review, pull request review
comment, and pull request review thread events. GitHub documents the [webhook
events](https://docs.github.com/en/webhooks/webhook-events-and-payloads) and
[signature validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).

Supply the App installation ID in `REVIEW_WEBHOOK_INSTALLATION_ID`, a secret of
at least 32 bytes in `REVIEW_WEBHOOK_SECRET`, and a short-lived installation
token in `GH_TOKEN`. The `gh` client and `git` must be available. Arrange a
secure token rotation and supervised restart before expiry; do not use a broad
personal token. The App needs repository contents and pull requests read and
issues write only when writes are separately approved. The webhook handler
never creates installation tokens itself.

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
failed webhooks require manual redelivery or scheduled repair. GitHub does not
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
