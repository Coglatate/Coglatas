# Bounded durable export maintenance worker lifecycle

The new maintenance cycle owns an in-memory dispatch continuation for one
explicitly supplied tenant and fixed retry/page policy. Each invocation runs
at most 1–100 dispatch pages. Each page uses the existing dispatcher through
a host-supplied page runner that must authorize the tenant, open a fresh
unit of work and dispose it before returning. Null denotes unavailable
authority, not a successful empty page. No principal or session is created.

Only valid completed pages advance the cursor. The cycle validates scope,
ordering, partial cleanup continuation and full-page continuation. A denied
tenant or an unexpected exception preserves the last acknowledged position;
cancellation does not acknowledge an interrupted page. An already committed
transition is not rolled back by an absent receipt. The next invocation
resumes an unfinished sweep or begins a new sweep after reaching its end.
A process restart begins a fresh sweep; no persisted cursor is introduced.

The Web BackgroundService executes a bounded cycle immediately and delays
for a host-supplied interval (one second to one day) after it completes.
There is no queued catch-up or overlapping timer execution. The stop token
is passed to the cycle and page runner, including any in-flight attempt.
Unexpected exceptions follow the host failure policy rather than being
converted into successful maintenance observations.

Six regressions cover bounded cycles, cursor resumption, unavailable
authority, malformed receipts, invalid policy, non-overlap and hosted-service
cancellation. A concrete production authority/page runner, trusted storage
and deployment/registration remain separate prerequisites. The new service
is not registered in the production composition root. No new route, schema
change, data access authority or release decision.

The cycle also independently validates every supplied reconciliation and
cleanup count against its fixed policy and checks each queue-health partition.
A malformed observation cannot advance the last acknowledged cursor even
when its scope and page shape are valid. The additional regression exercises
malformed counts followed by a successful resume. No committed work is
represented as rolled back by receipt rejection.
