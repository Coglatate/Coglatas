# Disabled PR path-classifier worker integration

The authenticated review worker can optionally call the guarded PR path
classifier for an `opened`, `ready_for_review`, `reopened`, or `synchronize` delivery whose signed
projection was durably retained. `PR_CLASSIFICATION_WEBHOOK_APPLY=true` is a
separate, disabled-by-default switch; it does not activate any registry entry.
The worker uses the explicit repository-scoped App token, the existing
per-PR claim and uncertain-write fence, pinned main, registry and rules bytes,
and a durable intent bound to the delivery and projection before mutation. The
external-writer gate is required for classification and is checked at
admission and again after intent. It only observes known Actions writers and
does not atomically exclude independent integrations.

Only the first lexicographically ordered, supported candidate with an active,
unprotected, auto-assignable approved owner is considered per delivery. The
existing classifier independently re-fetches all native file/label evidence,
checks the live definition and owner, and repeats the evidence after intent.
Existing classifications are preserved. A supported component or technology
candidate can coexist with an existing label only when the registry allows
multiple values and each existing label in that namespace has exact active
canonical definitions and current path support. No title or
body authorizes a classification. A delivery with no active candidate writes
nothing. Further candidates need another qualified event or future scheduled
repair; this integration does not claim complete classification coverage.

The signed projection validates event age, repository, PR identity, head and draft state;
the worker rechecks event age, token, pause and policy revisions before the
POST. GitHub offers no atomic comparison of PR, files, labels and the write.
Eventual consistency, delivery loss, external writers and cross-system
exclusivity remain operational risks. On an uncertain write the existing PR
fence remains set; never retry without investigating the outcome. This is not
authorization to activate registry definitions or deploy a worker. Production
requires independently reviewed definitions, a qualified App, TLS, protected
durable storage, backup, exclusive writers, monitoring and real-event evidence.

Reopened and synchronize deliveries use the signed current head/draft projection
and fresh native file evidence; they do not invoke the initial review-default
operation. Existing manual namespaces remain untouched. Eventual consistency,
non-atomic reads and writes, and missed events remain limitations.
