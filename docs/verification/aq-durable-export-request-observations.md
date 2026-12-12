# Explicit request-bound export observations

J93 and J106 require trackable export work and operator-restricted monitoring.
The request runner can now explicitly observe authorized single-attempt and
bounded-page receipts through the existing aggregate outcome counter.

Register the request composition, then a single host-owned singleton
FeedbackExportOperationalMetrics instance, then call
FeedbackExportRequestHosting.AddObservations. A maintenance-only meter does
not implicitly activate request observation. The optional bridge requires
one scoped runner and one singleton meter, rejects competing observers,
and does not add enrollment, a worker, collector or public metrics route.

Observations occur after the isolated attempt scopes have disposed and the
runner's final current-session/anchor check succeeds. Detached requests,
denied anchors, cancelled/unknown executions and failed final authorization
do not publish a receipt. An authorized replay can report no_eligible_work;
an empty page emits no attempt increments. The single-attempt and page paths
share the same seven fixed outcome labels. The observation bridge receives
only counts, with continuation removed, and does not double count a page as
single attempts. No request, actor, tenant, claim, cursor, source or artifact
identity is emitted by the bridge. These are returned observations, not
distinct jobs, delivery evidence or proof of current authorization.

The host owns the meter and its telemetry policy; a recording failure after
committed work propagates rather than claiming rollback. No production
registration, scheduler, authority policy or collector access is enabled.
The synthetic HTTP fixture supplies an independent observation sink to
exercise actual denied and successful requests and their persisted state.
MeterListener tests verify fixed labels and reject unknown outcomes; DI tests
exercise explicit opt-in and competing lifetimes. Fresh hosted CI is required.
