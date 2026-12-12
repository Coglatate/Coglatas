# Synthetic submission queue registration preflight

The candidate's actual startup path uses a shared registration helper.
The process-local queue is present only when the existing Test browser
smoke fixture is enabled and AQ:SyntheticSubmissionQueue is explicitly
true. The disabled and missing-flag controls resolve no queue. Other
environments cannot register it through this composition. A competing
unkeyed binding is rejected before changing the collection.

The registration tests exercise the actual DI descriptors and resolved
service instances under both flag states and non-Test environments.
The existing ordered wait, overflow, cancellation and PostgreSQL last-slot
and receipt-replay tests remain unchanged. No queue parameters, admission
locks, production flags or measured workload thresholds are changed.

These controls are not the same-binary timed comparison. The actual
launched binary, effective flags, observed admission route, fresh fixture,
resource isolation, A/A repeatability, opposite-order arms and independent
reconciliation evidence remain required by qualification.md.
No measured improvement or production activation is claimed.

## Route observation

The independent AQ:SyntheticSubmissionRouteObservation flag registers an
identity-free observer only with the existing explicit Test browser fixture.
Keep this flag and observer settings identical in both comparison arms.
It counts a scoped direct admission entry or the actual invocation of the
queue acquisition path, including denied/cancelled acquisitions, not HTTP
successes or committed submissions. Requests rejected before scoped
resolution do not count. The existing guarded startup hook allows the two
exact counter names and emits aggregate windows; the closed phase validator
checks that each increment is exactly one and has no histogram. Neither
counter exposes an identifier or arbitrary metric dimension.

The meter and registration tests and the PostgreSQL route test are regression
controls. The two-second host windows alone do not establish the exact timed
offer/drain window. Independently verify the effective binary/flags, exclusive
fixture, absence of other admissions, observer window and retained evidence
before creating a comparison observation. No timed workload or qualification
is performed by this change.
