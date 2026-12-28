# Read-only label inventory summary

This first inventory slice summarizes repository labels and the issue-list
endpoint (which also includes pull requests). It makes no GitHub mutations and
does not evaluate review state or certify migration readiness. Issue bodies and
other captured metadata can be sensitive; keep raw snapshots in approved storage
and do not commit or publish them without a separate review.

For example, with an authenticated `gh`, `jq`, and Bash, capture all pages:

```bash
set -o pipefail
gh api --paginate 'repos/Coglatate/Coglatas/issues?state=all&per_page=100' | jq -s 'add // []' > issues.json
gh api --paginate 'repos/Coglatate/Coglatas/labels?per_page=100' | jq -s 'add // []' > labels.json
python3 scripts/label-governance/summarize-inventory.py issues.json labels.json > summary.json
python3 -m unittest discover -s scripts/label-governance -p 'test_*.py'
```

Do not use output from a failed or interrupted capture. Capture times, the
repository identity, API failures, and pagination evidence must be recorded
separately; successful summarization cannot prove completeness. Concurrent
repository updates can also make the two snapshots inconsistent. Unknown labels
and duplicate item numbers are signals to investigate, not permission to remove
labels. REST issue listings do not supply the review, conversation, branch
policy, project, and external dependency evidence needed for a complete audit.

## Checkpointed capture

An alternative read-only collector follows each API `next` link, stores each
page and its checksum, and resumes from the last completed page after an
interruption. It uses sequential requests and bounded retry handling. Its output
has a configurable page budget per invocation (`--max-pages`, default 200); a
budget stop saves progress for a later run. Its output
directory must not be accessible to other users because issue bodies and other
metadata may be sensitive.

```bash
python3 -B scripts/label-governance/capture-inventory.py \
  --repo Coglatate/Coglatas --output /path/to/private/inventory
python3 -B scripts/label-governance/summarize-inventory.py \
  /path/to/private/inventory/issues.json /path/to/private/inventory/labels.json
```

Each category has a manifest with page URLs, counts, capture times, checksums,
and whether a terminal page was observed. A completed traversal is not a
transactional snapshot: independently compare counts, investigate duplicate
items, and account for concurrent changes. This captures only issue/PR listing
and labels, not the per-PR review, review request, conversation, ruleset,
Projects, or dependency evidence needed for the full audit. Store and retain
raw snapshots according to repository policy; do not commit them.

Before using the checkpoint pages as input to further analysis, verify them
against their manifests and an independently obtained repository ID:

```sh
gh api repos/Coglatate/Coglatas --jq .id
python3 -B scripts/label-governance/verify-inventory.py \
  --directory /path/to/private/inventory --repo Coglatate/Coglatas --repo-id REPOSITORY_ID
```

This local read-only check validates page digests, counts, identities, endpoint
shapes and duplicate records. It does not authenticate the manifests or prove
that all API pages were captured, that records remained stable during capture,
or that the inventory is ready for migration. It does not verify or reconstruct
the separate aggregate JSON files; use the verified page files as the evidence.

## PR review metadata capture

`capture-pr-reviews.py` reads paginated GraphQL PR records and bounded nested
review, current request, thread and filtered request/dismissal timeline
connections. It records page checksums and a
query fingerprint and resumes only when the repository and query still match.
A rate budget and `--max-pages` stop preserve the checkpoint. For example:

```sh
python3 -B scripts/label-governance/capture-pr-reviews.py \
  --repo Coglatate/Coglatas --output /path/to/private/pr-reviews --max-pages 200
```

The summary reports outer-page traversal, count agreement and every nested
connection that needs additional pagination. Exit status 2 indicates incomplete
queried connections or a count mismatch; it does not imply any GitHub mutation.
Even when those queried connections are complete, the capture is not atomic and
does not reconstruct review-request history or establish authorized reviewer
eligibility, branch-policy requirements, approval validity, or historical
review outcomes. GitHub's filtered timeline `totalCount` can include other event
types, so timeline coverage uses `hasNextPage` rather than comparing that count
to filtered nodes.
Do not assign labels or make merge decisions from raw submission counts.
