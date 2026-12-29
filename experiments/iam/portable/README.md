# ADR proposal for #3870 — keep decision types local for now

At eee4f56c, keep the experiment in the repository and defer extraction,
publication and production registration. The prototype uses the existing .NET
11 SDK and no additional packages. Run each command separately from the root.

```powershell
dotnet run --project experiments/iam/portable/world -p:BuildInParallel=false
dotnet run --project experiments/iam/portable/project -p:BuildInParallel=false
```

## Boundaries

- World → Decision → BCL. A realm and avatar come from the synthetic session.
  A room has an owner and a guest list. No GUID, persistence or web dependency.
- Project → Decision and Application → Domain. The application service resolves
  the authenticated actor and tenant. The operation type fixes the action.
  The adapter takes one options snapshot per check, without caching or issuing
  commands. Its source in the harness supplies synthetic DTOs through the real
  application interface. This tests projection only. It cannot establish that
  revocation, role resolution or tenant queries produced those DTOs correctly.
- Both consumers call CheckAsync. Treat only Allowed as positive. A timeout or
  declared dependency outage is indeterminate. Cancellation propagates even
  if a dependency returned success after cancellation. Unexpected exceptions
  propagate to the caller's failure boundary. Never retry writes here.

## Decision table for the preview

| Current options or event | Expected result |
| --- | --- |
| Ungrouped enabled, requested visibility allowed | Allowed |
| Supplemental grant revoked, role still enables ungrouped | Same positive input as above |
| Only group A survives, visibility allowed | Allowed for A, forbidden for B and ungrouped |
| No path survives or visibility missing | Forbidden |
| Missing workspace or tenant membership | Hidden or membership unavailable respectively |
| Mismatched workspace response or new error code | Indeterminate |
| Authentication required or invalid lifecycle | Separate application precondition |
| Token cancelled before successful return | Cancellation |

A preview is advisory. The command must evaluate again inside the application's
mutation boundary and own validation, idempotency, audit and outbox effects.
No revision means unknown freshness. No path explanation is available for
Project. A partial explanation in World does not authorize inspection. A future
inspector must authorize both subject and resource before a bounded lookup,
withhold hidden identities and disclose only independently permitted paths.
Keep paging and inspection separate as proposed in ../contract.ts.

Leave Core Allow, Deny, Redacted, ReadOnly and ModuleDisabled with the product.
A three-way internal result cannot encode field disclosure or module state.
No public serializer, route or Core mapping changes here.

## Alternatives and migration

In-process modules share the transaction and avoid version skew. An independent
IAM service would require a freshness protocol and failure handling across two
commit boundaries. Separately shipping all policy would couple products to
Coglatas relationships and database changes. A small shared package plus local
adapters merits reconsideration once another real consumer needs it. World
demonstrates compilation isolation only. Keep roles, registry, query filters,
HTTP failures, explanations and persistence local until reuse is demonstrated.

Before any split, require owner review, compatibility checks against both
consumers and a supported target framework matrix. Shadow a single read path
against the incumbent using the same input snapshot. Compare typed failures and
safe disclosures. Version breaking changes to decision cases as major changes,
pin each application's version independently and rehearse rollback to its
previous adapter and package. Today rollback simply removes this directory.
No runtime switches, schema changes or required CI jobs are involved.
