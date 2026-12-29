"""Generate review artifacts to stdout only, including synthetic persisted-key controls."""
from pathlib import Path
import argparse
import csv
import json
import re
import sys

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root))
from registry import CATALOG, Kind, index
from contract_review import review

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--openapi", type=Path, help="Optional generated OpenAPI 3.1 document")
parser.add_argument("--check", type=Path, help="Compare a previously emitted review bundle")
args = parser.parse_args()

entries = index(CATALOG)
keys = sorted(k for kind, k in entries if kind == Kind.CAPABILITY)
names = {key: "".join(part.title() for part in re.split("[._]", key)) for key in keys}
if len(set(names.values())) != len(keys):
    raise ValueError("binding collision")

with (root / "operations.csv").open(encoding="utf-8") as source:
    operations = sorted(csv.DictReader(source), key=lambda row: row["operation"])
from mappings import validate

refs, dynamic = validate(entries, operations)

def classify(key):
    return "catalogued" if key in keys else "unknown"

synthetic = [*keys, "Project.Create", "project.create ", "sample.future"]
if [classify(k) for k in synthetic] != ["catalogued"] * len(keys) + ["unknown"] * 3:
    raise ValueError("unexpected normalization")

bundle = {
    "synthetic": [dict(key=key, classification=classify(key)) for key in synthetic],
    "csharp": "internal static class ObservedKeys {\n" + "".join(
        f'    internal const string {names[k]} = "{k}";\n' for k in keys) + "}\n",
    "typescript": "export type ObservedKey = " + " | ".join(map(json.dumps, keys)) + ";",
    "localization": ["iam.capabilities." + key for key in keys],
    "documentedConsumers": refs,
    "dynamic": dynamic,
    "operationKeys": {row["operation"]: row["delegated_keys"].split("|")
                      for row in operations if row["delegated_keys"] and row["operation"] not in dynamic},
    "noOperationRow": sorted(set(keys) - set(refs)),
    "review": review(entries, operations, args.openapi),
}
if args.check and json.loads(args.check.read_text(encoding="utf-8-sig")) != bundle:
    raise ValueError("review consumer bundle drift")
print(json.dumps(bundle, indent=2, sort_keys=True))
