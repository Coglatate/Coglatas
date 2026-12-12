# Explicit request-bound durable export composition

`FeedbackExportRequestHosting.Add` composes the existing durable export
executor, session runner, stored grant and delivery boundaries, reservation
store and dedicated local storage. The host must supply the ordinary
authenticated request, tenant and database services; the registration does
not synthesize an identity, grant source access, or approve a storage root.

All request and persistence services are scoped. Staging, verified reads and
claim retirement retain the dedicated shared claim adapter. Conflicting
unkeyed export service registrations and storage bindings fail before any
new registration is added; invalid roots also leave the collection unchanged.

The isolated Test runtime uses the same composition, adding enrollment and
its own request facade only after the existing environment, Linux and
temporary-database guard. This keeps the real HTTP fixture exercising the
same execution and delivery wiring. Registration tests cover scoped
lifetimes, duplicate rejection, invalid roots, and the absence of enrollment,
maintenance authority, general storage replacement and hosted workers.

No production startup, route, enrollment, schema, unattended source
authority, maintenance policy or deployment approval is introduced. The
existing HTTP and PostgreSQL regressions remain required; fresh hosted CI
is required for the exact candidate.
