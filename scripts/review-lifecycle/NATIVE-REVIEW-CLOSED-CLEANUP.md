# Inactive closed-PR lifecycle cleanup

This disconnected executor removes one exact, demonstrably automation-owned
lifecycle label from a currently closed or merged PR. Reopened PRs, mixed
review labels and unattributed labels are preserved. It requires future
exclusive namespace ownership, matching live metadata, a pinned main and
registry, fresh lifecycle and label evidence, and a trusted ledger that
atomically verifies an adoption/provenance record and holds a durable per-PR
fence. Before and after removal receipts are mandatory; uncertainty leaves the
fence held for investigation. The current registry does not activate the policy
and no production ledger or adoption verifier is supplied.

GitHub does not provide compare-and-swap for label removal; a reopen or external
writer can race the final check. Exclusive writer operations and independent
qualification are prerequisites. This change enables no workflow or write.
