# Follow-on decisions for #3867

Design proposals only. Names below are proposed relative routes. No routes, authentication mechanisms, provider permissions or grants are admitted. Use the current authenticated tenant, a server-resolved actor, redacted error envelopes, a request identity on commands and version preconditions on changes. Preserve indistinguishable hidden targets. Commit audit and invalidation with writes. Never accept actor roles from these bodies.

| Issue | Boundary and reuse | Proposed contract and UI | Decision before implementation |
| --- | --- | --- | --- |
| #3875 | AuthService, database session cookie validation and password change invalidation. Keep membership distinct from credentials. | GET me/sessions returns opaque id, last use UTC, current flag and coarse device label. POST me/sessions/{id}/revoke refreshes the list and ends affected subscriptions. | Absolute and idle limits, device trust, administrator visibility and step-up. |
| #3876 | Evaluate ASP.NET Core OpenIdConnect at the Web sign-in boundary. Resolve issuer and subject to an internal user, then use local membership and sessions. | POST federation/start with provider alias and validated local return path. Callback reports linked, pending or denied. Show provider choice and explicit linking confirmation. | Trusted issuers per tenant, linking proof, logout, recovery and key rollover. No automatic email linking. |
| #3877 | Separate workload principal from interactive sessions under #1151 and #604. Evaluate framework JWT bearer validation for explicitly admitted issuers. | GET workloads/{id}/credentials lists key id, last use and expiry only. POST rotations returns a receipt. Show overlap deadline and disable old key after confirmed cutover. | Credential custody, proof, audience, maximum overlap and emergency stop. |
| #3878 | Coordinate #3854. Connector owns upstream entitlements. Application requires both current local and upstream access. | GET sources/{id}/authority returns availability and last verified time to operators. Mark stale results unavailable and purge cached payload on revocation. | Source-specific offline limits, reconciliation and evidence retention. |
| #3879 | Extend CapabilityGrantService only through approved issuance rules. | POST access-requests accepts subject, capability, scope, expiry and justification. POST {id}/review requires version and outcome. Recheck reviewer and recipient on apply. Show other access paths separately. | Separation of duties, eligible scopes, delegation depth and emergency overrides. |
| #3880 | Application evaluator owns trusted context. No user-authored expressions. | POST policy-previews accepts a version and synthetic fixture identifier. Display redacted difference, incomplete explanation and unavailable input states. | Deny precedence, policy review, missing attributes and activation authority. |
| #3881 | Dedicated provisioning adapter maps external ids, without granting application permissions. Evaluate SCIM schema libraries before selecting a server. | Proposed SCIM Users and Groups endpoints with versioned PATCH, pagination and idempotent reconciliation. Show unmatched identities and suspension preview. | Source priority, deprovisioning grace, reactivation proof and group mapping. |
| #3882 | Reuse scoped grant queries and independently authorized audit projection. | GET reviews/{id}/items with opaque cursor and safe reasons. POST decisions with assignment version. Show changed assignments for renewed review. | Reviewer independence, retention, escalation and privileged exceptions. |

## Policy screen

Use the same admission test for Cedar and OPA. A separate policy owner must need independently versioned decisions across services. No approved requirement here establishes that owner. Cedar would require maintaining entity schemas, trusted attributes and a mapping from policy decisions to domain failures. OPA would require input documents, policy bundles, a distribution and rollback channel and a defined contract for undefined results. Neither option supplies a shared commit with the domain database.

| Synthetic question | Existing boundary or missing decision |
| --- | --- |
| Can a reviewer export classified metadata? | Separate sensitive-view and export checks plus field projection. Export does not imply sensitive view. |
| Can an external reader open cached content when upstream is unavailable? | #3878 requires a source freshness decision. Withhold content in the proposed trial. |
| Can temporary authority survive expiry through an independent role? | The existing fixed-clock corpus exercises alternative paths. Preserve the role unless a separate approved deny applies. |
| Does a device condition or organizational deny override a tenant role? | #3880 requires owner-approved precedence, trusted attribute sources and incomplete-context behavior before a differential oracle exists. |

Defer executable policy pilots until an approved condition cannot be expressed clearly at those boundaries. Neither engine was executed or dependency-qualified.
