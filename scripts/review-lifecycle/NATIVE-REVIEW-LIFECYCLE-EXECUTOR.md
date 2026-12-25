# Future lifecycle write integration

This executor is not invoked by any workflow or service. It adds at most one
approved native lifecycle label, preserving existing review classifications and
refusing transitions when any other `review:` label exists. Removal requires a
separate approved ownership and attribution design; a manual label is never
assumed to be automation-owned. A null decision, closed PR, disabled gate,
inactive ownership, conflicting label, metadata mismatch or changed evidence
prevents a write. Approval is an observed review decision, not merge authority.

Before activation, a trusted caller must supply independently verified current
registry/revision, an API bound to the reviewed repository, exclusive writer
controls, and a durable ledger whose `prepare` atomically persists the intent
and fences the PR until `complete` or operator recovery. This module has no
production ledger binding. A failed or interrupted write remains fenced and
must be investigated; it is never retried here. The callback interface alone
cannot prove the storage or caller are trustworthy. GitHub label writes have
no compare-and-swap, so postcondition checks detect only observable races.
