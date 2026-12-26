# Guarded PR classification operation

`apply_pr_classification.py` reuses the existing deterministic classifier with
native PR author metadata and paginated changed-file and label evidence. It is a
library operation, not a webhook receiver or a production workflow. A trusted
worker must authenticate the raw event, bind the projected PR number, node ID
and head to its replay record, pin reviewed main, registry and rule revisions,
serialize per-item writes, enforce an emergency pause and durably retain the
write-ahead callback. Callback return values are not event authentication or
proof that a receipt is durable. No pull-request code or title/body is executed
or used as classification evidence.

The operation handles one targeted additive label per call and preserves
existing labels. A different existing value usually blocks the addition.
When `component` or `tech` permits multiple values, an addition can coexist
with peers only if every existing value is active, exactly matches a
canonical registry name and has complete current path evidence. Case and
spacing variants and unsupported values still block the addition. It fails closed on an
incomplete file/label traversal, PR identity, head or base drift, low API budget,
inactive registry ownership, protected namespaces, mismatched live definition,
or policy revision change. Verified Dependabot
provenance requires the native bot login, account type, and immutable account ID;
other bot identities are not inferred from titles, bodies, or dependency files.

After a durable intent callback, the operation repeats the complete evidence,
metadata and trusted-revision checks before posting one label. It does not
retry uncertain POSTs. GitHub has no atomic label compare-and-swap: a concurrent
actor can still change the item after the last read, and a postcondition or
interruption can leave an uncertain outcome requiring manual investigation.
The evidence fingerprint is not authorization or proof of exclusive ownership.
The file endpoint is limited to fewer than 3,000 changed files; oversized PRs,
event freshness, missed events, actor/installation permissions, durable receipt
recovery and scheduled repair must be handled by the future trusted worker.
For a rename, both the previous and current paths are classified. A missing
previous path or an unsupported file status fails the observation closed.

This operation does not provide PR review defaults, approval or merge
authorization, ownership-aware removal, historical migration, or event-driven
production verification. Unknown and unmapped files remain marked for triage.

The reviewed path rules include the application and web Realtime directories as
`component: realtime` evidence. This is an additive candidate only: the component
namespace and label must be separately approved, active, owned by `pr-path-classifier`,
auto-assignable, and match live metadata before any write. Existing manual component
classifications are preserved. This change does not activate the policy or worker.
