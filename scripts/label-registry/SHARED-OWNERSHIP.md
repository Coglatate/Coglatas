# Shared ownership proposal for initial review labels

The existing `automationOwner` remains `initial-issue-triage` for
`review: required`. Existing issue-event and issue-migration adapters continue
using that field. The optional `automationOwners` pair explicitly identifies
the additional `initial-pr-triage` owner for that one label. The schema and
validator reject this field on other labels, reject an incomplete or different
pair, and require both issue and pull-request namespace applicability.

`ownership.is_owner` provides a narrow helper used by the initial PR operation
and PR migration policy checks. The
caller must separately verify active registry and label lifecycle, namespace
protection and applicability, repository identity, authenticated event
provenance, current policy revision, and write preconditions. The helper is not
an event authenticator, does not enable a workflow, and does not grant label
removal or merge authority. This policy and helper do not authorize any PR label
write, batch plan, or event receiver.

This registry change alters the registry fingerprint. Do not merge it while a
review-attention creation plan bound to the previous registry is awaiting
approval or execution. Complete and verify the earlier plan first, or obtain
new approval for a freshly generated plan. PR owner activation remains subject
to the owner-approved policy and a separately qualified trusted event bridge.
