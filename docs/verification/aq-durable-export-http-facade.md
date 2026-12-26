# Request-bound durable export HTTP facade

The existing controller now depends optionally on
`FeedbackExportRequestRuntime`, not on the fixture registration class.
The facade retains the existing create, status, grant, download and cancel
implementations. In particular the protected stored-key lookup must succeed
before choosing stored or legacy routing. No public operation, route,
DTO, authorization requirement or response is changed.

The shared request-host registration does not register the HTTP facade or
enrollment. The existing isolated fixture is the only registration path;
it explicitly adds both scoped services after its Test, Linux,
temporary-database and absolute-root guard and rejects duplicate ownership.
Without that registration the controller continues using its original
legacy path.

Registration tests exercise incompatible host shapes, duplicate owners,
and explicit compatible fixture registration. Existing hosted real
PostgreSQL HTTP and session-runner regressions qualify the unchanged
request and authorization behavior. Fresh hosted CI is required.

No production authority policy, startup change, enrollment switch,
maintenance worker, unattended source access or rollout is approved here.
