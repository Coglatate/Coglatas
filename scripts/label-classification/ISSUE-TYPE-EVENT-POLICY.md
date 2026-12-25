# Proposed Issue Type event policy

This is a disabled contract for future review. It grants no authority and is not
consumed by a workflow or mutation executor. Only `issues.typed` and
`issues.untyped` are in scope; only `type: bug` and `type: feature` are possible
additions. Untyped or unsupported native types are unknown and must not cause
a guessed addition or deletion. Existing manual classifications are preserved.

Before an independently reviewed policy can be enabled, an implementation must
authenticate the GitHub event and immutable repository and issue identities,
bind the trusted default-branch checkout and policy revision, re-read complete
native type and label evidence, reject stale or conflicting evidence, and retain
a durable write-ahead intent before a targeted write. It must enforce an explicit
active registry owner, perform bounded retries only for safe reads, and report
uncertain writes without retrying them. A boolean supplied by an event payload or
caller does not establish trust or approval. An event workflow must not execute
untrusted PR code, and must pass the repository's existing security gates.

The existing operator executor's separately approved exact plan cannot be
self-approved by an event workflow. Activation, provisioning, event execution,
label removal and the repository switch each require their applicable review and
authorization. This contract does not change registry ownership or switch on
production writes.

## Draft event implementation

The separately gated `issue-type-event.yml` proposal supplies a trusted
`issues.typed`/`issues.untyped` event to the event executor. The checked-in
policy remains disabled, and `ISSUE_TYPE_EVENTS_ENABLED` must also be enabled
before either job can run. The current registry does not grant the required
`issue-type-classifier` ownership or make the type namespace auto-assignable.
The workflow uploads a run-specific intent artifact before the write job can
download and verify its digest, then rechecks native issue evidence and current
main before a targeted additive POST. The artifact records intent; an
interrupted write still requires live-state inspection. No removal is included.
Rerun attempts fail closed because a previous attempt may have written before
its outcome was recorded; recovery requires manual investigation and a new,
independently authorized operation rather than replaying the event.

The workflow trust registry permits only this workflow's `apply` job to use
`issues:write` for issue events; a separate validator requires the trigger set
to contain exactly `typed` and `untyped`. This scoped permission does not
activate the disabled event policy, authorize registry ownership, or resolve
interrupted writes. A future policy must explicitly approve the automatic
scope; operator per-item approval is not self-generated.
