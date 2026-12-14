# Workspace admission isolated HTTP transport

Status: **NONCONTROLLER / NO_PRODUCTION_REGISTRATION / RELEASE_NO_GO**.

The combined HTTP qualification candidate builds on the integrated #3045
backend and the exact current QR share candidate #3039. The latter must
not be landed twice; synchronize with the integration branch if it lands
independently first. The new controller is deliberately NonController,
like existing review-only transport. Only an isolated test MVC feature
provider discovers it.

The seven proposed endpoints bind typed inputs to the actual Application
commands/queries and canonical ApiEnvelope. Model-state errors are replaced
with a fixed response; no invalid credential or JSON key is echoed.
The applicant uses a canonical token in POST body only, and query inputs
are refused. Review requires an explicit boolean decision (omission is
not rejection), bounded selections and exact link/request versions.
Composite cursor fields must be supplied together. Manager endpoints
use the existing AdminRateLimitPolicy and applicant endpoints the existing
InviteRateLimitPolicy, provisionally, with their existing limits. The
controller requires authenticated cookies, automatic antiforgery and
no-store responses; the isolated host also exercises the existing
SecurityHeadersMiddleware, CsrfProtectionMiddleware and rate limiter.

Only a committed issuance is explicitly projected into the creation-only
share response, using validated trusted deployment origin independent of
request Host. The QR helper validates origin before issuance; if rendering
or delivery fails after commit, no automatic issue retry is allowed.
There is no raw-token listing or retrieval route.

The new HTTP tests use real loopback Kestrel and cookie/antiforgery
middleware with the previously qualified test-only AppDbContext model,
actual PostgreSQL current account/session/membership facts, command/read
services and required effects. Test login deliberately issues a synthetic
cookie for an existing fixture account/session; independently verified
identity evidence is still synthetic. These tests are not the complete
product authentication/Tenant-resolution/CSRF/error/HTTP inventory,
production migration/RLS, actual browser routing, identity-provider,
or operational qualification. No normal MVC discovery, production
registration, role or policy activation, or deployment is permitted.

## Integration CI repair

Integrated head bfbaa43d1ee998016ec81b42fe0340769883a8d5 recorded two
HTTP 500 regressions in PR CI 49257105989. The API-only MVC fixture uses
AddControllers; the framework's view-oriented automatic antiforgery
filter requires additional MVC ViewFeatures services. The repair replaces
that dependency with an explicit IAntiforgery authorization filter that
enforces all unsafe requests and returns a fixed canonical CSRF error.
The independent global middleware remains in place. A new provider-backed
HTTP test exercises endpoint enforcement even with global middleware
disabled in the isolated fixture, and finite exception-type-only
diagnostics support diagnosis of any residual HTTP host failures.
Two InspectCode findings identified in the SARIF report are repaired
without reducing assertions. The diagnosis and repair require fresh CI;
the previous 500 responses did not establish the underlying exception.

The Actor Replacement run failed at ADMISSION, before browser execution.
Its producer is the prospective merge of integration with Main, whose
tree differs from the reviewed integration head. The existing frozen
source/tree/provenance requirement remains unchanged. Requalification
should use a feature PR against the current integration base, with
matching producer and reviewed-head trees. This does not establish that
the prospective Main tree is qualified.
