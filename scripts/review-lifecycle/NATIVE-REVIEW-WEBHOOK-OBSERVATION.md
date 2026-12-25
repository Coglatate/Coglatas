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
The worker's token currently requests write permissions for its other adapters;
observation-only least-privilege token separation remains future work.
