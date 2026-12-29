# CK-02 / CK-03 • proposed decisions

Scope is product bfb5a9897da16db04795b6c7b6684aa413d977d6.
LANDED means source present. Operation traces below are static inferences.
The engineering instructions defer to private requirements. The current
README does not supply the claimed spec link. The private default revision
was checked separately. Do not redistribute it. Resolve requirements and
approval status with owners before changing any product behavior.

## ADR 1 • leave the Kernel empty

Expose no new public types, project, package or runtime registration.
There is no measured case for multiple Kernel packages. A candidate needs
two independently maintained consumers with identical invariant, failure,
serialization and lifecycle semantics, an accountable owner, stable usage,
versioned examples, parity and negative tests, and demonstrated benefit
over the BCL. Allow BCL only. Reject references to features, policy and
claims resolution, EF/providers, storage, transport, host wiring, UI,
exporters, messaging, scheduling and engine binaries. No exceptions proposed.
If approved later, use one SemVer surface, additive compatible minors,
reviewed major for removal or behavioral break and consumer migration tests.

| Candidate and source consumers | Decision and evidence needed |
| --- | --- |
| Guid IDs in WorkspaceService and ProjectActivationService | STANDARD_LIBRARY. Same representation, different empty and scope checks. Keep validated wrappers local. A package would freeze conversions. Test empty, foreign and round-trip values. |
| Result and Result<T> in Workspace and Forms | MODULE_LOCAL to Application.Common. Success, legacy strings and structured details coexist. No BCL equivalent with the same policy. Moving now freezes error interpretation. Verify exact success and failure projections. |
| ApplicationErrorDetail in Project activation and Forms | CONTRACT_ONLY. RetryAfterSeconds and Target have wire implications. Retain adapters and snapshot omission/null/populated behavior before considering a package. |
| Domain.Common entity bases and tenant markers | MODULE_LOCAL. Workspace and Project share persistence conventions, not a universal aggregate lifecycle. Keep soft deletion and stamping tests with EF. |
| ICurrentUser and ICurrentTenant in activation and capability grants | PLATFORM. Depends on authenticated host state and authority freshness. Reject portable cached decisions. Test revocation, tenant switch and anonymous requests. |
| Correlation | STANDARD_LIBRARY Activity and explicit transport IDs where applicable. No two verified consumers requiring a custom invariant. Check async propagation and redaction before sharing a wrapper. |
| Project activation version and Forms ExpectedVersionNo | MODULE_LOCAL. Integer storage does not make activation format and optimistic concurrency interchangeable. Verify stale and duplicate requests. |
| Outbox notifications and Project invalidation | CONTRACT_ONLY per event. Delivery, redaction and replay differ. Keep persistence and retry infrastructure external to the payload. Test unknown fields, duplication and ordering. |
| Module registration | REJECTED for Kernel. Host DI and the preview CLI have different startup requirements. A new package would lock lifecycle order. Test host resolution and independent CLI startup. |

## Bounded contexts and integration policy

The expanded inventory is the context map. Allowed lists are **proposed
public consumption**. Other directions require review. An empty list
allows no new cross-context dependencies. Observed dependencies do not
authorize access. For example Project → Task through a staging contract is
reviewable within activation. Task → Project's EF store is forbidden even
when a public direction exists. Keep host composition separate from consumer
imports. No direct EF access from UI or business services. Private repository
implementations, tracked entities and scope evaluators stay behind ports.
Treat aggregate entity files as mixed ownership. Join stewardship.json by
entity for keys, tables and FK disposition.

Use synchronous in-process commands for atomic mutations, query projections
for scoped lists, and postcommit invalidation hints only where authoritative
refetch is safe. Preserve current failure envelopes and 403/404 concealment.
For every mutation reauthorize the current actor on the scoped resource,
retain transaction ownership, fail without partial effects, require explicit
retry semantics and version contracts separately from release cadence.
A retry key cannot substitute for current authorization. Unknown idempotency
means no automatic replay. Do not generate business APIs from table structure.
Use OpenAPI for HTTP and versioned language-neutral inputs through the
ProjectIDE adapter. No measured need for another binary protocol.
#3865 and #3866 remain EXPERIMENTAL. Neither Kiota nor another generator
is selected. Check missing vs explicit null vs populated, integer precision,
error envelopes and security metadata before SDK adoption.

### Representative traces

Use the controller and service names as source locators under src.
Keep #3869 and advisory #3895 as the binding workstream. The checks here
do not assign new capabilities or establish operation-registry coverage.

| Entry and command/query | Decision and scope | Storage, effects and failure boundary |
| --- | --- | --- |
| WorkspacesController POST /api/workspaces → WorkspaceService.CreateAsync | current user, CanCreateWorkspace in current tenant | create idempotency coordinator, Workspace and initial membership. Denial before write. Test duplicate and rollback of audit with claim. |
| WorkspaceProjectsController → CanonicalProjectCreateService.CreateAsync | active Workspace, governance and role/parent scope | Project, initial membership, audit and authority publication in create coordinator. Replay must not bypass denial. Distinguish ProjectsController legacy POST. #3892 proposed late checks. |
| ProjectActivationController POST /api/projects/{id}/activate → IProjectActivationService.ActivateAsync | authenticated tenant, persisted user and tenant membership, Project and Workspace, Workspace membership and CanManageProject at ProjectActivationService.cs:127 | ProjectActivationUnitOfWork.cs:30 begins Serializable. Stage General membership and workflow, transition version, audit and invalidation. Unsuccessful staging or save rolls back and clears. Stable snapshot leaves revocation ordering unresolved. |
| ProjectTaskCreateController POST /api/projects/{id}/tasks/create → CanonicalTaskCreateService, TaskCommandService for changes | Project and Task authorization and assignee scope | create coordinator and task data. Preserve constraint conflicts and audit. Verify mutation-specific invalidation and rollback separately. |
| CapabilityGrantsController POST revoke → CapabilityGrantService.RevokeAsync | ResolveManagerAsync and CanManageTenantAsync, current tenant | grant and audit via unit of work. No cross-session cache freshness inference. Check replay and denial after revocation. |
| GroupsController DELETE /api/groups/{id}/members/{user} → GroupService.RemoveMemberAsync | CanManageGroup and current membership | remove through repository then save. Preserve group failure and audit paths. #3897 propagation pending. Do not assume synchronous eviction. |
| AqSurveyManagementController PUT /api/v1/core/forms/{id}/workspace-publication → PublishWorkspaceSurveyAsync | AqProtectedEndpoint, Authorize, RequireWorkspacePublicationAuthorityAsync plus current creator, matching FormVersion and ExpectedVersionNo | AqWorkspaceSurveyPublishing.cs:35 WriteAsync, optional reviewed header replacement and flush, publication and audits in serializable AqSurveyManagementRepository.cs:498. Foreign author concealed, stale revision conflict, failure before commit must not leak header or audit. No external event assumed. Retain #3234 evidence controls. |
| DbNotificationService.StageTaskByLogicalKeyAsync | caller supplies recipient and scope, open must reauthorize | lookup logical key, state and notification staged with reference-only outbox. Caller owns save and rollback. Duplicate delivery requires current access. |
| FilesController GET /api/files/{id}/download → FileService.DownloadFileObjectAsync | resolve attachment then DownloadAsync with owner scope | missing attachment fails. Bytes cross storage boundary. Reads cannot be recalled. Preserve access and audit, no automatic grant replay. |
| tools/projectide-preview/preview.py → pinned integration execute.py | trusted local operator only, no product IAM binding | local source, external engines and static report or diagnostics. No product database transaction or approved execution service. |
| Activation → IAuditLogger.LogAsync → DbAuditLogger | authenticated actor and scoped Project supplied by command | stage audit_logs with owning unit of work. Save failure must roll back success record. Query access remains separate. |

Keep Group with admission, Task with workflow and Project with activation
until continuous authority and rollback are proven. Treat storage as a
Files port, reporting as multiple scoped projections, approval as workflow
policy and observability as host responsibility. Scheduling and simulation
are external engine concerns, not additional landed product services.
The registry groups capabilities for discovery. It is not an IAM registry.
