# Native review decision adapter

`native_review_decision.py NUMBER` reads the native GitHub GraphQL review
 decision for one pull request twice and projects the reported decision to a
proposed lifecycle label. It validates repository and pull request identity,
head revision, lifecycle and the decision enum. A null decision, API error,
incomplete response or observed difference fails closed. Closed and merged
items have no active proposal; drafts propose deferred review. The adapter
performs no label writes and is not connected to the production workflows.

An `APPROVED` decision represents GitHub's review decision at the instant of
observation, not a complete merge authorization, branch protection evaluation,
or guarantee that unresolved threads are resolved. Two identical reads do not
provide an atomic snapshot or eliminate races. Consumers must independently
validate ownership, provisioning, current evidence, and write controls; this
adapter is not an authorization to enable mutations. It does not establish
review requests, re-review after commits, or historical decisions.
