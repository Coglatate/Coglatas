# Label governance registry

`registry.json` is an active registry with per-label lifecycle status. The
initial issue labels `review: required`, `review-type: triage`, and
`status: needs-triage` identify `initial-issue-triage` as their narrowly scoped
owner. Two review-attention entries are also active: `outstanding-request` is
owned by `review-request-attention`, and `unresolved-conversations` by
`review-thread-attention`. All other labels remain proposed. Namespace-wide
`autoAssignable` defaults remain false; these exact per-label ownership grants
do not authorize other labels, removal, or workflow activation. Each workflow
has separate controls. Registry activation alone does not create labels or
establish live operation. Existing native rules, checks, and review policy
remain authoritative.

`legacy-dispositions.json` records all 56 labels observed on 2026-12-23. Target
names are suggestions only, and `mutationApproved: false` means this file does
not by itself authorize a migration. Operational selectors are retained as
compatibility labels. Suggested many-to-one or one-to-many mappings require
item-level evidence; ambiguous labels require manual investigation. The user has
permitted removal of existing labels that become unnecessary, but deletion still
requires the dependency audit, migration, verification, and safety gates in the
migration plan. External consumers and branch-protection details are currently
not fully observable. Do not delete labels based solely on this file.

Priority, severity, and risk describe different concepts. The `review` namespace
has exactly one state only for an applicable open item; derived review and
attention labels must be based on actual evidence and may not override native
GitHub rules. Closed and merged items do not become active review obligations.
Namespace defaults apply to both issue and PR labels pending a reviewed policy.
The initial issue adapter is limited to fresh opened events and must be enabled
separately. It does not establish live synchronization or organization inheritance.
Repository-specific definitions and shared organization inheritance require a
separate reviewed extension model; `organizationInheritance` records the
current absence of such a model.

Validate locally using an isolated Python environment with `jsonschema==4.26.0`
from `scripts/label-registry/requirements.txt`:

```sh
python3 scripts/label-registry/validate.py
python3 -B -m unittest discover -s scripts/label-registry -p 'test_*.py' -v
```

To compare a paginated REST label snapshot with the dispositions, pass
`--observed-labels PATH`. A successful check does not prove pagination
completeness, external dependency coverage, GitHub deployment, or migration
readiness. A changed label inventory must be investigated and explicitly
accounted for before any mutation.

For a non-executable sync proposal from a REST label snapshot:

```sh
python3 scripts/label-registry/plan_sync.py PATH > proposal.json
```

The proposal reports candidate creations and metadata updates, retains every
legacy label, and emits no deletions. Case-insensitive collisions and metadata
changes to protected controls are conflicts requiring investigation. This tool
cannot apply a plan. Capture the API response with verified pagination and
record its timing separately; a proposal is not an approval or a complete
migration plan.
