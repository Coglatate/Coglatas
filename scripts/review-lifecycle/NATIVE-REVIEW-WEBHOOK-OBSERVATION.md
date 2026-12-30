# Native review observations in the webhook worker

The optional `NATIVE_REVIEW_WEBHOOK_OBSERVE=true` path consumes an authenticated,
repository-bound delivery as a wake-up and reads GitHub's native pull-request
review decision twice. It records a bounded observation under that delivery's
existing SQLite claim. Payload actions and text do not establish review state.
Changed reads or a missing native decision produce `unknown`; a native draft
produces `draft`; a closed PR produces `inactive`. No lifecycle label is added
or removed by this path. The flag defaults off and requires the same explicit
repository-scoped App token, trusted revision and pause checks as the worker.

This is an observation, not an authorization, an atomic snapshot, or a merge
approval. Coverage depends on webhook delivery and worker availability. The
SQLite ledger and file lock do not exclude external writers. Before enabling,
qualify App permissions, TLS, private durable storage, event delivery, recovery,
and the worker's existing attention switches. Lifecycle writes separately need
reviewed ownership and provenance, a durable uncertainty fence, and live tests.
An observation-only worker requests Contents read for trusted revision checks
and Pull requests read for review decisions. It rejects any other grants
besides GitHub's Metadata read and verifies the single-repository scope before
using the token. An observation worker with scheduled repair enabled uses the
scheduled read permissions and must pass the external-writer gate. Enabling a
writer adds the existing write permission and uses the same gate.
