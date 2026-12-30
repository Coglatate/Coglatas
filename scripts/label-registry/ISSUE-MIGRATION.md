# Bounded issue-triage additions

This operator tool supports a narrow, human-selected, additive subset of active
issue migration. It does not automatically determine whether an existing issue
needs review: an authorized reviewer must inspect each selected issue and its
investigation flags. Only `review: required`, `review-type: triage`, and
`status: needs-triage` are allowed. Existing review, review-category and status conflicts stop
the affected selection. Pull requests, closed items, removals, protected
controls, review approvals and automated historical reconstruction are outside
its scope.

Start with a current, verified `label-migration-proposal` report and create a
human-reviewed JSON selection file. The following is a shape example, not a
recommendation to modify issue 123:

```json
[{"number": 123, "add": ["review-type: triage"]}]
```

Build a read-only plan with the repository's pinned Python requirements:

```sh
python3 -B scripts/label-registry/issue_migration.py --build-plan \
  --proposal-file proposal.json --selection-file selection.json > plan.json
```

The plan retains each captured pre-state, investigation flags and cardinality
conflicts, and binds the source proposal, registry, dispositions and selected
additions with a fingerprint. The source snapshot is non-atomic and its
manifest is not independently authenticated by this tool. A hash is not an
approval. Review the exact plan and obtain explicit approval for its fingerprint
before any apply. Keep the plan and receipts in approved private storage.

After approval and provisioning of all three canonical labels, a bounded canary
may be run from a reviewed trusted revision:

```sh
python3 -B scripts/label-registry/issue_migration.py --apply \
  --plan-file plan.json --approve-plan APPROVED_SHA256 --max-items 1 \
  --receipt-file /private/path/batch-1.jsonl
```

The default budget is one issue and the maximum is ten. Each issue is freshly
read and compared with its approved pre-state; repository identity and live
label metadata are rechecked before writing. The executor stops when core API
rate budget is low, after at most ten repository-label pages or five label
pages per issue. A stale item is skipped and
reported. A new, exclusive receipt file is flushed before each targeted
additive write. After recording intent, the executor rechecks repository,
label metadata, issue state, the stop switch, and that main has not changed
since the batch began. Apply requires a clean checkout of current remote main
at batch start and again immediately before each write. Keep generated plans,
receipts, and stop files outside that checkout. If the final trusted-revision
check changes or cannot establish current main, the executor records
`write-not-attempted` and closes a partial batch before the POST. The
checkpoint leaves that item pending. Other drift or a stop after intent
interrupts the batch for manual review.
Partial batches return a nonzero status. Continue only from a
fully completed partial-batch receipt, using the same plan and approval. For
the trusted-revision pause, continuation validates the exact intent and
nonattempt pair for the next approved item. Start from a clean, reviewed
current-main checkout and use a new receipt file. All normal repository,
policy, metadata and item checks run again.

For an operator-controlled pause, supply `--stop-file /private/path/stop` when
applying. Create that path to request a stop; the executor checks it before
each item, before the write-ahead receipt, and again after that receipt. A
missing parent directory or a switch read error interrupts the run.
Remove the switch only after reviewing the receipt and deciding to resume. The
check is not atomic with the GitHub write: a stop created after the final check
may not prevent the current request, and it cannot cancel an in-flight request.
The stop file must reside on storage visible to the running process.

To continue a completed partial batch:

```sh
python3 -B scripts/label-registry/issue_migration.py --apply \
  --plan-file plan.json --approve-plan APPROVED_SHA256 --max-items 1 \
  --resume-from /private/path/batch-1.jsonl --receipt-file /private/path/batch-2.jsonl
```

A receipt with an incomplete or uncertain write cannot be resumed
automatically. Inspect the current GitHub state and reconcile it under a new
reviewed plan. The receipt is local operator evidence, not an authenticated
GitHub transaction log. GitHub does not provide an atomic compare-and-swap for
labels; a concurrent update can occur after the last read. Post-write checks
report observable drift and leave all labels in place for investigation; they
cannot prove which actor added the same label.
Never use this receipt to remove labels automatically. A tested, conflict-aware
rollback and complete active or historical migration remain separate work.
