# Shared registration: own-survey authoring P0

Status: **PARTIAL IMPLEMENTATION / INTEGRATED FOR QUALIFICATION / MAIN HOLD / RELEASE_NO_GO**.

Ordinary students must be able to register from one shared link and create,
edit, publish and share their own Survey without Workspace administration.
This enrollment slice is default-off. The new boolean is versioned with link
settings and is never accepted from an anonymous registration request.
When enabled, only a dedicated workspace-scoped `survey.own.author` slot is
staged for the new account, in the existing enrollment transaction. System,
Tenant and Workspace roles remain unchanged. Existing links default to off.
Omitted settings changes retain the existing value. Revocation/expiry or
turning off a link prevents future grants; existing grants require explicit
revocation through the existing Tenant capability management path.

## Important boundary

The new capability is intentionally not consumed by Forms yet. Do not expose
it as a working feature in the Web UI or merge to Main/deploy this candidate before
the owner-constrained Forms authorization work is complete and qualified.
Do not map the key to `survey.manage`, `survey.questions.edit`,
`feedback.read.managed`, `feedback.export.aggregate`, Workspace
management, or general scope management.

## Remaining P0

- Reconcile with current Main without changing existing authorization.
- Implement a server-authoritative owner-constrained Workspace Survey
  catalogue/create/edit/version/publication/distribution path. On each request
  revalidate active Workspace membership, scope, current grant and persisted
  author. Never use client-supplied ownership. The catalogue must not reveal
  other authors' private forms; direct-ID operations must mask denial.
- Include own response read/export only with the same exact owner checks and
  correct durable download-time reauthorization. Do not broaden Event,
  Project, Group, template or workspace administration authority.
- Add an explicit localized opt-in to the manager link settings and grant
  administration/revocation UI, and confirm changed response projections.
- Run the integrated first-use browser case: two new ordinary students
  register from the same enabled link; each independently creates, edits,
  publishes and shares their own Form. Neither can manage the other's Form,
  answers or export. Verify disabled-link registration, direct-ID denial,
  cross-Tenant denial, stale/revoked grant and membership loss, and legacy
  invite compatibility. Test with disposable PostgreSQL, Chromium and WebKit.
- Complete migration/snapshot parity, source inventory, current-head CI and
  recovery qualification. No release approval implied.

The enrollment tests in this slice cover the dedicated grant and existing
roles. Source changes only; no local SDK/browser/database execution is claimed.


## Combined migration qualification follow-up

#3153 landed after the #3154 Main synchronization. The live snapshot includes
the opt-in boolean, but the previous combined target designer predates it.
Append a model-only checkpoint after both chains, with the exact current
snapshot as its target; no previous migration is edited. The index migration
round-trip now seeds the pre-policy shared-link relation using its actual
historical columns rather than the current EF mapping. A separate populated
native migration case checks default-off on upgrade, refusal to downgrade an
enabled policy, preservation after refusal and successful disabled rollback/
reapply. The Forms authorization, UI exposure and owner-isolation gates remain
open; this change does not consume the capability or enable the policy.
Hosted qualification is required for this exact candidate.
