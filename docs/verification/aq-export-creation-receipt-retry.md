# AQ export creation receipt retry

The protected feedback UI now retains one unconfirmed export creation intent
in component memory. Explicit retry sends the exact original presentation,
mode, column order and idempotency key; it never recomputes columns from a
newer summary or creates a second key while the original intent is retained.
No automatic retry, persistent browser storage or new endpoint is added.

Transport, timeout, throttling, server failures, empty stream completion and
invalid success receipts retain the intent for explicit retry. Empty completion
is converted into an unconfirmed receipt outcome so the busy state is released. A concurrent-modification conflict is
also retryable; other definitive rejections clear the local intent.
Ordinary catch-up discards late callbacks using the existing generation guard,
but keeps an unresolved intent while current export authority remains.
Protected-state clearing, navigation, failed capability retrieval or loss of
the selected export capability discard the intent. Stopping a check is
explicit and does not claim cancellation of an accepted server job.

Localized controls explain that the receipt is unconfirmed and avoid
presenting save or another preparation action while this check is pending.
The server remains authoritative for idempotency, expiry, grants and
authorization. An intent lost through a protected boundary or explicit
abandonment is not recovered by this component.

New Angular tests cover retry across changed summary columns, interrupted
callbacks, protected boundary and capability loss, definitive rejection,
and explicit stop-checking behavior. Additional cases cover empty completion,
missing/blank receipt identity, unknown execution mode, and the distinct retry
rules for ConcurrentModification and IdempotencyConflict. Existing authorized save, cancellation,
grant replay and late-delivery regressions remain in force.
Fresh hosted CI is required; no production activation or authority changes.
