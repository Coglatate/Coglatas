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
