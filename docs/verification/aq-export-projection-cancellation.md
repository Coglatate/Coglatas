# Cancellation-aware canonical export projection

Propagate the caller's actual cancellation token through the shared canonical
CSV projection, fingerprint-only path, and four-format artifact renderer.
Check cancellation before work, at authorized row boundaries (including
after redaction), around attachment completion, and while hashing the
bounded source metadata. A cancelled projection throws cancellation and
never returns partial bytes or a digest as a successful result.

The protected service supplies the existing request/idempotency or stored
source token; the renderer supplies its existing attempt token. The existing
session/authority rechecks, claim ownership, durable retry and recovery
semantics remain unchanged. Cancellation does not undo an earlier committed
claim or delivery audit. Individual synchronous library calls are not
preempted mid-operation; cancellation is cooperative at these boundaries.

Five formatter regressions cover a pre-cancelled call, cancellation at the
first redacted row, no subsequent row redaction, and successful digest/byte
parity with a live token across CSV, JSON, XLSX, PDF and fingerprint-only
paths. Existing hosted lifecycle, lease and cancellation tests remain
required. No route, schema, worker or production activation changes.
Fresh hosted CI is required.
