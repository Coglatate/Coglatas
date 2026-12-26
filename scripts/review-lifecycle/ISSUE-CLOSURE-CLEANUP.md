# Closed issue label cleanup: inactive contract

Status: proposed only. This document grants no removal authority and installs no
workflow, switch, scheduled job, or API writer. Closed issues retain their labels.
The initial-issue adapter adds review, review-type, and status labels, but its
registry ownership identifies an automation, not ownership of a particular
label instance. Its receipts and current label state do not prove that a person
or another integration did not remove and re-add or adopt a label. Therefore a
past successful addition or present registry ownership alone is insufficient
for cleanup. Manual and unproven labels must be preserved.

A future implementation requires a separately reviewed, disabled-by-default
policy naming exact eligible labels and repository identity, plus explicit
approval before activation. It must provide all of the following before any
removal:

1. Authenticate the lifecycle event or obtain independently authenticated live
   evidence; bind immutable repository and issue identities, the exact policy
   and registry revisions, and a complete fresh observation that the item is an
   issue and remains closed. Reopening or incomplete evidence cancels cleanup.
2. Establish exclusive ownership for each individual label instance through an
   authoritative, durable, ordered history from its verified addition to the
   present, including all intervening removals, additions, adoption and ownership
   transfers. An explicit adoption record requires authenticated authority and
   scope. Gaps, unverified external writers, ambiguous ordering, expired history,
   unknown outcomes, and manual or shared ownership make that instance ineligible.
   A same-name label removed and re-added is a new instance, not inherited proof.
3. Use a durable, atomic per-issue fence shared by every participating writer;
   persist and read back a uniquely identified intent before each targeted
   removal. A lease alone cannot fence GitHub actors that ignore it, and GitHub
   label deletion has no conditional compare-and-swap. If all relevant writers
   cannot be controlled or an equivalent enforceable exclusion cannot be
   demonstrated, automatic cleanup remains disabled.
4. Under the fence, revalidate closure, identity, live labels, ownership proof,
   policy, pause state and revision immediately before each single-label delete.
   Never replace the full label set or remove an unproven label. Preserve an
   immutable outcome and verify postconditions. Unknown write outcomes block
   retries and subsequent dependent writes until independently investigated.
5. Retain intent, outcomes, ownership and fence history for a reviewed period
   sufficient to establish provenance; test crash recovery, lease expiration,
   concurrent manual re-addition, reopen races, partial evidence, adoption,
   external writes, stale policy, and uncertain API results. Rollout and any
   canary require separate authorization and a reversible operational plan.

The current system does not supply the exclusive-instance provenance or
cross-writer exclusion required above. This is a design boundary, not an
implemented cleanup operation or a claim that closed issues have been reconciled.

A disconnected prototype, `issue_closure_cleanup.py`, accepts an injected
verifier, ledger, revision guard and API. It has no CLI or workflow. Its
acknowledgements are interface contracts, not proof that an implementation is
durable, authenticated or exclusive. No production implementation of those
interfaces is supplied. The prototype checks a complete closed-issue snapshot
again after durable intent, removes exactly one eligible label, verifies the
result and requires a completion acknowledgement bound to both the plan and
observed poststate. Acquisition errors are treated as uncertain because a
fence may have been persisted. The host must actually preserve that fence;
an acknowledgement alone does not prove durable retention. Reopen or external-label
races after the last check cannot be prevented by GitHub's API; enforcing the
requirements above remains a deployment blocker.
