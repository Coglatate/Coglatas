# Read-only PR classification prototype

This deterministic classifier proposes labels from repository paths and trusted
author metadata. It makes no GitHub calls or mutations,
and does not remove or replace manual labels. A trusted caller must fetch all
changed paths with pagination and set `filesComplete` truthfully. Partial,
unmapped, or empty file lists are marked for investigation. Title and body text
are intentionally not used. Dependabot provenance is proposed only when an
adapter verifies GitHub's author type and login.

```sh
python3 -B scripts/label-classification/classify.py evidence.json
python3 -B -m unittest discover -s scripts/label-classification -p 'test_*.py' -v
```

Example input shape:

```json
{"paths":[".github/workflows/ci.yml"],"filesComplete":true,"author":{"metadata_verified":true,"type":"User","login":"example"}}
```

Each path-derived candidate carries the specific evidence paths. The product
area rules use dedicated module directories in the application and Angular
source. The shared Angular projects directory has separate project and task
subdirectories, so a task-page change does not gain a project-area candidate
from its parent path. Shared code without a reviewed module boundary does not
produce an area candidate.

Classifications use the following repository evidence.

- Audit directories and exact authentication and capability-grant files support
  their component labels. Infrastructure, deployment, shared UI and runtime
  boundaries support additional architecture layers.
- Exact access-decision services support authorization. The invalidation
  publisher and current-state target resolvers support reauthorization.
  Dedicated Student Record field-access and data-classification policies,
  event participant editors, and the conversation read action support their
  corresponding component labels. Shared modules, including application
  startup with health routes, need more specific evidence.
- Source suffixes and specific manifests identify technologies. The Angular
  rules cover the active app and its Angular configuration. The JavaScript
  rules include npm manifests and lockfiles. PostgreSQL rules cover the
  provider-specific migration and integration-test directories.
- Scoped test files support unit, integration, architecture, acceptance,
  browser end-to-end and visual candidates. End-to-end candidates use exact
  known real-backend journeys because the browser test tree also contains
  mocked specs. A test-only work type requires
  every path in a complete file list to match a test category. Documentation-only
  work retains its separate whole-list check.
- Dedicated runner, merge-queue, cache, artifact restore and deployment files
  provide CI evidence. Specific accessibility, smoke and compatibility specs
  supply those test categories. Workflow changes alone do not imply test-only
  work or affect the repository's operational CI selectors.
- Hosted `src/Coglatas.Web/wwwroot/` output stays outside source-path rules.
  Its presence keeps an item eligible for further investigation. Native PR
  capture includes deleted paths and both sides of renames. A guarded apply
  requires complete file and label pagination.

One PR can have evidence for several technologies, layers or components.
The guarded event worker still needs approved per-label ownership and
preserves its existing same-namespace conflict checks. An evidence match
does not grant the worker permission to assign a label.

Path evidence cannot establish priority, severity, risk, approval, exemptions,
or protected operational controls. The classifier proposes labels only.
Live assignment still requires the guarded caller, active registry ownership,
and the applicable policy.

## Offline native issue type projection

`classify_issue_type.py` proposes `type: bug` or `type: feature` only when a
trusted caller supplies verified Bug or Feature evidence and a complete label
set. The user-provided organization screenshot also lists Task; no mapping is
established for it. Unknown types, incomplete evidence, legacy type labels and
conflicting existing classifications require human investigation. The GitHub
Issue Types API remains inaccessible to the current connection. This module is
not a live adapter and does not change labels or authorize migrations.

For a read-only single-issue observation using an authenticated `gh` session:

```sh
python3 -B scripts/label-classification/observe_issue_type.py --repo OWNER/REPO --issue NUMBER
```

The observation adapter rejects GraphQL errors and flags incomplete label connections. A null
issue type is unknown or unset, not proof of organization-wide visibility. It
produces no executable plan and does not change GitHub state.

## Guarded native issue-type assignment

`apply_issue_type.py` is an operator-only, single-item additive executor for a
verified native Bug or Feature type. The `type` namespace remains non-auto-
assignable; the two exact labels additionally require an active
`issue-type-classifier` owner. Actual execution requires a separately reviewed
registry policy, provisioned matching label metadata, and explicit approval for
the exact item plan. It never replaces or removes an existing manual label.

From a clean, reviewed checkout of the current main revision, with receipts and
plans outside the checkout, create a plan and review its issue identity, native
type, current labels, registry digest, and fingerprint:

```sh
python3 -B scripts/label-classification/apply_issue_type.py --number ISSUE \
  --revision MAIN_SHA > /private/path/issue-type-plan.json
```

After exact-plan approval, within fifteen minutes of planning, execute once:

```sh
python3 -B scripts/label-classification/apply_issue_type.py --number ISSUE \
  --revision MAIN_SHA --apply --plan-file /private/path/issue-type-plan.json \
  --approve-plan PLAN_SHA256 --receipt-file /private/path/issue-type-receipt.jsonl
```

The executor rechecks repository identity, complete native type and label
evidence, current main, registry ownership, metadata and pre-state; it creates
and fsyncs an exclusive receipt before a single additive POST. It does not
retry a write. An interrupted or uncertain write requires manual inspection of
the receipt and live issue before a new plan; the API offers no atomic label
compare-and-swap. A full 100-label connection with another page, partial GraphQL
response or insufficient API budget fails closed. An observation with no native
type, a conflicting canonical type, or an existing legacy type remains for
triage rather than receiving a guessed classification.

This operator path does not authenticate GitHub events or integrate a workflow.
Any event-driven caller requires its own trusted event boundary, independent
authorization and lifecycle reconciliation; it must not treat a passing CI run
or issue title/body as authorization. Native Issue Type API access may be
unavailable; errors leave labels unchanged.

See [ordinary PR label automation](ORDINARY-PR-LABELS.md) for the scheduled
qualification, additive writer, and operation and recovery steps.
