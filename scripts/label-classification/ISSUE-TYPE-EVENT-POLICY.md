# Scoped Issue Type event policy

The exact active contract permits only the guarded operation when every other
gate is satisfied. The repository workflow switch remains independently
disabled. Only `issues.typed` and
`issues.untyped` are in scope; only `type: bug` and `type: feature` are possible
additions. Untyped or unsupported native types are unknown and must not cause
a guessed addition or deletion. Existing manual classifications are preserved.

Before the independently approved production writer can be enabled, it must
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
authorization. This policy does not switch on production writes.

## Event implementation

The separately gated `issue-type-event.yml` workflow supplies a trusted
`issues.typed`/`issues.untyped` event to the event executor. The checked-in
policy is active, and `ISSUE_TYPE_EVENTS_ENABLED` must also be enabled
before either job can run. Only the two exact native type labels carry the
`issue-type-classifier` owner; the type namespace remains non-auto-assignable.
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
enable the switch, authorize broader automation, or resolve interrupted writes.
Operator per-item approval is not self-generated.

The proposed per-label capability recognizes only active `type: bug` and
`type: feature` entries explicitly owned by `issue-type-classifier`; the
`type` namespace must remain non-auto-assignable. A bounded apply additionally
requires explicit repository selectors `ISSUE_TYPE_CANARY_TARGET_NUMBER` and
`ISSUE_TYPE_CANARY_EXPECTED_NATIVE_TYPE` (`Bug` or `Feature`). The event and
fresh native evidence must match both selectors; `untyped` remains no-add.
An actual fixture and its exact scope need separate approval before setting
any switch or selector. An artifact does not fence a later separate run after
an uncertain POST: stop the switch and investigate; unattended rollout needs
a durable cross-run per-issue fence and recovery mechanism first.
