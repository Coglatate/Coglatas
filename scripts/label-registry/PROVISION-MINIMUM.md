# Minimum label provisioning

`provision_minimum.py` is a bounded, creation-only operator tool for the three
initial review and issue-triage labels. It uses the repository registry for
metadata and the authenticated `gh` CLI for GitHub access. The repository is
hard-coded. It does not assign labels, modify existing metadata, remove labels,
or change rules or selectors.

The `--group review-attention` option selects the outstanding-request and
unresolved-conversations labels together. Its plan includes both selected names
and is bound to the complete registry digest and current inventory. These labels
are currently proposed, so apply will fail until their registry activation has
been reviewed and merged. Activation changes the registry digest: generate a new
plan from the reviewed revision and obtain approval for that exact fingerprint
before applying. The group has a maximum creation budget of two; enabling label
creation does not itself enable or authorize item-labeling workflows.

For another coherent group, `--group selected --selection-file selection.json`
accepts a UTF-8 JSON array of 1 to 50 exact canonical registry names. It rejects
duplicates, case variants, unknown names and protected namespaces. Planning
may compare proposed definitions with live inventory, but apply requires the
registry and every selected definition to be active. The generated plan records
the exact sorted selection and binds it to the full registry digest, repository
identity and current inventory. After any activation or inventory drift, create
a fresh plan and obtain explicit approval for its new fingerprint. Use the
same selection file at apply; the maximum `--max-create` is the smaller of the
selection size and 50. The creation command and exclusive durable receipt
requirements below apply equally to this group. Selection does not authorize
assignment, metadata updates, protected labels, deletion or namespace policy
changes.

Use `--group manual-controls` to prepare the exact protected group
`control: do-not-merge`, `control: manual-review` and
`control: security-review` from clean, current main. This group requires
manual-only definitions and binds the proposal to main and the registry.
Before activation, record which repository, organization and integration
consumers enforce the existing selectors. Keep those selectors and their
behavior in place. Creation requires reviewed registry activation, a fresh
exact plan and explicit approval of its fingerprint. Save the plan and receipt outside
the worktree so the clean checkout can be verified. The operator tool only
creates definitions. Applying a control to an item or changing merge
enforcement requires separate authorized work.

Run `python3 scripts/label-registry/provision_minimum.py > plan.json` for a live
inventory comparison. It emits the exact definitions, repository identity,
registry digest, and a reproducible plan fingerprint. A case collision or
metadata mismatch stops the entire run. `--apply` also requires the registry and
all selected labels to have active lifecycle status. Activation
takes effect only after review and merge; changing a local file is not evidence
of approval.

When activation and the exact plan fingerprint are approved, run from the
reviewed trusted revision with `--apply --plan-file plan.json --approve-plan
PLAN_SHA256 --max-create 1 --receipt-file /private/path/receipt.jsonl`.
The new receipt file is created exclusively and flushed before each write.
The default creation budget is one; the hard maximum is the selected group size
and never more than 50. The command
rechecks the plan against current state before any mutation. A partial batch
returns a nonzero exit and requires a new plan and approval to continue. Run
again with a fresh plan to verify a no-op after completion.
A failed or interrupted run can have created labels even when a post-write
verification failed. Inspect the actual inventory and the partial receipt before
retrying. Pagination is bounded to 100 pages; reads use bounded retries, while
writes are never automatically retried. The pre-write read and post-write
verification cannot prevent a concurrent actor from changing labels between API
requests. There is no automatic rollback. Never delete a label solely because
this tool created it: it may have acquired consumers in the meantime.

This does not complete P0-A: review and merge of this activation, broader namespace policy, remaining label provisioning, live verification, retries and operational
receipts remain open. It does not implement P0-B/C/D or a workflow.
