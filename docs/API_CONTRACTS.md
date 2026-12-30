# API Contracts

This document is the active API convention guide. For endpoint examples, use `docs/API_SMOKE_TESTS.http`.

Implementation note: this document describes the intended contract. The current controllers do not consistently follow one error shape or HTTP status mapping. Global exceptions return `ErrorResponse(Code, Message, TraceId)`, while many controller failures return `{ "error": "..." }` and map authorization/not-found failures to `400`. TASK-V1-PR06 adds a narrow safe envelope for Gantt routes. WPC-01 now does the same for Workspace capabilities/create, their authentication/model-binding/CSRF/exception boundary, Project activation-transition conflicts, disabled legacy Project create, and masked Project detail. Neither change resolves the repository-wide mismatch. Track that broader mismatch in `docs/KNOWN_ISSUES.md`; exact controller/service findings are in `docs/BACKEND_LOGIC_AUDIT.md`.

## Transport request-line limit

Kestrel rejects oversized request lines before routing, authentication, or
application middleware. The default limit is 8,192 bytes. HTTP 414 (URI Too Long)
can therefore occur on any API operation, including authenticated routes, with
an empty body and no application JSON error envelope. The generated OpenAPI
contract documents this transport response without promising JSON content.
Clients must handle an empty 414 response. This does not change the server limit
or relax validation, authentication, or authorization.

## Announcement HTTP failures

The `/api/announcements` endpoints preserve the existing `{ "error": "..." }`
body while returning 401 for authentication failures, 403 for explicit permission
denials (including publication audience authorization), and 404 for the existing
redacted "Announcement not found." result. Missing and hidden resources remain
indistinguishable. Input validation and unclassified failures retain 400; success
responses are unchanged. Clients must accept these status codes instead of
assuming every application failure is 400. The draft workflow below retains its
separate error mapping.

## File upload form contracts

Artifact-version and attachment uploads require `multipart/form-data` and a
`File` part. Missing files remain invalid (400); unsupported media types return
415. Artifact endpoints retain their error text while returning 404 for the
existing redacted missing artifact/version/project result and 403 for an
explicit artifact-creation permission denial.

## #378 durable announcement draft delivery

The Announcement editor’s production create path uses the durable
`/api/announcement-drafts` workflow. These routes retain the legacy
announcement controller’s redacted error style, so callers must not render
raw `error` text. Missing, cross-Tenant, other-author, or currently revoked
drafts are deliberately indistinguishable from not found.

| Route | Request | Success |
| --- | --- | --- |
| `POST /api/announcement-drafts` | exact target/content plus required `Idempotency-Key` | 201 Draft response |
| `PUT /api/announcement-drafts/{draftId}` | `expectedVersion`, target/content | 200 Draft response |
| `POST /api/announcement-drafts/{draftId}/publish` | `expectedVersion` plus required `Idempotency-Key` | 200 **Scheduled** response due immediately |
| `POST /api/announcement-drafts/{draftId}/schedule` | `expectedVersion`, local wall-clock time, IANA zone, optional valid overlap offset, and `Idempotency-Key` | 200 Scheduled response |
| `GET /api/announcement-drafts` / `/{draftId}` | none | current authorized author’s Draft/Scheduled/Published response |

The accepted lifecycle is `Draft -> Scheduled -> Published`. In particular,
the publish route does not return an Announcement or claim delivery has
completed. The due worker creates the Announcement after it reauthorizes the
persisted selected target. Idempotency is Tenant/actor/operation scoped;
unchanged lost-response replay reconciles one logical draft or transition,
while payload/key mismatch and version conflicts return 409.

## WPC-02B canonical Workspace creation

WPC-01 established the retry-safe transaction and error boundary. WPC-02B
completed the production contract with delegated capability evaluation and a
canonical Conversation-backed `WorkspaceGeneral` initializer. Workspace
creation is therefore live; it is not a test-only or unavailable route.

`GET /api/workspaces/capabilities` returns the backend-owned current-Tenant
projection through the canonical success envelope:

```json
{
  "requestId": "...",
  "data": { "canCreate": true },
  "warnings": []
}
```

The value combines current create authority with required-initialization
availability. Authority requires an active current-Tenant Owner/Admin
membership or a current active Tenant-scoped `workspace.create` grant.
Ordinary Tenant membership and Platform/SystemAdmin alone do not grant the
command. A missing initializer still fails closed with `canCreate=false`.

`POST /api/workspaces` requires an `Idempotency-Key` containing 8–128
printable ASCII characters and keeps the approved minimal body:

```json
{
  "name": "Workspace name",
  "description": null,
  "icon": null
}
```

Only `name` is required in the JSON body. `description` and `icon` may be
omitted or explicitly null; the service normalizes both as optional metadata.
The generated OpenAPI contract preserves these nullable string types and marks
only `name` required. This describes existing request processing; it does not
change validation, authorization, idempotency, or persistence.

The authenticated actor and current Tenant are server-owned scope. A successful
command commits one relational transaction containing the idempotency claim,
active Workspace, active creator Owner membership, canonical
`WorkspaceGeneral` Conversation with public-within-scope visibility and
creator participation,
`WorkspaceCreated` audit, and authorization Outbox events. Initialization or
Outbox staging failure returns `DependencyUnavailable` without committing a
partial resource. Replaying the same normalized request with the same scoped
identity reconciles one logical resource; another actor/Tenant cannot recover
it, current membership is rechecked, and reuse for another payload is HTTP 409.
The generated Workspace-create OpenAPI contract includes the canonical error
envelope for HTTP 409 conflicts and HTTP 503 dependency failures.

Workspace-create failures use the full WPC error envelope. Exact cases include
`MalformedJson`, `ValidationFailed`, `MissingIdempotencyKey`,
`InvalidIdempotencyKey`, `AuthenticationRequired`, `CapabilityDenied`,
`CsrfRejected`, masked `NotFound`, `IdempotencyConflict`,
`UnsupportedMediaType`, `DependencyUnavailable`, and `UnexpectedServerError`.
Changed activation, recovery, and archive-read-only conflicts add 409
`InvalidStateTransition`. Every invalid Project lifecycle transition produced
by `ProjectService.UpdateAsync` returns that typed HTTP 409 with target
`body.status` and the fixed safe public message. Restore and read-only
conflicts retain their approved Project-targeted equivalents. WPC successes
carry `requestId`, `data`, and `warnings`; errors carry `requestId`,
`error.code`, `error.message`, `error.target`, `error.details`,
`error.redactionApplied`, `traceId`, and `status`.

Activity-based public `traceId` values are opaque strings using `trace-v1:`
followed by UTF-8/Base64URL groups of at most eight characters separated by
periods. This lossless representation prevents an opaque numeric trace segment
from resembling a personal number. To correlate with the original internal log
ID, remove the prefix and periods, Base64URL-decode, then UTF-8-decode. Trace,
span, flags and fallback ID bytes are preserved; internal Activity/log identities
are unchanged. Canonical errors and MVC ProblemDetails use this representation.
Native server `requestId` and compatibility ErrorResponse IDs retain their
existing representation. This adjustment does not redact response data or
change PII scanner rules, severity, authorization, or tenant boundaries.

Project responses preserve nullable `groupId` and expose `versionNo`.
`POST /api/projects` is a deprecated compatibility route and now always
returns 503 without mutation because its body-owned Workspace scope, legacy
authority, required Group, missing Visibility, and missing idempotency cannot
safely approximate the canonical command.
WPC-02C and WPC-02D subsequently implemented
`POST /api/workspaces/{workspaceId}/projects` and
`POST /api/projects/{projectId}/activate`. The deprecated unscoped
`POST /api/projects` route remains disabled and must not be used as a fallback.
Generic `Planning -> Active`, `Suspended -> Planning`, and
`Suspended -> Active` return 409 `InvalidStateTransition`. `Planning -> Suspended`,
`Suspended -> Archived`, `Active -> Review`, and `Review -> Active` remain
valid. Same-state metadata-only Active or Suspended updates remain valid, and
no generic mutation introduces another route to Active. Archived/Deleted
restore cannot safely select a prior lifecycle state, so an otherwise-authorized
request returns the same typed 409 without lifecycle/deletion mutation,
success audit, invalidation, or save. Archived/Deleted Projects are read-only
through the generic update path, and the ordinary archive path cannot produce
a second success side effect; an otherwise-authorized explicit Project manager
receives typed 409 on repetition. Planning/Suspended discovery and subordinate
resources require explicit Project membership.

For non-Archived rows, Project list and Project-derived Search share the
current Project detail read predicate. It covers Project, Task, Artifact,
ActivityLog, Comment, and project-bound Message results. A grouped operational Project therefore remains
hidden from an ordinary Workspace member outside its Project and Group, while
explicit Project members, Group members, Workspace Owner/Admin actors, ordinary
members viewing ungrouped operational Projects, and current-policy
SystemAdmins retain their existing access. SystemAdmin is not a global bypass.
Planning/Suspended still require Project membership. Non-deleted Archived
history is list-only for an active Workspace member who is also an explicit
Project member; it remains hidden from detail, Search, and subordinate reads,
while Deleted rows remain hidden. Project-bound Conversation detail, list totals, unread/update polling,
and Message Search use the same depth-bounded recursive Thread read boundary.
Missing ancestor identity, inconsistent Workspace/Project/root scope, a cycle,
or more than 32 Thread edges fails closed before protected content or count
metadata is returned. Send, moderate, and Thread-create authorization first
requires that structural read boundary; Thread creation cannot persist a child
outside it. On PostgreSQL, matching Messages are constrained by that
authoritative recursive readable-Conversation ID query before deterministic
`CreatedAt DESC, Id ASC` ordering and the final result bound. Tenant, membership,
Workspace/Project/root consistency, cycle rejection, Project visibility, and
the 32-level ceiling remain inside the shared relation. Non-PostgreSQL
providers retain the bounded fail-closed fallback. WPC-02A persists canonical
Project Visibility and activation provenance while leaving migrated legacy
rows explicitly unclassified. WPC-02C owns Workspace-scoped create authority
and idempotency; WPC-02D owns canonical `ProjectGeneral` provisioning and
activation-time Task workflow mapping. Clients must use those canonical
commands; the deprecated unscoped Project-create route remains disabled.

Issue #409 adds `GET
/api/workspaces/{workspaceId}/projects/create-options`. Its WPC success
envelope data is `workspaceId`, `canCreateUngrouped`, `allowedVisibilities`,
and `groups`, where each Group option contains only `id` and `name`. A current
Workspace member with no available create scope receives a valid 200 with
`canCreateUngrouped=false` and empty arrays. The response never exposes Groups
where the actor cannot create. The dashboard separately appends
`canOpenProjectCreate`; `canCreateProject` remains the ungrouped Quick Create
capability.

`ProjectListQuery` appends optional `workspaceId`, and the repository applies
that filter inside the current authorized Project read scope before paging.
`ProjectResponse.uiPermissions` appends `canActivate`. The full Angular create
flow accepts only the strict 201 canonical response, confirms the created
Project with an authoritative GET, and treats later opening failure as
GET/navigation-only recovery. The Draft Overview performs no operational
subresource reads. Activation sends only `{ "expectedVersion": versionNo }`,
accepts only the strict HTTP 200 WPC envelope with the matching `projectId`,
and refetches Project state before exposing operational views.

## General Rules

- REST APIs are the source of truth for the bundled frontend.
- Controllers stay thin and call Application services.
- APIs return DTOs, never EF entities.
- Request DTOs must not expose server-managed fields unless the use case explicitly requires them.
- Use async I/O for database and file operations.
- Keep broad list APIs paginated, filtered, or otherwise bounded.
- Avoid leaking whether records exist across tenant/resource boundaries.

## Request Conventions

- Use JSON request bodies for create/update commands.
- Use route IDs for target resources.
- Use query parameters for paging, search text, filters, and sorting.
- Use server-side current tenant context; do not accept `TenantId` from normal tenant endpoint bodies.
- Use generated storage keys and server-managed ownership for uploads.

## Response Conventions

- Return response DTOs shaped for the current use case.
- Keep response fields explicit; do not expose hashes, raw tokens, secrets, storage credentials, internal file paths, or EF navigation graphs.
- Return raw API token values only once during token creation.
- Include compact metadata where useful, such as IDs, display names, status, timestamps, and current user's role/permissions.

## Errors

Target the shared error response shape from `src/Coglatas.Web/Models/ErrorResponse.cs`. Existing endpoints still need migration to this contract.

Error responses should include:

- safe message
- trace ID or correlation ID when available
- validation details for bad input when safe

Production errors must not expose stack traces, connection strings, SQL, secrets, file paths, raw request bodies, or internal exception details.

## Validation

Validate input before executing use cases:

- Required fields and length limits.
- Enum/status values.
- Date/time ordering.
- Paging bounds.
- File size, extension, and MIME type.
- Feature flag availability.
- Quota availability.

Current implementation gaps include inconsistent enum and GUID validation, missing persistence-length checks, malformed JSON escaping as server errors, nullable collection assumptions, and query date ranges that are not always validated. See `docs/BACKEND_LOGIC_AUDIT.md`.

Use Application-level validation for rules that need database state or authorization context.

## Authorization Expectations

- Authenticate protected endpoints.
- Enforce tenant access before resource access.
- Enforce resource authorization in Application services.
- Platform APIs live under `/api/platform/*` and require PlatformAdmin.
- Tenant administration APIs apply only to the current tenant.
- File download endpoints must authorize before returning bytes or storage redirects.
- Search, notifications, audit logs, exports, integrations, webhooks, and API tokens must be tenant-scoped.

## Pagination And Filtering

Use `PagedResponse<T>` for potentially large result sets.

List APIs should define:

- page number or cursor
- page size with a maximum
- allowed sort fields
- allowed filters
- tenant/resource scope

Never return unbounded tables to the browser UI.

## Message notification preference scopes

The private current-user routes are:

- `GET /api/me/message-notification-preferences`
- `PATCH /api/me/message-notification-preferences`

They require cookie authentication and an active membership in the current
Tenant. The Tenant and user are derived server-side; neither is accepted from
the request body. Missing, inactive, cross-Tenant, and platform scope fail with
the same generic unavailable response.

GET and a successful PATCH return:

```json
{
  "messageNotificationsEnabled": true
}
```

PATCH accepts the same Boolean field. This switch controls Message notification
row creation for all conversations in the current Tenant, including mentions.
Each conversation's existing `isMuted` participant state is evaluated
independently and can suppress that conversation even when the global value is
enabled. Neither preference suppresses Message persistence, unread state, or
realtime conversation activity.

The browser-only unread-badge display setting is not part of this API. It is
namespaced by Tenant and user in local storage and has no authorization or
delivery effect.

## Issue #355 Conversation inbox views

`GET /api/conversations` remains paginated and accepts `page`, `pageSize`, and
one `view` value: `All`, `Unread`, `Mentions`, or `Later`. Its additive response
keeps `items`, `page`, `pageSize`, and `totalCount`, and adds the selected
string `view` plus exact Conversation counts:

```json
{
  "items": [],
  "page": 1,
  "pageSize": 20,
  "totalCount": 0,
  "view": "All",
  "counts": {
    "all": 0,
    "unread": 0,
    "mentions": 0,
    "later": 0
  }
}
```

Every item and count is evaluated from the current user's authoritative,
depth-bounded readable-Conversation relation before filtering or paging. A
nonparticipant contributes no row, title, last Message, count, or state bit.
The four counts count Conversations, not Messages:

- `Unread` means at least one non-deleted Message from another author is after
  the current user's server read cursor.
- `Mentions` means an unread recipient-owned Mention Notification currently
  resolves to a non-deleted Message in that readable Conversation.
- `Later` is the current active participant's private `isLater` Boolean.
- `All` is the complete currently readable Conversation count.

`PATCH /api/conversations/{conversationId}/state` accepts additive nullable
`isLater`. Only the current active participant's row can be read or changed.
Changing `isLater` does not change `ReadState`, `lastReadMessageId`, unread
counts, Mention Notification state, another participant's state, or Message
delivery. The successful state and list item responses include `isLater`.
Existing rows default to `false`; no prior read, mute, or archive value is
reclassified.

This `isLater` value defers an entire Conversation in the inbox. It is not a
saved-Message or reminder contract: it carries no Message ID, completion state,
due time, or notification schedule. Issue #368 owns those distinct per-Message
follow-up semantics and must not infer them from `ConversationMember.IsLater`.

## Issue #368 saved Message follow-ups

The current participant owns these private routes:

- `GET /api/me/message-follow-ups?page=1&pageSize=20`
- `PUT /api/me/message-follow-ups/{messageId}`
- `DELETE /api/me/message-follow-ups/{messageId}`

PUT and DELETE are idempotent after the Message is reauthorized through its
current readable Conversation. PUT returns `isSaved: true` and the saved UTC
timestamp; DELETE returns `isSaved: false`. A missing, deleted, cross-Tenant,
nonparticipant, removed, or otherwise unreadable Message is the same generic
failure and reveals neither whether a private marker exists nor target data.

GET returns a normal paged response. Each row contains the Message and
Conversation IDs needed for navigation, Workspace ID, Conversation type and
safe title, optional `threadRootMessageId`, current authorized author display
name/body, Message creation time, and saved time. Current Conversation
readability is applied before count, ordering, and paging. Deleted or revoked
rows contribute neither an item nor `totalCount`.

`GET /api/conversations/{conversationId}/messages` accepts additive
`anchorMessageId`. After the existing Conversation boundary, the target must
be a current non-deleted Message in that exact Conversation. The response
includes the target timeline Message plus recent context even when it is older
than the default page; for a thread reply the timeline anchor is its root and
the client opens `GET /api/messages/{rootMessageId}/thread` with
`anchorReplyMessageId={savedReplyId}`. That optional reply anchor must be a
current non-deleted reply in the same Conversation whose exact
`threadRootMessageId` is the route root. A valid anchor is returned with the
latest 99 other replies, preserving the 100-row bound even when the selected
reply is older than the ordinary latest window. Deleted, missing,
cross-Conversation, mismatched-root, and cross-Tenant anchors all return the
same generic thread-not-found failure without counts or target metadata.
Anchor loading, save, and complete never update read state.

No reminder field or endpoint exists. Adding a reminder requires a separate
scheduler, delivery, timezone, retry, and cancellation contract; clients must
not infer one from `savedAt`.

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:4cb2503ac86b2b172ad964a982b1e23ad8390a539ab192fd7eedf3266991260c -->

## User search

`GET /api/search` matches User results by display name only, including when
`type=All`. Email addresses are neither search terms for User results nor
returned as User snippets. Workspace member management routes continue to
require workspace visibility and member management authority to return email.

## Issue #367 advanced Message filters

<!-- /coderabbit-ai-generated:v1 -->

`GET /api/search` accepts additive Message-only fields when `type=Message`:
`authorUserId`, `fromDate`, exclusive `toDateExclusive`, `messageRead` (`All`,
`Read`, or `Unread`), and `messageAttachment` (`All`, `With`, or `Without`). A
text query is optional when any filter is active. `toDateExclusive` cannot be
combined with legacy inclusive `toDate`, and invalid UUID, enum, or date query
binding returns fixed `SearchRequestInvalid` HTTP 400 without reflecting input.

Search date bounds (`fromDate`, inclusive `toDate`, and exclusive
`toDateExclusive`) accept valid DateTimeOffset values with UTC offsets. The
service normalizes them to UTC before PostgreSQL queries, preserving the same
instants and the inclusive/exclusive boundary behavior. Model binding and
existing range validation remain unchanged.

`GET /api/search/message-authors` accepts either a trimmed `q` of 2 to 120
characters with `limit` capped at 20, or `selectedUserId` with `limit=1` for
validated route replay. It returns only `{ userId, displayName }` and no count,
email, role, lifecycle, Conversation identity, or Message content. Missing,
cross-Tenant, and unauthorized selected IDs all return the same empty success
projection.

All facets compose before ordering/limiting with the current user's recursive
readable-Conversation relation and exact Message/Conversation Tenant and
Workspace consistency. Read coverage uses an exact same-scope cursor Message
and `(CreatedAt, Id)` ordering even when a legacy sequence is zero. A null
cursor ID retains the established `LastReadAt` compatibility fallback; a
non-null invalid or mismatched cursor fails closed. `With` means a clean,
classified, active, non-deleted, exact Message-owned Attachment/FileObject
relationship. `Without` is its negation; no file metadata or invalid-link
detail is projected. This does not enable Message attachment upload or resolve
BE-004. The full contract is in
`docs/contracts/message-advanced-filters-v1.md`.

## Same-Conversation Message threads

The canonical Message-thread routes are:

- `GET /api/messages/{messageId}/thread`
- `POST /api/messages/{messageId}/thread/messages`

`messageId` is the canonical root Message, not a legacy Thread Conversation.
The root must have no `threadRootMessageId`, and every reply stores that root ID
while remaining in the root's Conversation. `ConversationType.Thread` and
`ParentConversationId` remain supported by their existing APIs only; the
service never guesses a Message anchor for them. Main Conversation Message
lists return roots only and attach an authorized summary when replies exist.

GET inherits the current Conversation read boundary before projecting any
body, count, timestamp, or display name. Without an anchor it returns the
pinned root and latest at most 100 replies in stable chronological order. With
an authorized `anchorReplyMessageId`, it returns that exact non-deleted reply
plus the latest at most 99 other replies, still in stable chronological order.
Both forms return the exact durable reply count, latest reply timestamp, at
most three distinct display names, `hasMore`, and `maximumReplies: 100`. There
is no older-reply cursor in this version; `hasMore: true` means additional
replies were not loaded. Deleted roots and ordinary projected replies are
bodyless/attachment-free tombstones; deleted replies remain in the order and
count but cannot themselves be selected as an anchor.

The main Conversation list retains a deleted main-timeline root only while it
has at least one durable same-Conversation reply. That root is projected as a
bodyless, attachment-free tombstone with its authorized summary, keeps its
timeline ordering, and can reopen the exact thread GET; its reply composer is
disabled. Deleted replies continue to count, so deleting every visible reply
does not remove the anchor. An ordinary deleted Message with no durable replies
remains omitted. This is the narrow thread-continuity rule; general zero-reply
main-timeline tombstone presentation remains outside Issue #362.

POST accepts only:

```json
{
  "body": "Reply text",
  "clientRequestId": "00000000-0000-4000-8000-000000000001",
  "mentionedUserIds": []
}
```

Unknown properties are rejected. Current posting authority is always
required, and the first durable reply additionally requires the member's
current `CanCreateThread`; later replies do not. A deleted root cannot receive
a reply. Idempotent replay is scoped to the same current Conversation, author,
and root target: a `clientRequestId` previously used for a main-timeline
Message or another root is rejected rather than retargeted. The PostgreSQL
client-request unique constraint is also the concurrent commit boundary. If
two independent contexts race with the same key, one transaction commits and
the exact losing constraint violation reloads that Message after clearing its
rolled-back audit/notification/outbox work. Other database errors are not
reconciled. The caller then rechecks the committed root target before returning
it.

Successful creation emits the ordinary `Messaging.MessageCreated.v1` with
`threadRootMessageId` so consumers keep it out of the main timeline, plus a
metadata-only `Messaging.ThreadChanged.v1`. The latter contains the root ID,
count/latest metadata, change kind, and `requiresRefetch: true`; it contains no
Message body or participant names. Clients must invalidate/refetch the
authorized projection so participant summaries cannot become stale or leak.
Its `aggregateVersion` is null because reply count is not a durable monotonic
thread version (updates, deletes, and concurrent creates can share a count).
The realtime stale guard therefore delivers every ThreadChanged refetch hint.
Thread reply audit metadata records identifiers and decisions only, never the
reply body.

## TASK-V1-PR07-A task notification preferences

The following private, current-user routes are implemented by PR07-A. They do
not enable Task notification production or digest delivery.

- `GET /api/me/workspaces/{workspaceId}/task-notification-preferences`
- `PATCH /api/me/workspaces/{workspaceId}/task-notification-preferences`

Both routes require an authenticated user, an active current Tenant, an active
Workspace, and that user's active membership in that Workspace. A guessed,
cross-Tenant, inactive, or non-member Workspace returns the same safe typed
404 `TASK_NOTIFICATION_PREFERENCE_NOT_FOUND`; it does not reveal which check
failed. Authentication failure is 401.

GET and a successful PATCH return the private DTO below and a matching ETag of
the form `"{version}"`:

```json
{
  "deadlineDigestLocalTime": null,
  "effectiveDeadlineDigestLocalTime": "08:00",
  "workspaceTimeZoneId": "Asia/Tokyo",
  "version": 1
}
```

`deadlineDigestLocalTime` is the stored nullable override. `null` means
inherit the Workspace's `08:00` (or subsequently configured) local-time
default, and `effectiveDeadlineDigestLocalTime` is therefore always non-null.
`workspaceTimeZoneId` is resolved server-side from the Workspace with the
existing Tenant/UTC fallback; browser and Project timezone values are not
authoritative. Neither field is included in broad Workspace or member DTOs.

PATCH accepts:

```json
{
  "deadlineDigestLocalTime": "08:15",
  "expectedVersion": 1
}
```

The local time is a timezone-free, exact `HH:mm` value from `00:00` through
`23:45` at 15-minute intervals. `null` restores inheritance. The server never
rounds, coerces, or substitutes an invalid supplied value. Invalid format,
minute, or range returns HTTP 400 with
`TASK_NOTIFICATION_PREFERENCE_INVALID_LOCAL_TIME`.

`expectedVersion` is mandatory and must match the stored private preference
version. When the JSON request binds to the DTO, an omitted, zero, negative, or
stale numeric version returns HTTP 409
`TASK_NOTIFICATION_PREFERENCE_VERSION_CONFLICT`, leaves the stored preference
unchanged, and returns only safe `currentVersion` plus a matching ETag for a
refetch/retry. The implementation performs the update as one tenant- and
membership-scoped conditional database update.

Malformed JSON or an incompatible JSON value type is rejected before the
service by the shared `[ApiController]` model-validation contract. For example,
`"expectedVersion": "abc"` returns its safe HTTP 400 model-validation
response. It makes no mutation and returns neither retry metadata nor protected
preference state. PR07-A deliberately does not add a custom JSON parser or
model binder to turn that binding failure into a typed 409.

The default-disabled `tasks.notificationsV1` registry key is deliberately not
an authorization, privacy, preference, or dedupe gate. PR07-A introduces no
Task notification producer, digest worker, notification-open API, SignalR
route, or Angular preference UI.

## Issue #350 structured Task Brief

The existing Task create, subtask-create, versioned update, and detail
boundaries support three additive optional Task-specific fields in this fixed
order: `goal`, `deliverable`, and `constraints`.

- `POST /api/projects/{projectId}/tasks` accepts all three fields.
- `POST /api/tasks/{taskItemId}/subtasks` accepts all three fields.
- `PATCH /api/tasks/{taskItemId}` accepts all three fields under the existing
  `expectedVersion` command boundary.
- `GET /api/tasks/{taskItemId}` returns them inside canonical `task.brief`.

Each field is plain text, trimmed by the server, nullable, and limited to
4,000 characters. For PATCH only, omission preserves the current field while
explicit JSON `null` (or a whitespace-only supplied value) clears it. Older
clients that send only `description` continue to round-trip their free-form
Task notes unchanged. `description` is not replaced, parsed, or synthesized
from the structured fields.

```json
{
  "title": "Prepare launch review",
  "description": "Legacy free-form notes remain supported.",
  "goal": "The release is ready for an approval decision.",
  "deliverable": "A review-ready release package.",
  "constraints": null,
  "priority": 2,
  "plannedStartDate": "2026-08-24",
  "plannedEndDate": "2026-08-28",
  "progressPercent": 20,
  "expectedVersion": 7
}
```

Canonical detail reports value provenance per field. The only current source
values are `taskSpecific` and `notSet`:

```json
{
  "brief": {
    "goal": { "value": "The release is ready for review.", "source": "taskSpecific" },
    "deliverable": { "value": null, "source": "notSet" },
    "constraints": { "value": null, "source": "notSet" }
  }
}
```

Project context remains a separately authorized parent projection. The server
does not map `Project.Description` to a Task Brief field and has no Project
Brief-default contract. Project Task-list responses remain compact and do not
include Brief bodies. Detail exposure uses the existing Project-read boundary;
denial returns the same safe Task-not-found behavior and does not disclose a
Brief value.

An oversized field returns HTTP 400 `TASK_BRIEF_FIELD_TOO_LONG` with the
specific `goal`, `deliverable`, or `constraints` target. Audit and realtime
metadata contain field names/version hints only, never Brief values. The
reusable Angular fields are integrated into existing Task detail/edit and the
Issue #410 canonical Task-create candidate. The create boundary records a Task
and never starts a runtime.

## Issue #410 canonical Task create

The legacy compatibility command remains unchanged:

- `POST /api/projects/{projectId}/tasks`

The Project-aware browser create flow instead uses these canonical,
side-by-side routes:

- `GET /api/projects/{projectId}/tasks/create-options`
- `POST /api/projects/{projectId}/tasks/create`

Both routes use the canonical `{ requestId, data, warnings }` envelope and
the ordinary authenticated Project-read / Task-create boundaries. The GET
response is an authorized, advisory projection; it returns the Project and Workspace IDs and
title, `canCreateTask`, `canManageProject`, current non-deleted Milestone
options, manager-visible eligible-assignee options, and the Project source
scope:

```json
{
  "projectId": "<project id>",
  "workspaceId": "<workspace id>",
  "projectTitle": "Launch",
  "canCreateTask": true,
  "canManageProject": true,
  "milestones": [{ "id": "<milestone id>", "title": "MVP" }],
  "assignees": [{ "userId": "<user id>", "displayName": "Example User" }],
  "projectScope": {
    "policy": { "webEnabled": false, "projectFilesEnabled": false },
    "version": 0,
    "canSetTaskOverride": true
  }
}
```

When no Project policy row exists, the scope projection is the fail-closed
`false`/`false` default with version `0`; it is not a stored Task override or
source inventory. Assignee choices are omitted for a non-manager. The GET
response never grants authority to POST.

The POST requires a printable ASCII `Idempotency-Key` header of 8 through 128
characters, CSRF protection under cookie authentication, and a strict JSON
body. `title` and string `sourceScopeMode` (`Inherit` or `TaskOverride`) are
required. The optional Task data are `description`, numeric `priority`,
`milestoneId`, `startDate`, `dueDate`, `goal`, `deliverable`, `constraints`,
and `primaryAssigneeUserId`.

```json
{
  "title": "Prepare launch review",
  "description": "Optional free-form notes.",
  "priority": 1,
  "milestoneId": null,
  "startDate": "2026-08-25",
  "dueDate": "2026-08-29",
  "goal": "Reach an approval decision.",
  "deliverable": "A review-ready release package.",
  "constraints": null,
  "primaryAssigneeUserId": null,
  "sourceScopeMode": "Inherit",
  "taskOverridePolicy": null
}
```

Unknown members are rejected. `taskOverridePolicy` is forbidden for `Inherit`
and required for `TaskOverride`; when present it is the complete two-boolean
object `{ "webEnabled": false, "projectFilesEnabled": false }`. The request
contains neither server-owned scope/version identifiers nor a run, source,
provider, or URL field.

The server rechecks the current Project, Task-create capability, selected
Milestone, and selected member at the transaction's creation boundary. A
current Task creator may create an unassigned inheriting Task. Only a current
Project manager may select an initial primary assignee or a Task override. A
missing, cross-Tenant, deleted, unreadable, or wrong-Project resource uses the
same safe not-found behavior rather than revealing its existence.

The idempotency-owned transaction stages the Task and initial workflow
placement, automatic watches, optional complete Task override, required audit
entries, durable invalidations, and any initial-assignment notification. A
successful create returns HTTP 201 with `data.taskId`, Project/Workspace and
selection IDs, title, priority, status, workflow stage ID, version,
`sourceScopeMode`, and the optional complete override policy. It does not
create a `TaskExecutionRun`, capture a run snapshot, or invoke a runtime.

The same key and normalized request recheck current Task-create authority and
return the current authoritative persisted Task response. A later mutable Task
or override change therefore need not match the original request fields. A
different normalized request under the same key returns the safe HTTP 409
idempotency conflict. All other canonical validation, authorization, and
availability failures use the standard safe envelope.

## Issue #354 advisory pre-create quality checklist

Issue #354 adds no request or response contract. The maintained Task-create
browser form locally reviews the optional trimmed `goal`, `deliverable`, and
`constraints` values already bound to the canonical create command, plus the
effective authorized source policy already returned by create-options or
selected as a manager-authorized complete Task override.

The checklist is advisory only: an empty optional Brief field remains valid,
and selecting its missing-item action only moves focus to the matching existing
form control. It does not change the strict POST body, `Idempotency-Key`, CSRF,
server validation, or whether the actor can create a Task. A fail-closed
effective policy with both `webEnabled` and `projectFilesEnabled` set to false
is an explicit covered policy, not an absent source-scope value. The checklist
does not infer a Brief default from `Project.Description` and adds no runtime,
provider, Web, source-content, or source-inventory contract.

## Task progress and Activity detail

The canonical Task detail response continues to carry the current configured
Workflow Stage ID, display name, and fixed category on `task`. That current
Stage is the Task-detail phase authority. The Activity projection is separate
so an Activity dependency failure cannot suppress an otherwise authorized
current phase.

The read-only Activity route is:

- `GET /api/tasks/{taskItemId}/activity?page=1&pageSize=20`

This route exposes only Task-linked `ActivityLog` records that already exist.
It does not add an Activity writer, and current Task commands must not be
interpreted as producing Activity execution history through this change.

The service first resolves the current, non-deleted Task through the existing
Project read boundary. Missing, cross-Tenant, deleted, and unauthorized Tasks
use the existing metadata-safe Task-not-found response and do not query
Activity rows. After authorization, the repository filters by both the
authorized `ProjectId` and `TaskItemId`, while the normal Tenant query filter
remains active. Results use `OccurredAt DESC, Id DESC` ordering, `page` is
normalized to at least 1, and `pageSize` is clamped from 1 through 50.

```json
{
  "items": [
    {
      "id": "<activity id>",
      "activityType": "StatusUpdate",
      "body": "Implementation is ready for review.",
      "occurredAt": "2026-08-24T03:00:00+00:00",
      "author": {
        "userId": "<author id>",
        "displayName": "Example author"
      }
    }
  ],
  "page": 1,
  "pageSize": 20,
  "totalCount": 1,
  "hasMore": false
}
```

The persisted Activity vocabulary remains `Note`, `StatusUpdate`, `Decision`,
and `Issue`. `StatusUpdate` receives visual emphasis in the browser, while
`Issue` is labelled `Needs attention`. Neither value changes the current Task
Stage. In particular, Task has no `Failed` category: the browser does not map
an Activity issue or a transport failure to a persisted `Failed` Task state.

The browser requests page one only when the secondary Activity disclosure is
opened. It preserves independently authorized phase/detail data when an
Activity request has a transient failure, retains already loaded Activity
while a later page or refresh fails, and retries the exact failed page. A Task
realtime event remains only an invalidation hint: after Activity has been
opened, the browser refetches both canonical detail and Activity page one from
HTTP with authorization and route-generation guards. A 401/403 reauthorizes
and clears protected Task state; the Activity route's safe 404 clears it
immediately. Historical Workflow Stage transitions are not available in the
current ActivityLog contract and are not synthesized from current state or
generic Activity rows.

## Issues #357 / #461 Task execution source scope and runtime contract

The foundation is a server-authorized policy and immutable next-run snapshot
boundary. It exposes no source inventory or browser execution capability:

- `GET /api/projects/{projectId}/execution-scope`
- `PUT /api/projects/{projectId}/execution-scope`
- `GET /api/tasks/{taskItemId}/execution-scope`
- `PUT /api/tasks/{taskItemId}/execution-scope-override`
- `DELETE /api/tasks/{taskItemId}/execution-scope-override`
- `POST /api/tasks/{taskItemId}/execution-runs`

Current Project readers may use the GET routes; missing, cross-Tenant, deleted,
and unauthorized resources use the same generic 404 contract. Only the
server's current Project-management authority may change the Project default,
set/clear a complete Task override, or request a run. The write request bodies
reject unknown JSON members and require a non-negative `expectedVersion`:

```json
{ "webEnabled": false, "projectFilesEnabled": false, "expectedVersion": 1 }
```

Clearing an override sends `{ "expectedVersion": 1 }`; `0` is the creation or
already-inherit token when no Task override exists. A run request sends an
empty `{}` body and a required `Idempotency-Key`; the key represents the same
Task request even if a later policy edit changes the current effective policy.
The accepted row retains its original immutable policy snapshot plus the
server-owned `FirstPartyProjectFilesRuntimeV1` provider identity and runtime
contract version. Snapshot schema version 2 additionally retains the optional
same-Task `ResearchPlanRevision` identifier and positive revision number that
were current inside the accepted idempotent creation stage. PostgreSQL binds
that identifier, number, and Tenant/Workspace/Project/Task scope to one
revision row. It stores no copy
of plan content. A successful POST returns 201 only to mean that a logical run
was durably accepted; its initial status is `Accepted`, not execution success.
Replaying the same key returns the same logical run and plan revision.

Responses expose only effective/origin/version booleans, a safe latest-run
policy snapshot/provider/version/lifecycle projection, the optional authorized
plan revision reference/number, and
`changesApplyTo: "nextRun"`. They never expose a URL, host, source/file
identifier or name, count, raw content, credential, provider configuration,
prompt, or output. Version/idempotency conflicts use safe 409 responses. The
browser sends CSRF protection for unsafe cookie-authenticated methods.

The selected V1 runtime disables all Web/network execution and fails closed if
the immutable scope requires Web input. It accepts no browser source list,
file ID, path, object key, filename, content, credential, or provider setting.
Issue #462 owns post-commit server materialization of authorized clean Project
Files; Issue #463 owns durable result storage and retrieval. The `Accepted`
state alone is not evidence that any input was consumed or a result exists.

## Issue #364 Task Research Plan

`GET /api/tasks/{taskItemId}/research-plan` returns the current authorized
Task-owned Research Plan revision (or a null current revision when no plan has
been saved). `PUT /api/tasks/{taskItemId}/research-plan` accepts only a complete
ordered step list and `expectedVersion`. It creates the next immutable revision
atomically; it never updates or deletes an earlier revision or accepts ownership,
source, provider, or execution identifiers from the client.

Steps are bounded to 100 per revision. Each has a required title (240
characters), optional objective and scope summary (4,000 characters each), and
one of `Planned`, `Ready`, `Blocked`, or `Deferred`. Current Project readers may
read; only current `CanManageProject` authority may save. Missing,
cross-Tenant, deleted, and unauthorized Tasks use the same safe not-found
response. A stale aggregate version returns 409 `RESEARCH_PLAN_STALE_VERSION`.

The response returns the current immutable revision and safe Task-scoped fields
only. It returns no historical raw sources, storage details, credentials,
provider configuration, or execution outcome. The execution request captures
this exact current revision in snapshot schema version 2 inside its existing
immutable run snapshot; its identifier and number are one database-enforced
scoped provenance identity. The Research Plan introduces no separate execution
snapshot system. Both plan revision fields are null when the Task has no saved
plan. Existing version-1 runs remain readable with null plan provenance.

## TASK-V1-PR07-B hard deadline mutation

The existing canonical versioned Task detail mutation is extended in place:

- `PATCH /api/tasks/{taskItemId}`

`deadlineAt` is optional independently of the existing required Task-body and
`expectedVersion` fields. Omission preserves the persisted hard deadline,
explicit JSON `null` removes it, and an ISO 8601 timestamp adds or replaces it.
The server preserves the requested instant but normalizes every non-null value
to UTC before classification, PostgreSQL persistence, and response
serialization. An incompatible value uses the shared safe HTTP 400
model-validation response.
Unknown request members are rejected; clients cannot supply
`isMajorDeadlineChange`, a deadline classification, or an equivalent field to
force or suppress server behavior.

```json
{
  "title": "Task",
  "description": null,
  "priority": 1,
  "plannedStartDate": "2026-08-02",
  "plannedEndDate": "2026-08-04",
  "progressPercent": 25,
  "expectedVersion": 7,
  "deadlineAt": "2026-08-04T08:00:00+09:00"
}
```

The server compares the persisted old value with the requested new value once,
using the Workspace timezone and one command-time instant. The outcomes are
`Added`, `Removed`, `ShiftAtLeast24Hours`, `CrossedUrgencyBoundary`, and
`None`. Added/removed values are major; an absolute shift of exactly 24 hours
or more is major; a smaller shift is major only when it crosses the local
Overdue/Today urgency boundary. The safe classification may appear in Audit
metadata, but no Task title/body, review/comment content, Watch state, or
recipient relationship set is recorded with it.

`PATCH /api/tasks/{taskItemId}/schedule` continues to own only
`plannedStartDate` and `plannedEndDate`; it rejects `deadlineAt` and never runs
hard-deadline classification.

When `tasks.notificationsV1` is enabled, qualifying Task commands stage the
authorized recipient Notification, its logical key, the approved business
Outbox event, the minimal recipient-only Notification refetch signal, and the
AuditLog in the mutation's single database save. The key remains disabled by
default. It never bypasses authorization, privacy, actor suppression, or
dedupe. Digest, notification-open, SignalR-routing, and Angular contracts are
outside PR07-B.

The existing `/api/tasks/{taskItemId}/assignments` collection remains a
compatibility adapter. Its `Assignee`, `Reviewer`, and `Support` roles map to
the canonical Primary Assignee, Reviewer, and Collaborator relationships and
use the same transaction and notification producer. A row that merely mirrors
the already-canonical relationship creates no second semantic event or
notification. New or changed-to `Owner` roles, invariant violations, and
operations that would ambiguously alter canonical state fail before mutation;
historical same-role `Owner` metadata updates/removal and mismatched-row removal
remain non-canonical compatibility cleanup.

## TASK-V1-PR07-C Workspace deadline digest

PR07-C adds internal generation and one operator command. It does not add a
recipient digest-list API, notification-open API, SignalR route, or frontend
navigation contract.

The in-process worker derives one daily identity from the server-owned current
Tenant, Workspace, user, Workspace-local date, and policy version. It reads the
private member preference established by PR07-A, inheriting the Workspace
default when that value is null. The accepted local-time contract remains an
exact 15-minute value from `00:00` through `23:45`; clients cannot submit a
timezone or Project-specific time through a digest-generation route.

When the final current-state recheck finds at least one eligible Task, the
existing Notification APIs expose one generic row. Its relevant fields are:

```json
{
  "notificationType": 5,
  "title": "Task deadline digest",
  "body": null,
  "relatedEntityType": "TaskDeadlineDigest",
  "relatedEntityId": "<digest job id>"
}
```

`notificationType: 5` is the existing numeric `TaskDueSoon` enum contract;
PR07-C does not change repository-wide enum serialization.

This shape intentionally contains no Task list, Task title, Project name,
comment/review content, Watch state, or private preference. The transactionally
staged `Notifications.NotificationCreated.v1` signal contains only:

```json
{
  "notificationId": "<notification id>",
  "stateVersion": 42,
  "requiresRefetch": true
}
```

There is exactly one logical Notification identity per recipient, Workspace,
local date, and digest policy version. A zero-candidate recheck succeeds with
no visible Notification and no Outbox signal. PR07-D remains responsible for
current-authorized delayed dispatch/replay, notification opening, and Angular
reconciliation; PR07-C does not claim those paths.

### Operator restart

The current Tenant-scoped administrator route is:

- `POST /api/admin/task-deadline-digests/{jobId}/restart`

The controller requires the existing `PlatformAdmin`/deprecated
`SystemAdmin` role boundary, and the Application service rechecks the current
active system administrator and current Tenant scope. The body is:

```json
{
  "reason": "Operator verified a transient dependency outage."
}
```

`jobId` must be non-empty. `reason` is trimmed, required, and limited to 500
characters. The command accepts only a terminal `Failed` job with no active
attempt. Success returns the controller's existing `{ "status": "OK" }`
shape. Validation, cross-Tenant/not-found, non-failed, and active-attempt
outcomes use the existing Admin controller `400 { "error": "..." }` mapping;
PR07-C does not standardize that pre-existing API mismatch.

A successful restart appends one linked `OperatorRestart` attempt and an
AuditLog record. It never resets the three automatic attempts and it grants
only one operator attempt. The reason is audit input, not Notification or
realtime content.

### Aggregate health

`GET /health/task-deadline-digests` returns aggregate, platform-scope
operational state only:

- ledger due/claimed/succeeded/failed counts and oldest due/claimed times;
- process-local scheduled/claimed/succeeded/zero-candidate/failure/terminal
  failure/claim-loss/invalid-timezone/invalid-preference/operator-restart
  counters.

The response contains no Tenant, Workspace, user, Task, claim, or Notification
identifier. Like the other mapped health endpoints it currently has no route
authorization requirement; deployments must treat health-endpoint exposure as
an operational boundary. It is not part of `/health/ready` and does not by
itself prove worker progress.

`tasks.notificationsV1` is still default off. Because it is a database-backed
per-Tenant flag, the hosted worker enumerates active Tenants before checking it;
a disabled Tenant performs no digest schedule upsert, claim, or generation.

## TASK-V1-PR07-D notification opening

`POST /api/notifications/{notificationId}/open` is the navigation authority for
protected Task/TaskItem, deadline-digest, Artifact, and Message Notifications.
It is recipient owned: a Notification belonging to another user, a
cross-Tenant identifier, and a missing Notification all return the same
metadata-safe not-found result and do not disclose whether the row or target
exists.

The use case resolves the current target and authorization before it changes
read state. For a current authorized Task target it returns:

```json
{
  "outcome": "Opened",
  "route": "/projects/{projectId}/tasks/{taskId}",
  "stateVersion": 42
}
```

It never turns a persisted legacy `/tasks/{taskId}` list value into authority.
For a current authorized `TaskDeadlineDigest` target, the route is `/tasks` and
the optional typed context contains only the authorized current `workspaceId`.
The response contains no digest Task list or protected display data.
An authorized Artifact resolves through the current Project read boundary to
`/artifacts/{artifactId}`. An authorized Message resolves through the current
depth-bounded recursive Conversation boundary to `/messages/{messageId}`.
Artifact and Message open responses do not add Workspace context.

All stale, deleted, archived, revoked, inaccessible, inconsistent, unsupported,
and unknown targets return the uniform success response below. They do not
change read state and do not reveal a reason, Task title, Project/Workspace
name, comment body, review reason, membership state, or authorization detail.

```json
{
  "outcome": "Unavailable",
  "route": null,
  "stateVersion": 42
}
```

On `Opened`, an unread Notification is marked read, its recipient state version
is advanced, and the recipient-only `Notifications.NotificationReadStateChanged.v1`
Outbox signal is staged in the same transaction. Reopening an already-read
Notification does not advance the version or create another read-state signal.
The same current target resolution filters list results, total and unread
counts, read/delete mutations, and created/read-state delivery. Revocation,
Project archive, Artifact deletion, or loss of any required Conversation
ancestor therefore hides the protected row and prevents mutation or delayed,
retried, or replayed delivery.

Task and digest `Notifications.NotificationCreated.v1` signals remain
reference-only:

```json
{
  "notificationId": "<notification id>",
  "stateVersion": 42,
  "requiresRefetch": true
}
```

Clients must refetch their authorized HTTP projection and must not infer a
route, title, body, relationship, or digest list from that event.
Artifact and Message created events retain the legacy embedded recipient
payload shape, but that payload is never authorization: first delivery,
delay, retry, and replay all resolve the current Project or Conversation target
before dispatch. Protected target checks are batched for list/count operations;
Message batches invoke one bounded recursive Conversation authorization query
rather than one query per Notification.

## Project Kanban

TASK-V1-PR05 defines one vendor-neutral board over canonical Project Tasks:

- `GET /api/projects/{projectId}/kanban`
- `PUT /api/projects/{projectId}/kanban/config`
- `POST /api/tasks/{taskId}/kanban-move`

The snapshot is Project-authorized, excludes deleted records, defaults Done to
the most recent 30 days, and is bounded to at most 500 cards. Filters and
swimlanes are presentation constraints, never authorization. WIP limits
produce structured warnings rather than command denial.

Configuration and moves require current persisted versions. A move supplies
canonical Stage and neighboring Task IDs; unknown and cross-Project neighbors
return the same safe error. The HTTP response or a subsequent conflict refetch
is authoritative. Realtime events carry invalidation metadata only.

See `docs/TASK_V1_PR05.md` for ordering, transition, rollback, and permission
details.

## Canonical Project Gantt

TASK-V1-PR06 upgrades the existing Schedule route in place:

- `GET /api/projects/{projectId}/gantt`
- `PATCH /api/tasks/{taskId}/schedule`
- `PATCH /api/tasks/{taskId}/progress`
- `GET /api/tasks/{taskId}/dependencies`
- `POST /api/tasks/{successorTaskId}/dependencies`
- `DELETE /api/tasks/{successorTaskId}/dependencies/{dependencyId}?expectedVersion={version}`

The snapshot is a vendor-neutral, read-only projection. It does not persist a
Gantt row, vendor Task, date copy, progress copy, or dependency copy.

### Snapshot response

```json
{
  "projectId": "00000000-0000-0000-0000-000000000000",
  "projectTitle": "Project",
  "projectVersion": 1,
  "workflowVersion": 1,
  "calendarVersion": null,
  "calendar": {
    "timeZone": "Asia/Tokyo",
    "workingDays": [],
    "holidaysAvailable": false,
    "limitations": [
      "Workspace working-day configuration is not available in the canonical runtime.",
      "Workspace holiday data is unavailable; no holidays were inferred."
    ]
  },
  "scheduledItems": [],
  "unscheduledItems": [],
  "milestones": [],
  "dependencies": [],
  "warnings": [],
  "permissions": {
    "canEditSchedule": false,
    "canEditProgress": false,
    "canManageDependencies": false,
    "canClearSchedule": false,
    "canOpen": true
  },
  "maximumItems": 500,
  "totalItems": 0
}
```

Each item includes:

- `taskId`, `kind`, `parentTaskId`, `milestoneId`, and `title`;
- nullable `plannedStartDate`, `plannedEndDate`, and `milestoneDate` as
  day-precision `yyyy-MM-dd` values;
- `progressPercent` and `progressIsDerived`;
- `workflowStageId`, `workflowStageName`, `stageCategory`, `priority`, and
  `isBlocked`;
- nullable `primaryAssignee`;
- positive `version`;
- server-projected `scheduleEditPermissions`; and
- structured non-blocking `warnings`.

Tasks with at least one planned date appear in `scheduledItems`. Tasks with
neither date appear exactly once in `unscheduledItems` with `UNSCHEDULED`; the
server does not infer dates. Parent Task bounds/progress are derived and carry
`PARENT_DERIVED`. Compatibility Milestones appear in `milestones` with
`kind=Milestone`, one `milestoneDate`, 0/100 progress, and zero-duration
semantics. A legacy missing date carries `MILESTONE_DATE_REQUIRED`.

Each dependency includes `dependencyId`, predecessor/successor Task IDs,
string-enum `type`, `editable`, successor aggregate `version`, and warnings.
Finish-to-Start is the only authorable type. Legacy non-FS rows can be returned
as read-only inventory with `LEGACY_DEPENDENCY_TYPE`.

PR #259 was merged before its numerical limit decision was formally recorded.
On 2026-08-01, after the merge, the owner approved the existing safeguards as
the temporary PR06 full-snapshot contract: 500 combined canonical Task-kind
WorkItems and Milestones, and 2,000 active same-Project dependencies whose
endpoints are active canonical Tasks. The same item count gate applies to
snapshot, schedule, progress, and dependency paths.

When either limit is exceeded, the server MUST reject the complete snapshot
request with repository-standard typed HTTP 400
(`GANTT_ITEM_LIMIT_EXCEEDED` or `GANTT_DEPENDENCY_LIMIT_EXCEEDED`). It MUST fail
closed and MUST NOT silently truncate items or dependencies, return a partial
item set or dependency graph, or return a successful partial snapshot. The
repository rechecks the combined item bound after its bounded reads so inserts
racing the preliminary counts cannot produce an oversized response. A
successful response has `totalItems` equal to the number of rows across the
three item collections; the Angular parser rejects a mismatch.

These limits are temporary PR06 full-snapshot safety limits. They are not
permanent Project capacity limits, database storage limits, or
general-availability scalability guarantees. Paginated and virtualized
large-project Gantt delivery is deferred to
[`TASK-V1-PR06B` issue #270](https://github.com/NYGsatoshi/Coglatas/issues/270).

### Schedule and progress commands

Schedule request:

```json
{
  "plannedStartDate": "2026-08-01",
  "plannedEndDate": "2026-08-10",
  "milestoneDate": null,
  "expectedVersion": 4
}
```

Both `plannedStartDate` and `plannedEndDate` keys are required but their values
may be `null`; omitting either key is an invalid request. Clearing both moves
the Task to `unscheduledItems`. `milestoneDate` is valid only when the route ID
resolves to the canonical Milestone aggregate, in which case Task planned
dates must be `null` and the Milestone date is required. Parent-derived
schedule cannot be written. End-before-start is invalid. The command owns no
Stage, priority, Blocked, assignment, dependency, or `DeadlineAt` field.
The maintained compatibility Milestone update route likewise requires a
positive `expectedVersion`, will not activate or complete an undated
Milestone, and maps a stale Milestone revision to safe HTTP 409.

Progress request:

```json
{
  "progressPercent": 60,
  "expectedVersion": 4
}
```

`progressPercent` is required; omission is rejected rather than defaulting to
zero. Task progress is an integer from 0 through 100 and is directly writable
only for a leaf. Done Tasks remain 100; Cancelled Task progress is immutable.
Milestone progress is 0 or 100 and requires a Milestone date. Parent progress
is derived.

Parent derivation uses direct, non-deleted canonical Task-kind children only;
Milestones and non-Task rows do not contribute. The shared Task transition
contract also enforces:

- no new subtask beneath a Done/Cancelled parent until that parent is reopened;
- no terminal-child reopen while its parent remains terminal;
- parent Done only when every direct canonical Task child is Done or Cancelled
  and canonical derived progress is 100; and
- rejection of an all-cancelled child set because its derived progress is 0.

A successful schedule or progress response contains the authoritative
`taskId`, `kind`, planned/Milestone dates, progress, new `version`, and
non-blocking `warnings`. A stale expected version returns HTTP 409; clients
must refetch the HTTP snapshot before retrying. The Schedule UI preserves only
the safe edit intent across that refetch and then offers explicit Retry against
the latest version or Discard; it never silently replays a stale command.
Review-override completion applies the same parent completion guard. Restore
and delete of a child are rejected while its parent remains terminal.

### Dependency commands

Add request:

```json
{
  "predecessorTaskId": "00000000-0000-0000-0000-000000000000",
  "dependencyType": "FinishToStart",
  "expectedVersion": 4
}
```

The route Task is the successor. `predecessorTaskId` and `dependencyType` are
required, and the type is the canonical JSON string `"FinishToStart"`, not a
numeric enum. The expected version is the successor Task version. Unknown JSON
members are rejected, including `lag` and `lead`. Add rejects self, duplicate,
cycle, non-FS, cross-Project, deleted, unknown, hidden, and unauthorized
neighbors without exposing hidden metadata. Delete requires the same
successor-version check and refuses legacy non-FS rows as read-only. Neither
command moves either Task's dates. Bounded dependency inventory/cycle/warning
reads filter to active same-Project canonical Task neighbors. Visible rejected
attempts are audited with metadata-safe reason codes only. Successful
dependency and Task-lifecycle writes also advance the shared Project revision;
this makes a concurrent neighbor deletion versus dependency-add race fail
optimistically instead of committing a stale edge.

### Warnings and safe failures

Snapshot and successful command warnings are separate from blocking errors.
The vendor-neutral warning shape is:

```json
{
  "code": "DEPENDENCY_VIOLATION",
  "message": "The predecessor is planned to finish after the successor starts. No dates were changed automatically.",
  "severity": "Warning",
  "targetType": "Dependency",
  "targetId": "00000000-0000-0000-0000-000000000000",
  "field": "plannedStartDate",
  "blocking": false
}
```

PR06 warning codes are `DEPENDENCY_VIOLATION`,
`MISSING_ACTIVE_PLANNED_END`, `PARENT_DERIVED`,
`LEGACY_DEPENDENCY_TYPE`, `MILESTONE_DATE_REQUIRED`, and `UNSCHEDULED`.
A warning alone does not reject a valid command or trigger cascading movement.
Where a dependency endpoint references a parent Task, date warnings use the
canonical derived parent dates.

PR06 snapshot/command/dependency failures use:

```json
{
  "requestId": "trace-id",
  "error": {
    "code": "GANTT_STALE_VERSION",
    "message": "Work item has changed. Refetch and retry.",
    "target": null,
    "details": [],
    "redactionApplied": false
  }
}
```

The routes distinguish authentication `401`, authorization `403`, safe
not-found `404`, validation/invalid dependency `400`, and optimistic conflict
`409`. Redacted failures do not include hidden titles/neighbors, Tenant
internals, stack traces, SQL, or raw exceptions.

Request-aborted cancellation propagates and is not converted into a 500.
Unexpected snapshot exceptions return the same safe envelope with
`GANTT_REQUEST_FAILED`; unexpected schedule/progress or dependency exceptions
use their safe command failure code.

HTTP is authoritative. SignalR payloads are invalidation/version hints and are
never accepted as schedule, progress, or dependency commands. If realtime
Project subscription reauthorization is denied, the client synchronously
clears protected Kanban and Gantt state and invalidates in-flight request
generations before starting authoritative HTTP revalidation.

## Uploads

Upload endpoints must:

- Authorize the user and target resource.
- Check feature flags and quotas.
- Validate file size, extension, and MIME type.
- Store metadata in PostgreSQL.
- Store bytes through `IFileStorageService`.
- Generate tenant-namespaced storage keys.
- Return metadata DTOs, not raw filesystem paths or permanent object URLs.

Storage and metadata are separate failure domains. Upload implementations must clean up newly written bytes if metadata/audit persistence fails, and local storage should publish completed files atomically rather than writing directly to the final path.

Messaging must reference canonical, authorized file or attachment IDs. It must not accept client-supplied storage keys, stored filenames, or internal file paths as proof of an uploaded file.

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:113c1191670e7af5279695083145717e4a03527231445fc563d5b4444b856e2c -->

## Attachment details

After authorizing access to the attachment, `GET /api/attachments/{attachmentId}` applies the canonical `FileMetadata` field policy. The standard policy returns `originalFileName` as `[redacted:file]` and `uploadedByUserId` as `null`. Attachment and file IDs remain available to authorized readers.

<!-- /coderabbit-ai-generated:v1 -->

## Workspace survey drafts

Signed-in navigation uses `GET /api/v1/core/forms/workspace-access?workspaceId={workspaceId}`.
The response data contains only `canOpenCatalogue`. It is true when both the workspace form-creation
check and the current `survey.questions.edit` grant succeed. Missing or inaccessible workspaces
yield the same false value. Anonymous requests require authentication. The catalogue rechecks
both conditions independently on every request and retains its 404 response on denial.

The signed-in workspace catalogue reads `GET /api/v1/core/workspaces/{workspaceId}/survey-forms`.
The route lists only survey forms owned directly by that workspace and supports the existing cursor and page-size conventions. It requires the same workspace form-creation authority and `survey.questions.edit` grant as the existing protected form command. The Angular page creates drafts with `POST /api/v1/core/forms` using a workspace owner and then reloads the catalogue.

The optional `createdByMe=true` query restricts results to forms created by the current actor. Its cursor binds the Workspace, actor, search and publication-state filter. Workspace catalogue and scoped form-detail rows expose `createdByCurrentActor` and `createdAtUtc`. Forms remain Workspace-owned.

The optional `reception` query filters publication reception before sorting and pagination. Values are `awaitingLink`, `open`, `manualStop`, `notStarted`, and `windowExpired`. Current reception also accounts for the active public link. Only an operator with the current Workspace `survey.manage` grant can request this filter. Cursors bind the reception filter along with existing search, sort, and ownership filters.

The optional `sort` query accepts `title-asc`, `title-desc` or `recently-edited`. Title sorting applies to the complete filtered catalogue using case-insensitive title order with the database collation and form ID as a stable tie-breaker. The cursor binds the sort direction and all existing filters. The `recently-edited` order uses the latest recorded draft save, restoration, archive or metadata update. The list exposes that timestamp as `lastEditedAtUtc` when available. Forms without a recorded edit follow edited forms, and ties use form ID. Omitting `sort` retains the default catalogue order.

The Workspace Survey catalogue lists active surveys by default. Use `state=archived` to discover non-deleted Workspace-owned forms whose persisted lifecycle is Archived. The archive filter retains the current Workspace catalogue authority and supports title search, creator filtering, sorting, and profile-bound cursors. It cannot be combined with a reception filter. Archive summaries expose `state: "archived"` and provide history access only while the actor holds the current management grant. The existing form history endpoints enforce that grant for immutable publication inspection. The active editor routes and Event authoring choices exclude archived forms.

The standalone Project and Group catalogue reads `GET /api/v1/core/workspaces/{workspaceId}/scoped-survey-forms` with required `ownerType` (`project` or `group`) and `ownerId`. Optional `state` selects `active` (default) or `archived`. The server verifies that the owner belongs to the current Workspace and Tenant and that the actor has existing Survey authoring authority for that owner. Archived reads and Form History also require Survey management authority. Cursors bind to the owner, Workspace, and catalogue state. Draft creation and editing use the canonical forms endpoints.

Use `PATCH /api/v1/core/workspaces/{workspaceId}/scoped-survey-forms/{formId}/lifecycle` with `state` (`archived` or `active`) and the reviewed `expectedRevision` from the catalogue row. It requires Form History authority for the exact Group or Project Survey in that Workspace. The lifecycle closes linked campaigns and preserves draft content, versions, and accepted responses. Restoring leaves campaigns closed. A stale review or disallowed transition returns 409.

Workspace Survey managers can archive or restore a standalone survey with `PATCH /api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}/lifecycle`. Send `state` (`archived` or `active`) and the opaque `expectedRevision` from that row's `lifecycleRevision`. A stale review or disallowed transition returns 409. Archiving closes Workspace reception, disables and unpublishes linked Event campaigns, and revokes their public Survey links. Restoration keeps Workspace reception and linked campaigns closed. The transitions preserve draft content, immutable publications, and accepted responses, and appear in authorized form history. For an archived Workspace Survey, the history panel can request the version-scoped summary with `archivedHistory=true` when the actor has current Workspace access, survey management, and managed feedback authority. This mode returns aggregate results only and disables export affordances. The default summary, response detail and export routes retain their existing active-form admission.

Use `PUT /api/v1/core/workspaces/{workspaceId}/survey-forms/{formId}/editor-presence` to renew or leave a Workspace Survey editor presence lease. The JSON request contains the editor’s own currently registered Workspace SignalR `connectionId`, an increasing positive `sequence` per connection and Survey, a `saveState` of `idle`, `editing`, `saving` or `left`, and an optional current `questionKey`. Leases expire after 45 seconds. Renewal requires the same Tenant, actor and session as the connection, and current edit authority over the exact Survey. Other authorized editors are listed once per actor using the Workspace member display projection. The response includes only user ID, display name, save state and an applicable current question key. `left` returns an empty list. Presence lives with the current SignalR host, so reconnects establish fresh leases. No presence profile is published through SignalR.

A published Workspace Survey catalogue row includes `workspaceSubmittedResponseCount` when the actor currently has both survey management and managed response-read authority. The count includes submitted responses for that Workspace publication across immutable question versions. An authorized publication with no submissions returns zero. Other rows omit the field.

Each workspace catalogue row exposes `canPublishFirstVersion` for the current workspace publishing authority and initial form revision. `canReadHistory` controls whether the workspace catalogue offers the protected history view. The draft editor uses the existing question-draft route for revision-checked edits and restoration. The first publication sends both expected form and draft revisions to the existing versions POST. That endpoint reauthorizes the workspace capability, then publishes the reviewed saved questions as a new immutable version. Later publication choices remain on the existing AQ management surface.

Authorized common survey draft replacements can include `branch: { rules: [...] }`. Each rule source names a distinct existing `fieldKey` and supplies `transitions` or a `fallback` in the existing version 1 branch-preview grammar. Supply an empty `transitions` array for a fallback-only source. The server derives question order and section membership from the same saved draft. Omit `branch` to preserve the saved rules or send `branch: { rules: null }` to clear them. An empty rule list is invalid. Question edits that would invalidate the rules require replacing them or clearing them in the same draft replacement. The draft read represents numeric comparison operands as `{"decimal":"9007199254740993.000000001"}` to preserve precision in browser JSON. Draft writes and hypothetical branch preview accept that representation as well as legacy numeric literals. Decimal strings use the canonical plain decimal form with a period and no redundant zeroes. Saved branch rules and published snapshots continue to use numeric literals.

The protected common `question-draft` response returns the optional saved branch rules. A common branch preview with `expectedDraftRevision` and no `layout` uses those saved rules. Supplying a layout object previews a hypothetical layout. Common requests may omit `expectedCommonVersionId` or send null. A presentation target preview requires both a layout object and the pinned `expectedCommonVersionId`. Explicit null is invalid for `layout` on either route. OpenAPI describes the two request shapes separately. The service validates the positive revision and compares it with the saved draft. It also verifies the target's pinned common version. Saved branch rules prevent common publication for Event forms until explicitly cleared. A reviewed Workspace Survey question-version publication includes its saved rules. A revision-checked archive retains the stored rules with the archived draft. The protected rules do not affect current public forms or the presentation-specific draft contract.

Common branch review snapshots use `/api/v1/core/forms/{formId}/branch-review-snapshots`. A publisher with the current form editor and workspace survey management permissions can POST `{ "expectedDraftRevision": 7 }` to freeze that active revision's validated questions, sections and saved rules. The complete serialized snapshot is limited to 4 MiB. A retry against the same active revision returns the same snapshot and digest. Concurrent insertion may return `409 RowVersionConflict` and can be retried against that revision. A changed or archived active draft cannot be frozen using the old expected revision.

Authorized form editors can list snapshot metadata using the standard cursor parameters. The list response includes `canFreeze` to indicate whether the editor currently has permission to freeze snapshots for the form. Editors can GET an individual snapshot's frozen fields and sections and POST synthetic answers to the snapshot's `/preview` route. Preview uses the frozen labels, answer contracts and graph, even after someone edits or archives the source draft. An unsupported or invalid snapshot fails closed. Freezing and preview do not publish a form, change the current draft, alter a survey target, or create submissions.

An editor authorized for both the common form and target can GET `/api/v1/core/survey-targets/{targetId}/branch-review-composition` for the exact current target publication binding. POST the returned `binding` with the same form's frozen `snapshotId` and `snapshotDigest`, and optionally supply synthetic `answers`. The frozen fields must match the canonical pinned common version. The validator appends the pinned supplemental questions in order with their saved sections. Explicit completion ends the form. Fallthrough continues through the supplemental questions. The returned `candidateSchemaDigest` identifies the checked graph and is not a published reference. A target already serving a reviewed graph reports `isPublicBranch` in its binding. An operator may preview and then explicitly publish a `candidateVersions` pair containing the exact `commonVersionId` and `supplementalVersionId`. The graph must be bound to the selected common version, and each component must keep or advance its current version. Creating a supplemental question version on a branched target returns `state: prepared` and leaves public reception on the existing composition until reviewed publication. A replacement carries the published theme and requires separate approval to serve a header image with the new schema. A stale binding or incompatible graph returns a conflict. The preview records no submission or new publication. To review a bound graph version, use `graphVersionId` in place of `snapshotId`. That result includes the composed `fields` and `branchSnapshot` with exact numeric operands encoded as decimal strings.

An active signed-in operator with current Event survey management and question-edit authority, and current common-form publication authority can POST `/api/v1/core/survey-targets/{targetId}/branch-publication`. Supply `binding`, `branchGraphVersionId`, `snapshotDigest`, `candidateSchemaDigest` and `confirmPublicPublication: true` from the reviewed composition. A successful response is `201` with `id`, `targetVersionNo`, `branchGraphVersionId` and `schemaDigest`. The transaction creates an immutable schema referencing the same reviewed common and supplemental versions, advances only that target's publication, and records the previous publication identity in audit history. Conflicting bindings or digests require a fresh review. The operation does not publish an Event or Campaign, reopen reception, create a public code, or grant anonymous access outside the existing Survey admission policy. Prior published schemas and accepted responses keep their original version identities.

Common branch graph versions are available at `/api/v1/core/forms/{formId}/versions/{versionId}/branch-graphs`. Form editors can list explicit graph versions for the immutable common version. To bind a graph, a publisher must send the current form and draft revisions, plus the frozen review ID and digest. The snapshot must match the active reviewed draft and the common version's canonical fields. Several different snapshots can bind to the same common version. Repeating the same valid binding returns the existing ID. Target composition preview accepts `graphVersionId` and its `snapshotDigest` in place of a direct `snapshotId` selection. A graph must belong to the target's pinned common version. Binding a graph creates no default and does not update any target or public publication.

Branch-bearing drafts use version 1 storage when they have no appearance override and version 2 when they combine branching and a Workspace appearance override. Historical array and section/theme objects remain readable. Earlier servers cannot decode the branch-bearing envelope for draft editing or reviewed publishing. Before rolling back those writers, use the current server to archive affected active drafts or explicitly clear their rules. Archived envelopes remain available to versions that support the format.

## Survey template discovery

The existing `GET /api/v1/core/survey-templates` accepts a case-insensitive `search` of up to 100 characters against current template titles. It applies search before pagination and omits retired templates. Existing personal, Workspace, and Tenant requests keep their scope boundaries. To search across the creation library, set `scopeType=all` and use the selected Workspace as `scopeId`. This returns only current templates from that authorized Workspace, the signed-in actor’s personal library, and the current Tenant library. The cursor binds the search and scope. The version preview and form creation operations apply their existing authorization independently.

A committed Workspace Survey draft edit, restoration, archival, or question version
publication stages a `Forms.WorkspaceDraftInvalidated.v1` hint in the same transaction.
The envelope identifies the form and carries an empty payload with a system actor.
Delivery through a Workspace route checks the current session, form ownership and
draft-edit authority for each recipient. Editors read the authorized HTTP draft
again after outstanding operations settle. Reconnect catch-up still reads HTTP
when an event was missed. Delayed and duplicate events carry no draft snapshot.

## Default Survey templates

`GET` and `PUT /api/v1/core/forms/survey-template-defaults/{scopeType}/{scopeId}` manage the default at the specified `tenant` or `workspace` scope. The policy pins a published template version. A write includes the current `expectedRevision`, the requested `mode`, and the selected `templateId` and `templateVersionId` for `default` or `required`. Workspace `inherit` uses the Tenant setting and `disabled` turns off automatic initialization when the Tenant does not require its own version. Use a fresh read after an edit conflict.

In Survey creation, a Tenant `required` policy takes precedence over the Workspace setting. An authorized full author may choose another approved source or explicitly skip a `default` policy. An Own Workspace author can use the resolved default through regular creation and retains the existing restriction on explicit source IDs. The creation client supplies a stable `creationIntentId` for retries. The resolved version initializes an independent draft through the existing instantiation path and leaves the existing Survey access model in place.

## Workspace Survey appearance and public lifecycle

Workspace Survey question drafts expose an optional `inheritedTheme` on reads and accept the existing appearance payload on revision-checked draft saves. A null preset resets the selection to Workspace defaults. Built-in presets and custom palettes share the Event survey scalar tokens. Submit appearance and branching updates in separate revision-checked requests. Each update preserves the other saved settings. Workspace question-version publication validates contrast and pins the resolved appearance to that immutable version. The active Workspace survey projects its selected version's pinned appearance. Existing versions with no pin keep the default public rendering. The Workspace contract supports scalar theme tokens.

`/api/v1/core/forms/{formId}/workspace-publication` manages the public entry of a Survey directly owned by an active Workspace. `GET` returns `formVersionId`, `versionNo`, `receptionOpen`, and `hasActivePublicCode`. Before publication these values are `null`, `0`, `false`, and `false`. `PUT` accepts `formVersionId` and `expectedVersionNo`. The selected immutable question version must already belong to the same Survey. The initial publication opens reception, and issuing a public code creates the response link. Selecting another version preserves the current reception state and the version bound to each existing response. Workspace Survey versions with saved rules pin their compiled branch layout. Public form reads include the optional version 1 branchSnapshot and a schema digest that binds both questions and branching. Numeric comparison operands use the same exact decimal representation as draft reads. Submission validates the answers from the first question along the pinned path, rejecting missing reachable required answers and answers outside that path. Earlier unbranched Workspace Survey versions preserve their original schema digests. Retain the additive migration when rolling back the application and close branched publications before running a server that cannot enforce their rules.

`PATCH /reception` accepts `receptionOpen` and `expectedVersionNo`. `POST /public-code/rotate` accepts `expectedVersionNo`, replaces the previous entry code, and returns the current revision. Both paths are relative to `workspace-publication`. A stale revision returns `409 RowVersionConflict`. `GET /qr-share` returns the public URL and PNG data for the active code using the configured trusted public origin. Publication, reception changes, code rotation and QR generation require the current Workspace `survey.manage` grant and are audited.

`PATCH /reception` also accepts `expectedVersionNo` and a `window` object with nullable `opensAtUtc` and `closesAtUtc` ISO 8601 timestamps. Send exactly one change per request: the manual `receptionOpen` flag, a window, or the `requiresConfirmation` flag. The opening instant is inclusive, the closing instant is exclusive, and a manual stop applies regardless of the window. Publication reads include the stored timestamps and the server-computed `receptionReason`. Date changes are audited separately from manual open or close operations. Existing publications begin with no time bounds.

With the current `survey.manage` grant, an operator can set `requiresConfirmation` to true or false at the expected Workspace publication revision. Existing publications default to false and ordinary reception updates preserve the review setting. The protected publication read and public Survey read include the flag when enabled. The public respondent uses the existing review screen to confirm reachable answers before submission and rechecks reception when submitting. The operation records `submission-review-changed` in the publication history and keeps the existing question-version schema and receipts.

`GET /history` relative to `workspace-publication` returns publication, reception, and link changes recorded by the same Workspace publication workflow. It requires the current Workspace `survey.manage` grant. The endpoint orders entries by timestamp and audit ID in descending order. It accepts `pageSize` from 1 to 100 (default 25) and a cursor bound to the actor, Tenant, and form. Each entry includes its audit ID, UTC timestamp, kind, and any recorded revision and question-version details. Older records can omit details that were unavailable when the change was recorded. Public codes and URLs are available through the separate QR-sharing contract.

To change the optional Workspace Survey submission confirmation, include `confirmation: { expectedMessage, message }` in the existing `PATCH /api/v1/core/forms/{formId}/metadata` request. Both nested properties accept null. Send the current draft confirmation text as `expectedMessage`. A stale value returns a conflict. Omit the object to preserve the current setting. A null or blank message clears it. The text has a 1000-character limit and renders as plain text. Workspace catalogue and detail responses include the optional draft `confirmationMessage`.

An immutable question version pins the saved message at publication. Select that version as the public Workspace Survey to apply the changed message. The successful submission receipt optionally includes `confirmationMessage` from the version that accepted the response, including replay of the same receipt. Public survey reads omit it. A receipt with no custom message keeps the standard confirmation.

Workspace Survey metadata also accepts optional `contentSettings: { expected, settings }`. Each nested member is required and accepts null. A non-null setting contains `defaultLanguage` (`ja` or `en`) and optional `instructionsJa` and `instructionsEn` for the respondent description. Translated instructions use the existing Markdown rendering restrictions and a 4000-character limit. Omission preserves the saved setting. Sending null as `settings` clears it after the current setting and revision are checked. Protected Workspace details expose the saved draft configuration when present.

A newly published immutable question version pins the configured default content language, available instruction translations and fallback base instructions. Select that version for Workspace publication to apply the change. Its public response optionally includes `contentLocalization`. The respondent uses the selected language translation, then the form default translation and finally the pinned base description where translations are absent. The default content language also supplies the fallback for existing question, choice and section translations. The UI language preference, field and option keys, branching and receipts retain their existing behavior. Unconfigured historical versions retain their live base description through the established public property.

The shared public Survey page uses the opaque code to resolve the active publication and its question version. Anonymous responses use the existing public Survey submission endpoint and idempotency rules. Closing reception blocks new submissions. Each accepted response keeps its original immutable question version when the operator changes the published version.

`GET /responses` and `GET /summary` require the current Workspace `feedback.read.managed` grant and an explicit `versionId` query parameter. Responses use the bounded cursor and page-size conventions. The summary uses the selected version's questions and the responses attached to that version.

The dedicated `GET /response-catalogue` and `GET /responses/{responseId}` use the same current Workspace results grant. The catalogue can span all versions. Its metadata rows expose only the response ID, submission time, immutable question-version ID and number, and submitted status. The response includes the total submitted count before filters and the matching count before paging.

Use `versionId` to select a question version, `submittedFrom` and `submittedBefore` for an inclusive lower and exclusive upper timestamp bound, and `order=newest|oldest` for stable ordering by submission time and response ID. `questionKey` limits matches to responses with a visible answer for that key. `search` matches a full response ID or a case-insensitive literal substring in visible free-text answers. With a question filter, text matches must come from that question. Cursors are bound to the current actor, publication, filters, and ordering. Page size is 1 through 100 and defaults to 25.

Response detail resolves labels and choice values against the response's stored version. Hidden answers and respondent identity are excluded. Out-of-scope publications and responses use the same not-found boundary as the other Workspace result endpoints.

Where `AQ:EnableWorkspaceSurveyExports` is enabled, `POST /exports?versionId={versionId}` creates a durable request and returns `202`. The client supplies the existing `Idempotency-Key` and retains it if receipt delivery is uncertain. The selected `aggregate` or `detail` mode also requires the corresponding Workspace `feedback.export.aggregate` or `feedback.export.detail` grant. `GET /exports/{id}` reads the status. `POST /exports/{id}/retry` explicitly attempts generation. A ready export uses `POST /exports/{id}/download-grants` with an idempotency key, followed by `GET /exports/{id}/download-grants/{grantId}/content` for the CSV. The server rechecks the requesting actor, Workspace scope, and current permissions at grant creation and download. `POST /exports/{id}/cancel` stops a queued or building request through the durable cancellation transaction. Only the requester with current export authority can cancel it. Repeated authorized cancellation returns the same cancelled status and records one audit entry. A completed export remains available to authorized readers. `GET /exports?versionId={versionId}` lists the latest 20 durable requests for the current requester, Workspace publication, and question version. It includes only currently authorized export modes, uses creation time and request ID for stable ordering, and reports whether older records exist. Recorded states omit artifact and grant details. The individual status and delivery routes recheck current source validity before any download.

An archived Form definition is ineligible for Event Survey distribution. Existing public Survey links return 404, and a published public program omits presentations assigned to archived Forms. The management API rejects creating campaigns or targets, issuing or redistributing target links, and explicitly enabling or reopening reception for archived Forms. Historical response records retain their existing managed access rules.

Project- and Group-owned Surveys can be archived or restored from an Event in their owning Project or Group. The current manager must also have question editing and form authoring authority in the owning scope. Read the active catalogue with `GET /api/v1/core/forms?eventId={eventId}`, or add `state=archived` to page eligible archived Project and Group Surveys. On the first active page, `selectedFormId` asks for an authorized Survey outside `items`. The server returns that row in `selectedForm` under the same catalogue scope and preserves the page and cursor. The archive cursor is scoped to its filter; authorized rows include `lifecycleRevision`. Send that revision as `expectedRevision` with `state: "archived"` or `state: "active"` to `PATCH /api/v1/core/events/{eventId}/forms/{formId}/lifecycle`. Both transitions close the form's distribution across its linked Events by disabling and unpublishing its campaigns and revoking their public Survey codes. Published versions, submitted responses and historical records are retained. Restore leaves campaigns closed. Workspace forms shared with Events use the Workspace Survey catalogue and lifecycle route.

Survey archive and restore publish a Workspace-scoped catalogue invalidation only after the transaction commits. The hint contains the Workspace identity and an empty payload. Current Workspace access and Survey management authority gate delivery. The Forms home and Event form catalogues re-read their protected HTTP data after the hint or on reconnect.

## Protected Event management history

The Event overview reads `GET /api/v1/core/events/{eventId}/management-history` to show recent management activity for the active or archived Event. The endpoint requires current AQ survey management authority and current Event management authority on every request. It returns an Event-scoped page in reverse chronological order, with `id`, `kind`, `recordedAtUtc`, `actorRef`, and `targetRef` on each item. Use the returned `nextCursor` with `cursor` to continue. Supported audit actions include Event creation and editing, AQ publication, archive and restore, feedback settings and appearance edits, presentation assignments and results settings, campaign and target configuration, public link issuance and revocation, QR generation, and reported survey link copies. Entries are limited to the Event and its own presentations, campaigns, and targets. The response excludes audit payloads, public codes, code-generation references, and survey answers. The historical API also supports previously soft-deleted archived Events under the same current authority checks.

Feedback invitation lifecycle actions appear in Event history only when the manager also holds the current Workspace invitation-approval capability. These rows identify the affected presentation and omit the invitation reference, participant identities and reason. History cursors are bound to this authorization scope.

Event managers with current managed-feedback read authority can see moderation activity in Event history when they also hold the Workspace moderation grant. Submission void history requires the Workspace submission-void grant. These entries identify the affected presentation and omit actor identities, private report and submission references, reasons and answer contents. Pagination is scoped to the current grants.

Event export history records requests, download grant issuance, authorized delivery, and durable export cancellation for Event presentations. Current managed-feedback read authority and the separate aggregate or detail export capability for the original request gate each row and its cursor scope. The history shows the affected presentation and outcome time. It omits export requests, download grants, recipients, policy inputs, and exported data. Viewing history does not grant access to artifacts.

## Protected survey form history

`GET /api/v1/core/forms/{formId}/history` returns a bounded page of canonical
survey form audit events, newest first. Current authority over the owning scope and active
`survey.questions.edit` and `survey.manage` grants are required. The optional
`category` is `provenance`, `draft`, or `publication`. The optional cursor is
bound to the caller, tenant, form, and category. The page size is 1 through 100.

Entries report their recorded time, operation, actor reference when retained,
and draft revision when recorded. Publication entries reference a persisted
version of the requested form. Read that version's immutable question keys and
labels at `GET /api/v1/core/forms/{formId}/history/publications/{publicationId}`,
which applies the same current authorization. History reflects the audit events
that were actually persisted. Audit payloads, template-source metadata, and
submitted answers are excluded from the history response.

## Protected Event Schedule

`GET /api/v1/core/events/{eventId}/presentations?order=schedule` returns presentation pages ordered by start time and presentation ID. Schedule cursors apply to the same actor, Event and search. Existing callers can omit `order` to retain the original presentation listing order. The Schedule workspace updates Event dates through `PATCH /api/events/{eventId}` and reschedules presentations through the revision-checked `PATCH /api/v1/core/events/{eventId}/presentations/{presentationId}` command.

## Protected AQ QR history after archival

The Event program and survey campaign `qr-history` routes return existing distribution audit entries after Event archival. The caller needs current access to the Event's project and an active `survey.manage` grant for its workspace. Campaign history remains scoped to that campaign and, when supplied, its selected target. Responses contain audit timestamps, formats, outcomes, actor references and code generation references. Public entries and QR generation close when the Event is archived.

## Protected AQ pinned appearance

A current AQ target manager can GET `/api/v1/core/survey-targets/{targetId}/pinned-appearance?expectedVersionNo={targetVersionNo}`. The no-store response returns the matching target version and its pinned rendering theme tokens. A missing theme means the publication uses its default appearance. A stale target version or unreadable pinned snapshot returns a conflict. The response contains no design-image references or public entry code.

## Protected AQ Event appearance overrides

A current AQ manager can GET or PUT `/api/v1/core/events/{eventId}/survey-appearance`. The initial revision is zero. PUT replaces the overrides at the exact `expectedRevision` and audits the change. An empty `overrides` object restores inheritance for all settings. Supported keys are `background`, `text`, `actionBackground`, `actionText` (opaque hex colors), `mode`, `font`, `radius`, and `spacing` (supported AQ tokens). Read and write responses identify the Event override revision. A conflict requires reloading before saving.

A current AQ target manager can GET `/api/v1/core/survey-targets/{targetId}/inherited-appearance?expectedVersionNo={targetVersionNo}` to check the inherited theme for the current target revision. This protected preview-only response contains resolved scalar tokens, their per-setting source, possible text-contrast issues and the Event override revision. The inherited preview resolves Workspace overrides over defaults, then Event overrides over Workspace values. It exposes no file references and does not affect new or existing publications.

## Protected AQ Workspace appearance overrides

A current Workspace manager with an active `survey.manage` grant for that exact Workspace can GET or PUT `/api/v1/core/workspaces/{workspaceId}/survey-appearance`. The no-store response supplies the independently versioned Workspace overrides, effective preview tokens, per-token sources and contrast feedback. Use the current `expectedRevision` to replace the allowed scalar overrides. An empty `overrides` object restores Workspace inheritance. Saves are audited. They affect protected preview and future Workspace question versions that inherit those settings. Existing pinned versions retain their appearance.

## Protected AQ design image candidates

`GET /api/v1/core/survey-targets/{targetId}/design-image-candidates/{fileObjectId}/versions/{versionId}`
reads a single immutable Files version for a transient authoring preview. The
caller needs current survey management authority for the target and current
Files download authority for a direct attachment in the target's Workspace.
Unavailable files, versions and resources use the standard concealed response.

`GET /api/v1/core/forms/{formId}/design-image-candidates/{fileObjectId}/versions/{versionId}`
provides the same transient preview for a Survey owned directly by a Workspace.
The current actor needs Form editor authority and Files download authority for
the selected version's direct Workspace attachment. Archived Forms and Forms
owned by a Group or Project are outside this route.

An editor can persist a draft header using the existing revision-checked
`PUT /api/v1/core/forms/{formId}/question-draft` request. Supply
`header.selection` with the FileObject and version IDs, placement, decorative
state, meaningful alternative text where required, and an optional normalized
crop. Supply the preview's SHA-256 as `header.expectedContentSha256`. The
server reauthorizes the image and verifies the digest against the selected
bytes before saving. A null selection removes the draft header. Omitting
`header` preserves the existing selection. The draft response supplies the
saved selection and content digest for authorized editor preview. Public
Survey rendering continues to use the separately published appearance.

The draft editor can upload a PNG or JPEG through the existing signed-in
`POST /api/files` route with the current Workspace as owner. The normal Files
admission, storage and scan-state policies apply. The editor opens the
authorized version list, then uses the protected candidate route to read
the selected version. An upload receipt alone cannot select a draft header.

The private, non-cacheable attachment accepts PNG or JPEG metadata and
checks the signature, stored length and existing content hash against at
most 2 MiB of bytes. Clients must decode, bound the dimensions and normalize
the image before displaying it. This read creates no design, storage or
publication state and applies no guest or print permissions.

## Synthetic AQ attempt references

Only the Test host with `AQ:EnableSyntheticAttemptReferences` enabled issues attempt references.
An explicit `attemptProtocol=1` query on the existing public survey read returns an
optional `attempt` for an open linear publication. The response includes an opaque reference,
an independent order seed, the existing order algorithm version, and a two-hour expiry.
The reference binds the exact target, published schema and current entry-code generation.
The response retains the public survey endpoint's no-store policy.

A synthetic submission can include `attemptReference` alongside the existing version and
schema digest. New writes validate the reference against the current pin before admission.
A previously committed identical intent continues to replay its original receipt under the
existing current-entry and 24-hour receipt rules, independently of attempt expiry.
Requests without the optional protocol fields retain their existing behavior. This contract
does not issue references for dormant branch graphs or activate public branching.

## Public AQ survey appearance

The protected Event capacity endpoint `GET /api/v1/core/events/{eventId}/survey-capacity-health` also returns `feedback` when the current operator holds `feedback.read.managed` for the Event Workspace. `responses` counts current submitted responses and `respondingPresentations` counts distinct presentations with at least one such response. Both are decimal strings. Event, presentation, and target result stops exclude affected responses and set `partial` when they remove target scopes. Voided responses are excluded. The independently authorized lifetime acceptance counters retain their existing accounting. The `assignments` projection counts all presentations for the managed Event, presentations lacking a currently active presenter or reviewer, and presentations with at least one pending roster assignment. It does not return participant identities or roster references. The optional decimal string `openModerationReports` requires both managed feedback access and moderation authority. It counts open cases in Event, presentation, and target scopes where results are accessible. The projection contains no case identifiers or contents. `reception` reports the configured Event-level window, its state, and its display time zone. It includes server-calculated `remainingSeconds` when the window is open. A target may still be closed because of its own window, reception stop, unavailable entry link, publication, or capacity.

A presentation feedback export can include an optional `versionRef`. The request and export fingerprint bind that reference, and all generated formats and grant checks use the same publication-specific source. This filter is separate from the Workspace Survey export route, which already identifies its immutable version by ID. Omitting `versionRef` retains the existing presentation-wide selection and fingerprint.

Presentation feedback summaries support an exact `versionRef` filter. When requested with `includeVersions=true`, the same authorized summary snapshot includes `publicationVersions` with up to 100 latest publication references and publication timestamps from retained, readable responses. The list is independent of the selected field and version filters. `hasMore` indicates that older references exist. Pass the final reference on the page as `versionsAfter` with `includeVersions=true` to read the next page. References outside the readable presentation scope return an empty page. Omitting `includeVersions` preserves the existing response.

The AQ target creation route `POST /api/v1/core/survey-campaigns/{id}/targets` accepts optional `publicDescriptionMarkdown` for the new target publication. The guest form shows the pinned value as `descriptionMarkdown` when present and renders it with the bounded safe Markdown subset. The protected form catalogue description is a separate field. Target question publication and common-version replacement retain the pinned description. The existing 4,000-character and 8,192-byte serialized snapshot limits apply.

The same target creation route accepts optional `publicThemePreset` with `standard`, `school`, `event`, or `business`. The server validates and pins the resolved palette, font, radius, and spacing. The guest response includes the pinned values in optional `theme` and retains them on supported republication. An omitted preset keeps the existing appearance.

An authorized target question draft replacement accepts an optional `appearance` object with `publicThemePreset` from the same allowlist. Omit `appearance` to preserve the saved selection or supply `publicThemePreset: null` inside it to keep the currently published theme at the next publication. A saved selection advances the draft revision and is returned as optional `publicThemePreset` on the draft. The existing target question publication command applies the saved selection only when the caller submits the reviewed draft revision and current target version. The new publication retains its description and existing answer-compatibility rules. Earlier publications keep their pinned appearance.

A target manager can store an asset-free, contrast-validated custom review proposal with
`appearance: { "publicThemePreset": "custom", "customTheme": { ... } }`. The proposal contains
four opaque colors and the mode, font, radius and spacing tokens. It advances the draft revision,
is returned as `customTheme` on protected draft reads, and is preserved when an editor omits
`appearance`. Custom proposals block target question publication. Explicitly choose a built-in
preset or carry the published theme to remove the proposal before publishing. The proposal uses
a separate draft envelope that earlier writers cannot deserialize. Earlier servers also reject the custom preset marker. Clear or archive active
custom proposals with the current server before rolling back those writers.

## AQ reception notice self-subscription

Current Event survey managers can read or replace their own reception notice
preference at `/api/v1/core/events/{eventId}/reception-notice-subscription`.
Without a stored preference, GET returns `enabled: false` and `versionNo: 0`.
The response includes `available` from the synthetic producer policy. Event
management displays the toggle only when this value is true.
PUT accepts `expectedVersionNo` and `enabled` only. A changed state advances
the preference version and records an audit entry. Revoked managers receive
the concealed resource response. The preference does not grant access to
the Event, affect reception, or authorize delivery on its own.

## CSRF And Browser Calls

When cookie auth and `Security:EnableCsrfProtection` are enabled, unsafe browser requests must include the `X-CSRF-Token` header obtained from `GET /api/security/csrf-token`.

Safe `GET` requests do not require a CSRF token.

## Testing API Changes

For API changes, update or add tests according to risk:

- Unit/service tests for Application authorization and validation.
- HTTP integration tests for auth, CSRF, tenant resolution, and route behavior.
- Tenant isolation tests for tenant-owned resources.
- Upload tests for validation and authorization.
- API smoke examples in `docs/API_SMOKE_TESTS.http` when endpoint behavior changes.

## Presentation feedback export attachments

The protected download route `GET /api/v1/core/presentation-feedback-exports/{id}/download-grants/{grantId}/content` accepts the optional query parameter `format`. Omit it or use `csv` for the UTF-8 CSV attachment. Use `json` for `presentation-feedback.json`, `xlsx` for `presentation-feedback.xlsx`, or `pdf` for `presentation-feedback.pdf`. The PDF lists the selected columns and authorized values in a paginated A4 attachment with UTC timestamps. All representations use the same export request, selected columns, snapshot fingerprint, requester-bound grant, expiry and current-access checks.

Aggregate question and choice labels come from the visible answers’ pinned definitions. When compatible publications used different labels, the export joins the distinct labels with ` / ` in the same order as the protected results screen. Detail rows retain each answer’s original question label. The snapshot digest covers the selected output, so changing its rendered labels invalidates an earlier grant for those bytes.

Aggregate feedback export requests can select `numericMean`, `numericMedian`, `numericLowerQuartile`, `numericUpperQuartile`, `populationStdDev`, `numericModes`, and `numericFrequencies`. These values come from the same authorized projection as the summary. `numericModes` is an ordered array of numbers and `numericFrequencies` contains entries with numeric `value` and `responses` fields. JSON includes the arrays directly. CSV, XLSX, and PDF render them as compact JSON text. Undefined statistics use an unavailable cell.

The JSON attachment contains `schemaVersion` with value `1`, `mode`, `timeZone` with value `UTC`, the ordered `columns` array and the `rows` array. Each row contains only the selected columns. Counts and scalar numeric statistics are JSON numbers. Detail answer values retain their scalar or array type. An unavailable cell is JSON null. Formula-like text remains literal JSON text. CSV keeps spreadsheet-safe text escaping.

The XLSX attachment contains a Feedback worksheet with a header and the selected rows. The workbook preserves text as literal cells, including formula-like strings. Values beyond spreadsheet numeric precision use text to preserve their digits. A cell may contain at most 32,767 characters.


## Presentation feedback follow-up Tasks

An authenticated moderator who can create Tasks in the presentation's Project can call `POST /api/v1/core/feedback/reports/{id}/follow-up-task` with the open report's current `expectedVersionNo`. The operation creates one Task in the configured Project workflow and returns its `projectId` and `taskId` under `data.followUpTask`, alongside the report's new version. The Task starts with a generic title. Report text, reporter information and answers stay within moderation.

The report remains open until a moderator uses the separate resolution operation. Repeating the Task command returns the same currently authorized Task reference. A concurrent modification can return a conflict and clients may refresh the report before retrying. Report detail includes optional `canCreateFollowUpTask` and `followUpTask` fields according to the caller's current permissions. The Task route evaluates access when opened.

### Workspace Survey Analytics

`GET /api/v1/core/forms/{formId}/workspace-publication/summary?versionId={versionId}` returns a version-scoped summary for authorized Workspace operators. Optional `submittedFrom` and `submittedBefore` are ISO 8601 timestamps and are inclusive and exclusive respectively. The bounds apply to the response count, per-question statistics, and trend. The `trend` contains at most the 90 most recent UTC dates with accepted submissions in scope, in ascending date order. CSV export remains scoped to the selected version.
