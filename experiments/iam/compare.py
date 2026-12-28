"""Independent project-create fixtures and adapter result checks. Python 3.10+."""
import argparse
import json
from pathlib import Path
import re
import sys

# Each row is an independent scenario with a fixed clock and valid request body.
# Expectations are hand-authored, never computed from the evaluator under test.
BASE = dict(tenant="T", workspaceTenant="T", tenantActive=True, userActive=True,
            tenantMember=True, workspaceRole="member", platformAdmin=False,
            workspaceState="active", group=None, managedGroup=None,
            createWorkspace="absent", createTenant="absent",
            visibilityGrant="absent", visibility="MembersOnly")
CASES = [
    ("readonly", dict(workspaceRole="readonly"), "deny"),
    ("adviser", dict(workspaceRole="adviser"), "deny"),
    ("grant-group", dict(createTenant="active", group="B"), "allow"),
    ("dual-expiry", dict(createTenant="active", createWorkspace="expires-now"), "allow"),
    ("archived-grant", dict(workspaceState="archived", createTenant="active"), "deny"),
    ("group-private", dict(group="A", managedGroup="A", visibility="Restricted"), "deny"),
    ("group-private-grant", dict(group="A", managedGroup="A", visibility="Restricted", visibilityGrant="active"), "allow"),
    ("ordinary", {}, "deny"),
    ("owner", dict(workspaceRole="owner"), "allow"),
    ("admin", dict(workspaceRole="admin"), "allow"),
    ("workspace-grant", dict(createWorkspace="active"), "allow"),
    ("tenant-grant", dict(createTenant="active"), "allow"),
    ("group-bound", dict(group="A", managedGroup="A"), "allow"),
    ("other-group", dict(group="B", managedGroup="A"), "deny"),
    ("unbound", dict(managedGroup="A"), "deny"),
    ("revoked", dict(createWorkspace="revoked"), "deny"),
    ("remaining-role", dict(createWorkspace="revoked", workspaceRole="admin"), "allow"),
    ("remaining-tenant", dict(createWorkspace="revoked", createTenant="active"), "allow"),
    ("remaining-group", dict(createWorkspace="revoked", managedGroup="A", group="A"), "allow"),
    ("at-expiry", dict(createWorkspace="expires-now"), "deny"),
    ("at-start", dict(createWorkspace="starts-now"), "allow"),
    ("future", dict(createWorkspace="future"), "deny"),
    ("archive", dict(workspaceRole="owner", workspaceState="archived"), "deny"),
    ("inactive-user", dict(userActive=False, workspaceRole="owner"), "deny"),
    ("inactive-tenant", dict(tenantActive=False, workspaceRole="owner"), "deny"),
    ("lost-tenant", dict(tenantMember=False, createWorkspace="active"), "deny"),
    ("lost-workspace", dict(workspaceRole=None, createTenant="active"), "deny"),
    ("platform-only", dict(platformAdmin=True, workspaceRole=None), "deny"),
    ("other-tenant", dict(workspaceTenant="U", workspaceRole="owner"), "deny"),
    ("visibility-only", dict(visibility="Restricted", visibilityGrant="active"), "deny"),
    ("create-only", dict(visibility="Restricted", createTenant="active"), "deny"),
    ("both", dict(visibility="Restricted", createTenant="active", visibilityGrant="active"), "allow"),
    ("role-visibility", dict(visibility="Restricted", workspaceRole="admin"), "allow"),
]

KEYS = {
    "WorkspaceCreate": "workspace.create",
    "SurveyOwnAuthor": "survey.own.author",
    "ProjectCreate": "project.create",
    "ProjectVisibilityManage": "project.visibility.manage",
    "AuditView": "audit.view",
    "AuditReview": "audit.review",
    "AuditApprove": "audit.approve",
    "AuditExport": "audit.export",
    "AuditSensitiveMetadataView": "audit.sensitive_metadata.view",
    "RealtimeOutboxReplay": "realtime.outbox.replay",
}


def check_keys(path):
    source = path.read_text(encoding="utf-8-sig")
    pairs = re.findall(r'^\s*public const string (\w+)\s*=\s*"([^"]+)";', source, re.M)
    if len(pairs) != len(KEYS) or dict(pairs) != KEYS:
        raise ValueError("CapabilityKeys literal inventory drift")


def check(rows):
    expected = {key: outcome for key, _, outcome in CASES}
    if not isinstance(rows, list):
        raise ValueError("expected a JSON array")
    mismatches = []
    for row in rows:
        if not isinstance(row, dict) or set(row) != {"id", "outcome"}:
            raise ValueError("invalid result fields")
        key = row["id"]
        if not isinstance(key, str) or key not in expected:
            raise ValueError("duplicate or unknown id")
        if row["outcome"] != expected.pop(key):
            mismatches.append(key)
    if mismatches or expected:
        raise ValueError(f"mismatches={mismatches}, missing={sorted(expected)}")


def self_test():
    rows = [dict(id=k, outcome=o) for k, _, o in CASES]
    rows.sort(key=lambda row: row['outcome'], reverse=True)
    good = next(i for i, row in enumerate(rows) if row['outcome'] == 'allow')
    rows[1], rows[good] = rows[good], rows[1]
    check(rows[::-1])
    for bad in (rows[1:], rows + rows[:1], rows + [dict(id="unknown", outcome="deny")],
                [dict(rows[0], outcome="allow")] + rows[1:],
                [dict(rows[1], outcome="deny")] + rows[2:] + rows[:1],
                [dict(rows[0], outcome="unavailable")] + rows[1:],
                [dict(rows[0], extra=True)] + rows[1:]):
        try:
            check(bad)
        except ValueError:
            continue
        raise AssertionError("invalid output accepted")
    print(f"{len(rows)} fixtures, 7 negative controls passed. No engine executed.")


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--self-test", action="store_true")
    mode.add_argument("--export", action="store_true")
    mode.add_argument("--check", type=Path)
    mode.add_argument("--keys", type=Path)
    args = parser.parse_args()
    if args.export:
        print(json.dumps([dict(id=k, inputs=BASE | patch) for k, patch, _ in CASES], indent=2))
    elif args.check:
        check(json.loads(args.check.read_text(encoding="utf-8")))
        print("All adapter outcomes matched the fixture table.")
    elif args.keys:
        check_keys(args.keys)
        print(f"{len(KEYS)} public literal keys matched.")
    else:
        self_test()


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as error:
        sys.exit(str(error))
