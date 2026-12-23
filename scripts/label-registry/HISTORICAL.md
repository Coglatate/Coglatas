# Historical additive proposal

`plan_historical.py` processes a captured REST issue-list array and produces
per-item candidate additions backed by existing legacy labels. It never changes
or removes labels. Ambiguous labels, unknown labels, missing work type and
unlabeled items are flagged. Existing `codex` labels do not establish trusted
automation provenance; that candidate is withheld. The report does not infer
review outcomes or classify historical items from text or file paths.
Where existing and candidate canonical labels would exceed a namespace's
single-value cardinality, the report preserves existing labels, withholds all
new candidates in that namespace, and includes their evidence for investigation.
It does not automatically resolve pre-existing conflicts.
Each item includes its captured identity, state, label names and update time as
pre-state evidence. Missing or malformed identity or timestamp is flagged. The
`preflight_item.compare` helper can compare it with separately supplied item
evidence, but a match does not prove that evidence was freshly fetched, lock
the item, authorize a mutation, or prevent a concurrent change after the read.

```sh
python3 -B scripts/label-registry/plan_historical.py issues.json > historical-proposal.json
```

The output is non-executable and is not a complete migration plan or permission
to mutate GitHub. Before applying any future plan, capture fresh item state,
review mapping ambiguity, complete the dependency audit and all approval,
concurrency, rollback, and verification gates.

The report includes SHA-256 digests of the parsed registry, dispositions, and
input array, plus a digest of the report before its `proposalSha256` field is
added. Digests use UTF-8 JSON with sorted object keys, compact separators, and
unescaped Unicode; array order remains significant. They make the same inputs
and report reproducible, but do not authenticate their origin, establish that a
capture is complete or current, or constitute approval to apply changes.

For a combined, read-only proposal from checkpointed inventory pages:

```sh
python3 -B scripts/label-registry/plan_verified_capture.py \
  --directory /path/to/private/inventory --repo Coglatate/Coglatas \
  --repo-id REPOSITORY_ID > /path/to/private/proposal.json
```

Obtain the repository ID independently. This checks the checkpoint pages and
uses those same in-memory records for the registry and item proposals; it does
not read the separate assembled JSON files. The report includes a projected
baseline with only the fields used for the proposal, omitting issue bodies,
titles, and other unused metadata; digests bind this projection. A label found on an item but absent
from the label snapshot stops the proposal for investigation. The report may
contain item numbers and labels and must be stored under appropriate access and
retention controls. It does not authenticate the manifests, guarantee complete
pagination or an atomic snapshot, or implement apply, rollback, review-policy
evaluation, approval, or migration. Verify fresh state and all other gates
before any future mutation.

The manually dispatched `Label Migration Dry Run` workflow on `main` executes
this capture and proposal with read-only GitHub permissions. It retains the
projected proposal and page manifests for seven days; raw captured pages and
issue bodies remain in the runner's temporary directory and are not uploaded.
The retained manifests record raw page hashes, but without the raw pages they
cannot independently verify those hashes. A successful run is not a complete
migration plan or authorization to change labels.
