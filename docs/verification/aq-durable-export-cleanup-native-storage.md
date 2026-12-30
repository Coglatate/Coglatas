# Native local-storage cleanup composition

The cleanup sweep regression with a recording provider is supplemented by a
native PostgreSQL test using the actual Linux LocalFeedbackExportClaimStorage
adapter. All four artifacts for each of three claims are reserved, staged and
verified in a disposable database and a dedicated /dev/shm directory.

The test verifies that a cancelled claim is cleaned and cannot be rewritten
after storage-adapter restart; an elapsed active lease alone never permits
deletion; Ready artifacts remain readable and integrity-verified before
expiry; request expiry alone does not delete Ready bytes; and the persisted
Expired transition makes the completed claim eligible for cleanup. Replaying
the sweep retains all reservation and completed-manifest metadata. Wrong
requester scope must not select work. The fixture directory is removed.

This is a composed process-level test on volatile Linux storage, not evidence
of power-loss durability, shared/object storage, production maintenance
authority or scheduling. The new test requires a configured disposable
PostgreSQL instance and a Linux shared-memory mount. No product implementation,
configuration, activation or release-gate change. RELEASE_NO_GO.
