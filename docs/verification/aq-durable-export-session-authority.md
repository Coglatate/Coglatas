# Hosted request-bound export authority regression

Two additional native PostgreSQL scenarios exercise the existing registered
request runner, protected stored-key resolution, and stored grant boundary.

- Queue a detail export through the authenticated HTTP API. Persist a result
  stop before execution. Both exact and bounded-page attempts, status and
  grant issuance must deny the request.
- Queue a detail export and change answer visibility before generation.
  The exact attempt must not claim the stale source. Status must report the
  unavailable projection as revoked, with zero attempts, and grant issuance
  must fail.

Each scenario compares the persisted execution state, version, attempts,
claim, lease and completion token before and after denial, and checks that
no artifact reservation or grant was created. No change to application
authorization, production routing, registration, retention, activation
or deployment policy is introduced. Fresh hosted CI is required.
