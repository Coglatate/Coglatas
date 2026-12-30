# Read-only label registry audit

`audit_drift.py` compares a paginated label snapshot with the proposed registry
and legacy dispositions. It reports candidate creations and metadata updates,
case collisions, unknown labels, and expected legacy labels missing from the
snapshot. It never writes to GitHub or proposes deletion. Registry status is
reported explicitly; a proposed definition is not an approved live policy.

```sh
python3 -B scripts/label-registry/audit_drift.py labels.json --output label-audit.json
python3 -B -m unittest discover -s scripts/label-registry -p 'test_*.py' -v
```

The workflow tests changes on PR and merge-group events. After merge, the
read-only audit is scheduled daily at 03:31 UTC and can be dispatched on main.
A failed API capture or validation produces a failed job and no successful
audit artifact. Unexpected labels, missing expected legacy labels, and protected
or case conflicts produce a report and exit status 2 for manual investigation.
Missing proposed canonical labels alone do not fail the audit while the
registry remains proposed. The job summary shows counts; the seven-day artifact contains
label names and the non-executable proposal. The GitHub label list is not a
transactional snapshot and this audit does not prove external dependency
coverage, approval, deployment, migration readiness or the safety of removing
any legacy label. GitHub schedules may be delayed or disabled; actual runs and
permissions must be verified after merge.
