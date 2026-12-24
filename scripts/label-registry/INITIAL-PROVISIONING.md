# Initial label provisioning

This tool proposes or creates only five initial review/triage labels in
`Coglatate/Coglatas`. It does not assign labels to items, update label metadata,
delete labels, or configure automated review behavior. The underlying registry
remains proposed; the plan itself is not approval.

Use the repository's pinned Python requirements and an authenticated `gh`
session with appropriate repository label administration permissions. Generate
and retain a plan without changing GitHub:

```sh
python3 -B scripts/label-registry/provision_initial.py > initial-plan.json
```

Review the exact definitions and fingerprint and obtain explicit approval for
that plan before applying it. Check repository identity, the execution budget,
and current permissions. Then preserve newline-delimited receipts in approved
storage:

```sh
set -o pipefail
python3 -B scripts/label-registry/provision_initial.py --apply \
  --plan-file initial-plan.json --approve-plan APPROVED_SHA256 --max-create 1 \
  | tee initial-receipts.jsonl
```

The default and example budget create at most one label. Up to five may be
specified if separately approved. The command stops on changed pre-state,
metadata conflicts, failed verification, or an uncertain write; it never
blindly retries a write. A partial run changes the fresh plan fingerprint, so
generate and review a new plan before resuming. Verify receipts and actual
repository labels; a matching label after an uncertain response does not prove
which actor created it. Repository state can change between reads and writes;
GitHub does not provide an atomic compare-and-swap for this operation.

Do not automatically delete created labels as rollback: another user or
automation may have begun using them. Investigate any rollback separately with
fresh dependency and usage evidence. This initial tool is not the item migration
executor, historical migration runner, or a replacement for the required live
canary, security, review, and reconciliation acceptance gates.
