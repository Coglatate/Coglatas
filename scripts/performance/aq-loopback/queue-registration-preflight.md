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
