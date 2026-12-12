# Compatible durable-export creation mode

The HTTP facade registration now requires an explicit creation mode.
Legacy mode uses the existing legacy create path for new requests and has
no enrollment adapter. Durable mode requires exactly one explicit
enrollment adapter. A missing, unexpected or duplicate binding is rejected
rather than silently choosing a different mode. Registration also rejects
an unknown mode and duplicate runtime ownership; the factory rechecks
enrollment cardinality at resolution.

Status, grant, download and cancellation still use the existing
request-bound facade, protected lookup and stored/legacy routing. Legacy
creation mode does not disable processing of previously enrolled requests.
The creation fingerprints remain distinct; replay of a durable key through
legacy creation returns the existing idempotency conflict instead of
creating a second request or claiming a successful replay.

The isolated Test host retains durable creation by default when explicitly
enabled. A new hosted regression selects legacy creation, stages a durable
request through a fixture-only call to the existing protected create
service, and exercises real HTTP creation, status, claim, grant and download.
It checks the conflicting old key, ordinary legacy replay, the null legacy
execution discriminator, and persisted durable-only reservations and grant.
Registration tests cover missing, unexpected and ambiguous bindings and
duplicate runtime registration.

This is inactive compatible-host composition, not a production rollout
switch, a mixed-version safety barrier or approval for session-independent
execution. No default startup, public endpoint, authority policy, worker,
schema or deployment changes. Fresh hosted CI is required.
