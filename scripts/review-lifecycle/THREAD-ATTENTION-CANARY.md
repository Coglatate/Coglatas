# Unresolved review-thread canary

This manually dispatched canary observes one open pull request's native review
threads, including threads created by people and automation. It reads all
available thread pages and fails closed on partial responses, duplicate
threads, inconsistent counts, stale PR identity or insufficient API budget.
The plan mode is read-only. It does not inspect comment text or infer review
approval, reviewer eligibility, or merge policy.

The optional apply job requires `REVIEW_THREAD_CANARY_ENABLED=true`, exact
matching repository variables `REVIEW_THREAD_CANARY_TARGET_NUMBER` and
`REVIEW_THREAD_CANARY_TARGET_KIND`, and the first run attempt. PRs 1399,
2596 and 3647 are quarantined from writes in the workflow, durable-intent
apply and batch/worker attention apply paths. Read-only plans remain available. A newly observed target and
explicit scoped approval are required before configuring these variables. This restriction does not provide
a durable fence against a separately started later run after an uncertain
write; stop and investigate the prior outcome before any further apply.
Apply requires the exact approved lowercase 40-character PR head as
`expected_head`, matching the explicit `REVIEW_THREAD_CANARY_TARGET_HEAD`
repository variable; plan mode does not. The retained intent must name that head,
the selected kind and an additive action before retention and again before
apply. A changed head or removal candidate stops the run.
It also requires the registry to mark the exact attention label active
with owner `review-thread-attention`, and requires matching live label metadata.
Those registry and repository-label changes are separate approval and
provisioning work. Apply re-fetches evidence, uses one targeted label addition,
and checks the observed postcondition. A receipt is retained for seven days.
A failed POST can include a sanitized diagnostic with the HTTP category, GitHub
request ID, accepted write permissions and rate-limit indicators when available.
All POST failures stop the apply and require investigation. The diagnostic does
not establish the label outcome or authorize a retry.
No user-controlled PR content is executed.

GitHub does not provide atomic label compare-and-swap; changes can race the
preflight. An uncertain write or postcondition drift fails the job for manual
investigation. The canary never removes labels: when threads are resolved but
the attention label remains, it reports `manual-removal-review` because it
cannot yet establish safe ownership of a later removal. This is not scheduled
reconciliation or a complete review lifecycle implementation.

The same workflow can select `requests` to observe outstanding individual,
team, bot, enterprise-team, and mannequin review requests. Its separate
executor paginates native requests, never equates a request with approval, and
does not infer request age. Request-label apply likewise requires a separately
active registry entry with owner `review-request-attention` and matching live
metadata; that activation and provisioning are not included here. A resolved
request label is reported for manual review, not automatically removed.
