# Future lifecycle write integration

No workflow or service invokes the write executor. It adds at most one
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

Apply requires a pinned main SHA. The default revision guard checks a clean
checkout, current GitHub main, and the canonical digest of the registry both
before and after durable intent. The ledger must acknowledge that exact intent
hash and PR number as durably fenced before any POST. This acknowledgement is a
contract, not independent proof of durability. Live label metadata, source
snapshot and labels are rechecked after intent. Revision and external-writer
races remain possible after the final check.

## Read-only qualification

From a clean checkout of current `main`, supply a read-scoped credential for
`github.com` in `GH_TOKEN` and run:

```sh
python3 -B scripts/review-lifecycle/native_review_lifecycle_executor.py <pr-number> --expected-main <main-sha>
```

The command checks repository identity, native review evidence, existing
classification, active registry ownership, live label metadata and drift.
An `eligible-at-read` result means those read-side checks passed for the
reported registry and main revision. The command has no apply flag, does not
prepare an intent, and never calls the label mutation method. It does not
establish shared admission, retained ownership, or write authorization.
