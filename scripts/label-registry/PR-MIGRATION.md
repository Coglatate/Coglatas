# Bounded pull-request additions

This executor prepares individually selected, additive `review: required`
changes for open pull requests. It requires an active registry with the exact
approved shared issue/PR ownership pair, plus all other safeguards below.
A successful test, merged code, or registry policy alone is not approval for
any item or activation of an automated caller.

After policy approval, start from a current verified migration proposal and
individually review selected pull requests. Create a selection file with each
number and its full current head SHA:

```json
[{"number": 123, "headSha": "0123456789abcdef0123456789abcdef01234567"}]
```

Build the plan with `python3 -B scripts/label-registry/pr_migration.py
--build-plan --proposal-file proposal.json --selection-file selection.json`.
Review each selected item and all investigation flags, then obtain approval for
the exact plan fingerprint. A fingerprint itself is not approval. Keep plans
and receipts in approved private storage.

Apply an approved plan with `--apply --plan-file plan.json --approve-plan
APPROVED_SHA256 --receipt-file /private/path/batch.jsonl --max-items 1`.
The maximum batch is ten. The shared executor checks repository identity,
canonical label metadata, rate budget, item identity, state and labels before
writing. It verifies a clean checkout of remote main before the batch and
again before each write, so keep plans, receipts, and stop files outside the
checkout. It additionally checks the native pull-request identity, open state,
non-draft state and approved head SHA repeatedly and after each write. Existing
review states block selection. Each write has a flushed, exclusive receipt;
uncertain writes and postcondition drift interrupt the batch. No review approval
is inferred and no labels are removed.

Use `--stop-file /private/path/stop` to request a pause before a write, and
`--resume-from /private/path/batch.jsonl` with a new receipt file to continue a
fully completed partial batch. As with the issue executor, the stop check and
GitHub mutation are not atomic, and an uncertain outcome requires manual
reconciliation and a new reviewed plan. The capture is non-atomic; concurrent
changes can occur after the last read. This is not a complete active backlog
migration, ownership-aware rollback, or evidence of live production operation.

For future event integration, `PullRequestGitHub.issue(number)` obtains the
issue representation, paginated labels and native pull-request evidence;
`pr_evidence(item, current)` checks the selected identity, head and draft state.
These helpers do not authenticate an event, validate event freshness, or
authorize automatic writes. An event executor must establish those boundaries
and use an independently approved automation ownership policy.

## Exact active PR component plans

The operator mode supports one additive `component: export` or
`component: realtime` label per selected open PR. The native draft value,
head, base, changed files, and complete current labels are bound to the plan.
Quarantined PRs, the held canary target, pre-existing component labels, and
items without corroborating native paths are ineligible.

From a clean checkout of current main, supply a JSON array of selections in
the form `[{"number": 123, "label": "component: export"}]`. Keep selections,
plans and receipts outside the checkout.

```sh
python3 -B scripts/label-registry/pr_migration.py --build-component-plan \
  --selection-file /private/path/component-selection.json > /private/path/component-plan.json
```

Review the plan and obtain approval for its exact fingerprint before using
the existing apply command with the new plan file. The plan pins the registry,
legacy dispositions, rules, and complete native evidence. Applicable
component ownership and label metadata are checked again during apply.

Run the operator migration with exclusive production writer coordination.
The existing external-writer guard requires the operator's
`REVIEW_EXTERNAL_WRITERS_DISABLED=true` acknowledgement and independently
checks the known Actions writers. A credential unable to verify Actions
variables or workflow runs fails closed. The operator must also confirm
the disabled state of workers outside that inventory and serialize manual
writes. The acknowledgement alone does not satisfy the guard.

Apply uses the same bounded batch and write-ahead receipt mechanism as the
review migration. The component operation rechecks the approved state after
the write-ahead intent and verifies all prior labels plus the new one.
Continuation requires a qualified prior receipt and a new receipt file.

## Exact technical PR migrations

`--build-technical-plan open` and `--build-technical-plan closed` take a
selection file with an item number and sorted exact `add` list for each PR.
The mode is separate from earlier review and component plans. It supports up to
eight independently corroborated technical labels in one additive POST and
uses the same ten-item execution ceiling, durable receipts, stop gate and
continuation rules. Hold targets and uncertain writes remain fenced.

Only active, unprotected, manually assignable multiple-value namespaces in the
technical allowlist qualify. Current canonical and legacy namespace peers must
also have corroborating evidence. Closed PR additions require both native paths
and a retained exact legacy mapping. Each plan pins the selected definitions'
manual assignment rules, legacy dispositions, path rules and native pre-state.
It may survive unrelated changes while preserving apply-time revision checks.
Keep selections, exact plans and receipts outside the trusted checkout.
