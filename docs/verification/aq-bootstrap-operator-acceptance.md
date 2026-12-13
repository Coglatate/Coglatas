# AQ first-use operator acceptance

A native hosted PostgreSQL control covers the production local-admin seed method
against the migration-created default tenant, followed by an ordinary cookie
login and OnPremSingleTenant resolution. The fixture uses a disposable database,
synthetic identities and the existing hosted HTTP test harness; no production
account or grant is modified.

The control confirms that the bootstrap account starts without AQ capabilities.
It must explicitly grant its own Workspace-scoped question-edit permission
through the authenticated CSRF-protected tenant grant endpoint. It then opens
the catalogue, creates and edits a form, receives a publication denial without
the separate manage permission, grants that permission, and verifies the saved
published version. Revocation removes catalogue access again; an unrelated
Workspace remains denied. Capability slots and audit records are checked in
PostgreSQL.

The test is added to the existing required AQ native test manifest. It adds a
gate, does not relax any earlier check, and does not enable public surveys,
alter startup configuration on Azure, or establish browser/production release
approval. The hosted harness contains additional synthetic tenants for negative
controls and directly invokes the existing seed method rather than the full
Program startup branch. A separate live browser sign-in and operator UI
rehearsal is still needed.
