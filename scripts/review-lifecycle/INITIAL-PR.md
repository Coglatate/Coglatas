# Initial pull-request review labeling

`apply_initial_pr.run` provides an additive `review: required` operation for
fresh authenticated `opened` and `ready_for_review` events. It reads native PR
state and paginated issue labels, verifies immutable repository and PR identity,
head, event timestamp, draft status, lifecycle and live label metadata, and
rechecks before writing. It preserves existing review states and unrelated
labels. Drafts are skipped until a ready event. A write-ahead receipt callback
must succeed before the targeted addition. Uncertain outcomes and post-write
drift are reported without removal or retry.

This component is not connected to a production workflow. The repository trust
policy forbids `pull_request_target` and treats `pull_request` as untrusted;
a privileged PR-event workflow cannot be added under that policy. The current
registry also assigns `review: required` to issue triage, and its validator
rejects PR ownership. Activation requires a separately approved ownership and
validator policy that preserves issue automation, plus a trusted event bridge.

The `trusted_event=True` argument is an assertion from the future bridge, not
cryptographic proof of event authenticity. That bridge must authenticate the
GitHub event and its delivery, ensure replay protection and freshness, execute
only trusted default-branch code, validate the approved policy revision,
serialize conflicting item mutations, persist the receipt durably before the
write, provide least-privilege credentials and an emergency stop, and monitor
uncertain outcomes. It must not run PR-controlled code or interpolate PR text
into shell commands. The module has no privileged CLI or workflow. The
non-atomic API cannot prevent a concurrent change after the last read, and a
successful additive write cannot prove which actor added an identical label.
This component does not replace native branch protection or review decisions.
