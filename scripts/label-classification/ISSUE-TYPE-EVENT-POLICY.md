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
authorization. This contract neither changes registry ownership nor installs a
workflow or switches on production writes.
