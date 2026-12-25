# Hosted durable export work-page qualification

The existing synthetic Linux/Kestrel fixture enrolls three requests through
real authenticated HTTP endpoints and cancels one. A fixture-only work-page
endpoint resolves an authorized stored anchor using the existing service. It
derives tenant, requester and session from the current caller; it accepts no
posted identity, creates no claims or session, and is not registered by the
production application. An unknown anchor must not process work.

The work-page coordinator uses actual PostgreSQL pending discovery and a
fixture factory creating one independent DI scope per attempt. Each scope
checks the unchanged ambient HTTP caller and uses the resolved tenant plus
the existing source, executor and local claim storage. Each context is distinct
from discovery and other attempts. Scope disposal precedes the next attempt.
The original source continues to revalidate the current persisted session,
membership, capability and fingerprint. The scope factory is a test fixture,
not a production background authority provider.

The test expects two Ready requests with one attempt each, four reservations
per completed request, no change to the cancelled request, no delivery grant,
and an empty repeat page without additional attempts. The fixture response
contains counts only, not continuation or artifact identities. All work is
bounded to the live HTTP request. This verifies the session-bound composition,
not session-independent scheduling or a production endpoint.

No production source, schema, registration, authority or activation changes.
Fresh hosted/native CI is required. RELEASE_NO_GO.
