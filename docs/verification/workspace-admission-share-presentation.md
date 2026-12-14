# Workspace admission share presentation candidate

Status: **UNROUTED / NO_ISSUANCE_OR_RUNTIME_APPROVAL**.

This independent workstream adds an unrouted Angular presentation for bounded
manual-admission link settings and an explicitly supplied issuance response,
plus a Web QR artifact factory using the existing QR generator. The proposed
fragment route is not yet registered. The QR is encoded from exactly the
same URL returned in the artifact. No external QR service or third-party
network call is used.

The provisional settings are 1–500 requests, 1–30 whole days and ordinary
Member with manual review. The parent must supply current workspace and
authority, actual issuance transport, a matching server response, and
invalidation on authorization change, actor/tenant/session replacement
or navigation. Local display also clears on expiry with a bounded timer and
checks current expiry again before copying. The component does not issue any credential itself. It rejects
wrong-scope/origin and malformed response shapes; the server remains
authoritative and must bind the artifact to committed issuance. It does not
decode the PNG to establish equality independently.

The Web factory accepts only a trusted deployment-configured origin and a
canonical credential after durable issuance. The fragment keeps the credential
out of the initial HTTP URL request. The future landing page must consume and
remove the fragment, prevent analytics/logging/third-party disclosure and use
the qualified no-store POST. Never persist raw credentials or display them in
list responses. The share artifact is not a general QR endpoint. Production
origin, route, token namespace, lifetime and response contract must be reviewed
jointly with the Application and persistence workstreams before wiring.

No route, endpoint, actual issuance, membership, database change, policy
activation or deployment is included. The synthetic presentation and renderer
tests require fresh hosted execution.

## Integration alignment

The applicant/reviewer presentation is already landed through #3040. The
share component now requires the same parent-owned non-secret actor/session
generation on both the draft and the issued response. An old actor's response
cannot be redisplayed simply because the Workspace ID is unchanged. All new
fixed visible text and QR alternative text use the existing English/Japanese
translation service; dates and counts use its locale formatters. The original
issued URL is never translated. Two new regression cases cover actor
replacement and a live locale change. Runtime transport and issuance
provenance remain the responsibility of the future parent; no registration.
