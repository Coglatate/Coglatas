# Workspace Survey owner privacy (P0)

**Draft implementation slice; NOT QUALIFIED; DO NOT MERGE; RELEASE_NO_GO.**

A student using the dedicated own-author capability needs a form-level option to
deny routine content access by both teachers and administrators. This candidate
introduces a single owner-only setting covering both classes of non-owner,
rather than a role-specific bypass. Existing records retain their legacy
sharing behavior until the creator explicitly opts out. No staff capability
is added and no existing grant is broadened. The public respondent surface is
not a private authoring surface and is unchanged.

The candidate adds a revision-checked creator-only settings endpoint, persisted
policy and rollback guard, and extra checks on the canonical Workspace catalogue,
form authorization, results/export admission, editor presence and draft hints.
The privacy setting is independent of the question publication version.
A localized settings panel and native owner/Workspace-admin HTTP regression cases are present as unexecuted source candidates.
The migration and model metadata require actual EF model parity and native
upgrade/downgrade testing.

## Required follow-up before any merge or exposure

- Qualify the newly added localized student-facing setting, current server
  revision, and combined teacher/admin choice in real browsers. Independent
  teacher/admin levels and any required classroom sharing policy need a
  separately reviewed policy design; do not imply either exists in this slice.
- Enumerate all alternate Form/Survey routes, search/metadata projections,
  event-linked forms, history, export worker and download grant paths, media,
  realtime subscriptions and in-flight reads. Apply and qualify the same
  authoritative deny boundary everywhere; verify no cached or stale disclosure.
- Add actual PostgreSQL HTTP controls with two independent creators, a teacher
  and each applicable administrative role and grant combination. Check normal
  shared positive controls, owner-only negatives, owner preservation, public
  response continuity, attempted self-grant bypass, cross-tenant denials,
  revocation, existing export grants, stale revision and concurrent updates.
- Update canonical route and OpenAPI inventories, security classification,
  migration controls, UI/browser coverage and user-facing transparency.
- Decide the school-required sharing and independent administrative access
  policy with the authorized owner; no emergency bypass is introduced here.
- Run builds, native migration and tests, real Chromium/WebKit and all required
  PR checks. No verification credit is claimed merely from this patch.

The application restriction is not encryption against infrastructure or
database operators. No production deployment, gate waiver, merge, or release
approval is authorized by this work.
