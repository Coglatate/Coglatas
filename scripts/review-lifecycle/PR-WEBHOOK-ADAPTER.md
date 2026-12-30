# Initial PR webhook adapter

`pr_webhook_adapter.py` connects a verified webhook projection to the guarded
initial PR operation. The projection retains only the action, repository and
PR identity, state, draft flag, timestamp, head and base-repository identity;
it never retains title, body, or fork content. It supports `opened` and
`ready_for_review` through the existing adapter. Drafts and existing review
classifications are preserved.

This module is **not a webhook receiver** and does not authenticate any event.
It must only be called by a trusted worker after raw-body signature and
installation/repository verification and durable replay protection. The worker
must bind the projection to its replay record, use restricted credentials,
serialize item writes, enforce pause and current-main checks, and investigate
uncertain outcomes. It must fence both `write-or-verification-unknown` and
`postcondition-drift` durably per PR across restarts. The worker must use its
live processing clock for freshness, not a saved or untrusted event timestamp.
The callbacks in this module are not evidence that any of
those conditions have been satisfied.

The adapter binds a write-ahead intent to the PR head, projected event digest,
registry digest and trusted main revision. After the durable intent callback,
it rechecks pause, revision, repository identity, label definition, fresh PR
identity and labels before the targeted addition. GitHub label writes are not
atomic compare-and-swap; another actor can still race the final check. A
recorded intent without a verified outcome requires inspection before retry.

No production workflow calls this adapter. The current registry and existing
single-owner check do not authorize PR automation. The future worker, the
shared-ownership policy and an updated consumer of that policy must be
reviewed and integrated before any event-driven write. A scheduled repair
path is still needed for stale or missed events. This adapter does not enable
any setting, label creation, review approval or removal.
