# Legacy and stored export coexistence regression

The compatible authenticated HTTP composition must continue serving existing
legacy exports while distinguishing initialized durable requests. The
disposable Test host creates a legacy request through a fixture-only call
to the existing legacy create service, and a durable request through the
normal protected HTTP create operation. It then exercises real status,
grant, cancel and download routes against both records.

The legacy request must retain its null execution discriminator and attempt
count. Exact durable execution and cancellation must reject the legacy
record. The durable request must reach Ready through the real session-bound
attempt; early issuance is denied. Both modes must deliver their own
CSV/JSON/XLSX/PDF representations, reject the other mode's grant in each
format, and persist exactly one grant in each corresponding store and four
reservations exclusively for the durable request.

This verifies coexistence within a compatible binary and one isolated
migrated PostgreSQL database. It is not approval for mixed old/new binaries,
production enrollment, binary rollback or deployment. No production route,
registration, authorization policy, schema or rollout switch is changed.
Fresh hosted CI is required.
