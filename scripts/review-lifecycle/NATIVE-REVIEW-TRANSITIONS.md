# Inactive review lifecycle transitions

This executor is not connected to any workflow, service or CLI. It can replace
one automation-owned `review:` label with one currently observed native review
state, using an exact-label add followed by an exact-label removal. Existing
unrelated labels are preserved. Multiple or unrecognized review labels cause a
manual conflict. An add temporarily leaves both old and new lifecycle labels;
the durable PR fence must prevent another automation run while this occurs.
The operation is not atomic and no GitHub compare-and-swap exists.

The proposed future policy requires explicit exclusive review-namespace ownership,
manual assignment disabled, canonical active label ownership, matching live
metadata, and a trusted durable ledger that atomically establishes an adoption
receipt and acquires a per-PR fence. The current registry does not activate this
policy. In particular, an existing label, its spelling, or a past observation is
not proof that automation owns it. The host must independently verify historical
write provenance or a separately approved adoption decision and must maintain
exclusive writer control; the callback acknowledgement alone cannot prove this.

Each targeted API operation has a durable before and after receipt. A failed
receipt, mismatch, API exception, or interruption after the fence leaves the PR
fenced for operator investigation, even if one write succeeded. Never retry or
release the fence based on an assumed outcome. Exact pinned main and registry,
live label metadata, native review evidence, and all current labels are checked
before each intent and again after it, just before the write. Checks cannot stop
a human or external writer between validation and mutation, so exclusive writer
control and independent security qualification are deployment prerequisites.

The target state observes GitHub's native review decision. Approval does not
represent merge authorization or establish that conversations are resolved.
No policy, labels, service, switch, or production write is activated by this code.
