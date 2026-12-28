# AQ Test publication binding

The survey management application service supports an isolated, append-only
Test publication selection. Calling the repin operation requires both the Test
host environment and the explicit `AQ:EnableTestPublicationRepin` setting.
The operation has no HTTP or worker caller.

Repin requires current session and tenant membership, Event access, survey
management authority, and access to the underlying form. The caller supplies
the exact reviewed linear target binding, bound graph revision, review digest,
candidate schema digest, and expected Test binding revision. The operation
checks the published field identities and reuses the frozen graph and component
snapshots to verify the composition. Each successful revision records the
selected immutable linear publication, common graph and composition digest.
The referenced linear publication carries the immutable supplemental version.

A tenant-scoped serializable transaction appends the binding and writes its
required audit. A unique revision for each tenant and target rejects concurrent
writers starting from the same expected revision. PostgreSQL parent keys
prevent cross-tenant or cross-composition references. A native trigger prevents
destructive edits and a populated history blocks migration downgrade.

The ordinary survey target pointer and route continue to use the public linear
publication. Test branch admission, submission storage, and draining eligible
receipts before a host rollback require a separate runtime integration and
verification. The binding table follows the existing application-scoped tenant
model and source inventory. Native row-level security remains subject to the
existing adoption process.
