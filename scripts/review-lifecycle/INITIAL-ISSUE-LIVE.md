# Initial issue triage executor

This narrow executor can add `review: required`, `review-type: triage`, and
`status: needs-triage` to a recently opened issue, using the existing issue
triage projection. It preserves other labels and refrains from adding triage
status when a different manual status exists. It does not infer that an
assignee is an authorized reviewer, assign reviewers, assert approval, alter
pull requests, remove labels, or reconstruct historical review decisions.

The workflow and policy both default to disabled: execution requires repository
variable `LABEL_GOVERNANCE_ENABLED` set to `true` and the reviewed policy's
`enabled` value set to `true`. The policy binds the repository ID, allowlist,
and exact registry digest. Before enabling, provision and verify the specified
labels, review the configuration and permissions, and arrange the required live
canary and monitoring. Changes to the registry require re-review and a new
digest. Workflow code runs from trusted `main`, not contributor branches, with
`issues: write` and no pull request write permission.

Each run re-reads issue identity, state, labels, and canonical label metadata;
it skips events older than one hour and stops if the issue changes during the
preflight reads. The executor uses a targeted additive call and verifies the
result. Receipts include the run ID, registry digest, intended additions and
observed before/after labels. A failed write is not retried automatically;
inspect its receipt and current GitHub state before manual recovery.

GitHub does not offer an atomic compare-and-swap for labels: a concurrent
change can occur after the final read, and timestamp precision does not prove
the absence of intervening changes. An observed post-write review conflict
fails the run for investigation; the executor does not remove either label.
This is not scheduled drift correction, review lifecycle reconciliation,
rollback, historical migration, or a complete issue or PR classifier.
