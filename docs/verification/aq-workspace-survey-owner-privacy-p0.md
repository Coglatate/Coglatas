# Workspace Survey owner privacy (P0)

**Draft implementation slice; NOT QUALIFIED; DO NOT MERGE; RELEASE_NO_GO.**

A student using the dedicated own-author capability needs a form-level option to
deny routine content access by teachers and administrators independently. This
candidate introduces independent teacher and administrator choices, defaulting
to the existing shared behavior. Current persisted system and scoped roles
classify the actor, including the existing Workspace Adviser teacher designation.
A dual-role user is classified as an administrator. Neither choice grants
access without the existing scope and capability checks. No staff capability
is added and no existing grant is broadened. The public respondent surface is
not a private authoring surface and is unchanged.

The candidate adds a revision-checked creator-only settings endpoint, persisted
policy and rollback guard, and extra checks on the canonical Workspace catalogue,
form authorization, results/export admission, editor presence and draft hints.
The privacy setting is independent of the question publication version.
The localized panel binds each settings receipt to the current form and access
scope. Focused Angular tests exercise independent choices, reload on conflicts,
and ignoring a stale response after the scope changes.

The managed Event catalogue and editor, linked presentation feedback and
exports, realtime editor access and reception notices now check the current
Workspace sharing policy. Presentation or Event aggregates without a per-form
partition are denied if they contain a Survey the actor cannot read. The existing
public response flow remains available under its existing publication policy.

Initial native PostgreSQL controls passed for populated migration and rollback,
protected API inventory, and live Workspace owner/admin and Event-linked reads.
These controls do not qualify every role, caller or runtime boundary.

## Required follow-up before any merge or exposure

- Qualify the localized student-facing settings, current server revision and
  all four teacher/admin combinations in real browsers. Administrator-specific
  teacher designation uses the existing scoped Adviser role and system role
  administration; an individual per-form teacher recipient list and mandatory
  classroom sharing are not implemented.
- Enumerate all alternate Form/Survey routes, search/metadata projections,
  event-linked forms, history, export worker and download grant paths, media,
  realtime subscriptions and in-flight reads. Apply and qualify the same
  authoritative deny boundary everywhere; verify no cached or stale disclosure.
- Add actual PostgreSQL HTTP controls with two independent creators, a teacher
  and each applicable administrative role and grant combination. Check normal
  shared positive controls, owner-only negatives, owner preservation, public
  response continuity, attempted self-grant bypass, cross-tenant denials,
  revocation, existing export grants, stale revision and concurrent updates.
- Preserve the canonical route and OpenAPI inventories, security classification,
  migration controls, UI/browser coverage and user-facing transparency on the
  final combined candidate.
- Decide any school-required sharing policy with the authorized owner; no
  emergency bypass is introduced here. Verify persisted role reclassification,
  all dual-role cases, and no cross-scope or stale authority disclosure.
- Run builds, native migration and tests, real Chromium/WebKit and all required
  PR checks. No verification credit is claimed merely from this patch.

The application restriction is not encryption against infrastructure or
database operators. No production deployment, gate waiver, merge, or release
approval is authorized by this work.
