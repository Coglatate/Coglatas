# Exact durable export maintenance authority context factory

The inactive EF context factory converts a trusted host's affirmative,
operation-specific maintenance decision into a fresh, non-pooled PostgreSQL
context with an immutable tenant binding. Tenant discovery is a separate
operation from requester maintenance. Requester decisions bind tenant,
requester and retry policy. No decision is cached or reused. Known denial
returns null; mismatched decisions, missing tenant metadata, invalid inputs,
ambient transactions, provider mismatch, cancellation and unknown failures
are rejected rather than reported as successful work.

The supplied context options and authority evaluator are trusted host
dependencies. This factory does not implement or approve the host's
authorization policy, create a principal or session, select tenants, enroll
exports, read feedback sources or register a worker. Tenant activation and
the existing maintenance and artifact fencing checks remain independent.

Four focused unit regressions exercise fresh acquisitions, denied subsequent
acquisition, mismatched operation/tenant/requester/retry decisions, invalid
inputs, cancellation, unknown failure and provider rejection. A native
PostgreSQL regression composes the real context factory, page runner,
dispatcher and cycle with explicit synthetic authority; it checks denial,
later authorization, actual expiry reconciliation and tenant query isolation
against a persisted foreign request.

Production authority, dedicated database options and deployment topology
require their separate approved composition. No production feature is enabled,
no schema or HTTP contract changes, and no release acceptance is claimed.
