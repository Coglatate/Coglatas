"""Combine checked adapter decisions and corresponding persisted-effect counts."""
import json
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from compare import CASES, check

directory = Path(sys.argv[1])
report = {"candidate": sys.argv[2], "engines": {}}
for engine in ("direct", "framework"):
    rows = json.loads((directory / (engine + ".json")).read_text())
    check(rows)
    effects = json.loads((directory / (engine + "-effects.json")).read_text())
    if [r["id"] for r in rows] != [e["id"] for e in effects]:
        raise ValueError("unpaired effects")
    samples = []
    expected = {k: o for k, _, o in CASES}
    for row, effect in zip(rows, effects):
        if effect["count"] != int(row["outcome"] == "allow"):
            raise ValueError("unexpected effects")
        if not math.isfinite(effect["ms"]) or effect["ms"] <= 0:
            raise ValueError("invalid timing")
        samples.append(effect["ms"])
        effect.update(expected=expected[row["id"]], actual=row["outcome"])
    samples.sort()
    report["engines"][engine] = {
        "nearestRankMs": {str(p): samples[math.ceil(len(samples)*p/100)-1] for p in (50, 95, 99)},
        "rows": effects,
    }
print(json.dumps(report, indent=2))

