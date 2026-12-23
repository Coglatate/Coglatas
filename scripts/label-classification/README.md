# Read-only PR classification prototype

This deterministic prototype proposes labels from a small set of observed source
boundaries and trusted author metadata. It makes no GitHub calls or mutations,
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

Each path-derived candidate carries the specific evidence paths. The rules are
incomplete: issue forms, live Issue Type retrieval, Projects, PR links, dependency changes,
historical processing, manual-label reconciliation, review state, and GitHub
integration remain unimplemented. Nothing infers priority, severity, risk,
approval, exemptions, or protected operational controls from untrusted text.
No output is executable or authorized for live assignment.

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

The adapter rejects GraphQL errors and flags incomplete label connections. A null
issue type is unknown or unset, not proof of organization-wide visibility. It
produces no executable plan and does not change GitHub state.
