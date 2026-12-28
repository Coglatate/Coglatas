"""Run beside replay results. Reject missing, duplicate and unexpected effects."""
from pathlib import Path
import json
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from compare import CASES, check

codes = {
    "InvalidStateTransition": {"archive", "archived-grant"},
    "TenantMembershipRequired": {"lost-tenant", "inactive-user", "inactive-tenant"},
    "NotFound": {"lost-workspace", "platform-only", "other-tenant"},
}
expected = {key: (int(value == "allow"), None if value == "allow" else
                 next((code for code, ids in codes.items() if key in ids), "CapabilityDenied"))
            for key, _, value in CASES}
for engine in ("direct", "framework", "bridge", "typed"):
    root = Path(sys.argv[1])
    check(json.loads((root / (engine + ".json")).read_text()))
    rows = json.loads((root / (engine + "-effects.json")).read_text())
    actual = {r["id"]: (r["count"], r["code"]) for r in rows}
    if len(rows) != len(expected) or actual != expected:
        raise ValueError((engine, actual.items() ^ expected.items()))
    times = sorted(r["ms"] for r in rows)
    print(engine, len(rows), [times[int(p*len(times))] for p in (.5, .95, .99)])
