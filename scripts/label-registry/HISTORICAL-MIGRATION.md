# Legacy-label additive migration

`historical_migration.py` applies human-selected, evidence-backed type labels
to closed issues or closed/merged pull requests. A batch contains only one kind
and supports `type: enhancement` and `type: dependency`. It preserves every
existing label, does not assign active review states, and never reconstructs a
past review outcome. Existing `type:` classifications and unresolved
cardinality conflicts stop selection. A legacy source for every addition must
still appear on the item and map to that target in the bound dispositions.
Investigation flags are retained for individual human review, not ignored.

Each selected canonical definition must already be active, manually
assignable, provisioned with matching metadata and explicitly approved for the
affected item plan. This executor only applies labels that already exist. No
history is migrated merely by merging the implementation.

From a reviewed trusted revision, prepare a selection from a fresh verified
`label-migration-proposal` capture. For example, the following is a shape only,
not a recommendation to label issue 123:

```json
[{"number": 123, "add": ["type: enhancement"]}]
```

```sh
python3 -B scripts/label-registry/historical_migration.py --build-plan \
  --kind issue --proposal-file proposal.json --selection-file selection.json > plan.json
```

Review every item, its legacy evidence and investigation reasons, then obtain
approval for the exact `planSha256`. Apply from a clean checkout matching
remote main. Keep plans, receipts, and stop files outside the checkout:

```sh
python3 -B scripts/label-registry/historical_migration.py --apply \
  --plan-file plan.json --approve-plan APPROVED_SHA256 --max-items 1 \
  --receipt-file /private/path/historical-batch-1.jsonl
```

The shared executor bounds batches to ten, checks rate budget and live
metadata, rechecks each item immediately before writing, uses targeted
additions, persists the write-ahead receipt and verifies the observed result.
It supports `--stop-file` and continuation from a completed partial receipt
via `--resume-from`; see `ISSUE-MIGRATION.md` for details. A reopened item or
other changed pre-state is skipped. An interrupted or uncertain write cannot be
automatically resumed: inspect the item and receipt, then prepare a new plan.
GitHub does not offer atomic label compare-and-swap, so a race can still occur.
No automatic removal or rollback is implemented, and the existence of a receipt
does not prove which actor added a label. Store plans and receipts in approved
private storage and never delete a label solely from this receipt.
## Open enhancement issues

The same executor supports a separate, bounded add-only plan for up to ten open
issues with exact legacy `enhancement` evidence. Select only
`{"number": 123, "add": ["type: enhancement"]}` entries from a fresh verified
proposal. Use `--build-plan --kind issue --active-enhancement` with the usual
proposal and selection files. Existing type labels and competing legacy
work-type mappings prevent selection. A live issue with an assigned native
Issue Type or missing type evidence is ineligible. The plan preserves every existing label,
including `enhancement` and protected controls. Historical plans remain closed-only.

Apply using the normal exact-plan fingerprint, trusted checkout, and exclusive
receipt requirements. If the issue closes or its identity, last update, or
labels change before the write, the executor will not apply the stale selection.

## Closed and merged JavaScript pull requests

Use `--build-plan --kind pull-request --historical-javascript` with a fresh
verified proposal and explicit `tech: javascript` selections. Each PR needs
the exact legacy `javascript` label and complete native changed-file evidence
showing a JavaScript source path or npm manifest. The plan pins the PR head,
base, and full changed-path digest. Both approval and fresh matching evidence
are required at apply time. Missing pages, a changed head, or a conflict
stops the affected write. Existing labels are preserved.

## Closed duplicate issues

Use the same verified capture, with explicit
`{"number": 123, "add": ["resolution: duplicate"]}` selections and
`--build-plan --kind issue --historical-duplicate`. This mode plans up to 100
items and supports only the active, manually assignable duplicate resolution.
A native `DUPLICATE` closure and REST duplicate reason must agree. The APIs
must also agree on the repository and issue identity, closed state, last
update and complete label set. An existing canonical or conflicting legacy
resolution requires human review. PRs and other closure reasons are outside
this mode.

Obtain exact fingerprint approval after reviewing the selected issues and
apply using the same receipt, stop and continuation options. The executor
repeats the native evidence checks before writing and verifies the duplicate
closure and exact resulting labels afterward. Keep the capture, plan and
receipts outside the trusted checkout. Merging the executor does not authorize
a live migration.
