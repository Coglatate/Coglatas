# Inactive durable export retired-claim discovery

The existing cleanup boundary can reconcile a known claim, but a restarted
maintenance process must first discover retained claim reservations. The
new scoped selector returns distinct request/claim identities in pages of
at most 100, ordered by request ID and claim token. It joins the current
request on tenant, requester and request identity, requires an active tenant
and initialized execution, and excludes the current claim and the completed
claim of a Ready checkpoint. Neither lease expiry nor request expiry alone
permits deletion.

The exclusive continuation carries the same tenant/requester scope. A page is
not a snapshot across calls: a concurrent retirement behind the continuation
can be picked up by a later sweep. No cleanup-success watermark is persisted;
the existing metadata and seal/delete replay behavior remain authoritative.
Candidate discovery does not establish authorization, claim retirement proof,
or permission to access storage. Each candidate still requires an authorized
caller and the existing locked cleanup inventory before any seal/delete action.

No production service registration, scheduler, migration, retention policy,
cross-tenant polling, or storage operation is introduced. Database execution
and query performance are not established by source inspection. The native
regression must demonstrate pagination, duplicate elimination, active and
Ready protection, persisted terminal transitions, scope and cursor rejection,
and retained reservation counts. RELEASE_NO_GO remains in force.
