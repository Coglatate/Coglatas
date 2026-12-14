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

## Complete process route capture and offline observation

In a dedicated Test loopback host, set AQ_DIAGNOSTIC_ROUTE_RECEIPT to a
fresh absolute path in the private fixture directory, in addition to the
existing guarded host metrics configuration and the route observation flag.
The startup hook captures process-lifetime route counts, first/last UTC
timestamps, clock order, and invalid measurement count. It creates a
closed sidecar only on final flush. A killed/incomplete process does not
supply a completed capture. The sidecar has no per-request records.

Keep the host running from before driver setup until after reconciliation,
then stop it cleanly. Do not send any other admission traffic to that host.
Retain independent evidence of actual effective runtime configuration,
binary identity, and a stable common UTC clock. The offline
collect-queue-observation.py tool requires that independent closed runtime
record (the comparison observation's binary, configuration, environment
and flags, plus measurementSha256, schemaVersion and
routeObservationEnabled=true; omit route counts and evidence digests).
It hashes the actual input bytes and verifies complete host capture,
strictly interior route timestamps, valid counters, the original
measurement receipt, and the evaluator's flag and invocation-count
contract. A boundary or out-of-window invocation invalidates the arm;
nothing is subtracted or estimated. No actual runtime identity or clock
attestation is synthesized. This remains an unqualified measurement
candidate; same-host clock evidence, exact runtime records, complete
fixture isolation, and the existing run admission criteria are mandatory.

## Observed startup registration

When route observation is explicitly enabled, the actual Test host resolves
both the queue and route observer registrations immediately after building
the service provider. Missing, competing, substituted or flag-inconsistent
bindings fail closed; the host records a single fixed, identity-free
enabled/disabled registration marker before accepting traffic.
The startup hook records that marker separately from route counts in
the version 2 complete-process sidecar. Missing, repeated, late or
malformed markers cannot qualify as complete evidence. The collector
requires the marker before driver setup and verifies agreement with
the independently captured runtime record and frozen arm.

This observes the actual resolved queue registration. It does not attest
the entire runtime configuration, source artifact, process isolation,
clock or measurement environment. Preserve the independent runtime
record and all other qualification conditions. No timed workload or
production registration is introduced.
