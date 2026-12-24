# Minimum label provisioning

`provision_minimum.py` is a bounded, creation-only operator tool for the three
initial review and issue-triage labels. It uses the repository registry for
metadata and the authenticated `gh` CLI for GitHub access. The repository is
hard-coded. It does not assign labels, modify existing metadata, remove labels,
or change rules or selectors.

Run `python3 scripts/label-registry/provision_minimum.py` for a live inventory
comparison. It emits a registry digest and per-label plan. A case collision or
metadata mismatch stops the entire run. `--apply` also requires the registry and
all three selected labels to have active lifecycle status. The registry in this change activates only the three selected labels. Activation
takes effect only after review and merge; changing a local file is not evidence
of approval.

When activation and deployment are approved, run from the reviewed trusted
revision, retain the JSON output as a receipt, and rerun to check for a no-op.
A failed or interrupted run can have created labels even when a post-write
verification failed. Inspect the actual inventory and the partial receipt before
retrying. Pagination is bounded to 100 pages; requests fail closed on errors
and do not automatically retry rate limits. The pre-write read and post-write
verification cannot prevent a concurrent actor from changing labels between API
requests. There is no automatic rollback. Never delete a label solely because
this tool created it: it may have acquired consumers in the meantime.

This does not complete P0-A: review and merge of this activation, broader namespace policy, remaining label provisioning, live verification, retries and operational
receipts remain open. It does not implement P0-B/C/D or a workflow.
