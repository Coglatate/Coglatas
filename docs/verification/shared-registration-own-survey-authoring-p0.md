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

The enrolled capability is consumed by an owner-constrained Forms path. Verify
the combined browser, authorization and recovery gates before promoting this
candidate to Main or deploying it. The capability stays separate from
`survey.manage`, `survey.questions.edit`,
`feedback.read.managed`, `feedback.export.aggregate`, Workspace
management, or general scope management.

## Remaining P0

- Reconcile with current Main without changing existing authorization.
- Qualify the owner-only catalogue, editor, publication, response and export
  paths on the final combined revision. Exercise the existing Tenant grant
  revocation controls with the new grant and confirm response projections.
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


## Basic owner-only authoring slice

A separate current-state authority path now admits only active members with
an active dedicated grant in the exact active Workspace. The persisted creator,
Tenant, direct Workspace scope and Survey purpose are rechecked for direct-ID
access. Catalogue queries force creator and scope before pagination and bind
cursors to the actor; they do not project response counts or history authority.
Blank creation, basic metadata, and simple question draft read/replace/update
are the only extended operations. Existing broad edit/manage paths are unchanged.
No template/copy, Project/Group/Event, archive/history, advanced header/branch/
appearance, publish, response/export or navigation/toggle exposure is added.
A hosted native case covers own creation/edit, cross-author denial, unrelated
scope denial, grant revocation and membership removal. Actual execution and
publication/distribution authorization remain open.


## Combined rollback fixture isolation

The #3160 build-test receipts (49324858799 and 49324927005) identify the
populated Event-header downgrade probe as a cross-feature fixture conflict.
Its later synthetic tenant seeded a shared-registration link before requesting
an older Forms boundary, so the valid shared-registration retention guard
correctly refused first. Explicitly omit only that unrelated synthetic row in
the header-specific probe and assert the shared-link table is empty. Preserve
the default fixture, both historical header assertions, the independent
populated shared-link rollback tests and all production migration guards.
Fresh hosted verification is required.


## Owner-only basic publication and distribution slice

Extend only the direct, active Workspace Survey owned by the current author:
common version read/publish, revision-checked activation, reception settings,
public-code rotation and QR generation. Catalogue publication state and first
publication/metadata actions are projected for the owner's rows. Full editor and
manager authority remains the existing independent path. Header approval, archive
history, Event/Project/Group operations, templates, and results/exports retain
existing authority; owner-only branching is not enabled by this slice. Navigation
and registration-setting UI remain gated until the complete flow is qualified.
The native case now covers revision-checked publication, code/QR sharing,
reception, cross-author denial, stale revisions, and revocation of publication
access. No local SDK or native database execution; exact hosted qualification
and remaining own-results/export work are required.

## Owner results and registration settings

The owner-only Workspace projection now exposes blank authoring and the
active publication and results views through separate server-owned fields.
The existing manager path retains template selection, publication history,
header review and later-version authority. Read and CSV authorization reuse
the current scope, membership, grant and persisted creator checks. Durable
exports use the same checks at request, generation, status and download
boundaries, and retain the existing response and formatting restrictions.
The registration manager can opt into this policy at issuance or change it
under the versioned link settings. Changes affect subsequent registrations.

The native scenario now includes a real response and a durable export, denies
access to another author's published survey, and verifies that grant
revocation blocks a previously issued download. The shared-registration
browser lane exercises creation, editing, publication and response for two
accounts enrolled through the same link in both profiles. Exact hosted
qualification remains required.
