"""Emit admission metadata for the exact reviewed pack without executing its rules."""
import io
import json
import re
import subprocess
import sys
import tarfile
from collections import Counter
from pathlib import PurePosixPath

from verify_opengrep import LEVELS, RULES, RULE_INVENTORY, inventory_digest, require


def register(checkout):
    # Read immutable Git objects. This extractor is specific to this pin's declaration layout.
    data = subprocess.check_output(["git", "-C", checkout, "archive", "--format=tar",
                                    RULES, "csharp", "javascript", "typescript"])
    rows = []
    levels = {}
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for member in archive:
            path = PurePosixPath(member.name)
            if not member.isfile() or path.suffix not in (".yaml", ".yml"):
                continue
            text = archive.extractfile(member).read().decode("utf-8").replace("\r\n", "\n")
            blocks = re.split(r"(?m)^ *- +id: *", text)[1:]
            require(blocks, "unrecognized declaration layout")
            for block in blocks:
                local_id = block.split()[0]
                key = ".".join(("opengrep-upstream", *path.parts[:-1], local_id))
                severity, = re.findall(r"(?m)^ +severity: +(\w+)", block)
                level = LEVELS[severity]
                require(levels.setdefault(key, level) == level, "conflicting severity")
                terms = re.findall(r"(?m)^ +license: +(.+)$", block)
                require(terms in ([], ["Commons Clause License Condition v1.0[LGPL-2.1-only]"]),
                        "unreviewed license field")
                rows.append({"path": member.name, "id": local_id, "descriptor": key,
                             "severity": severity, "licenseSource": "metadata" if terms else "root-only",
                             "interfileRequested": bool(re.search(r"(?m)^ +interfile: true$", block))})
    require(len(rows) == 264 and inventory_digest(levels) == RULE_INVENTORY, "unexpected pinned pack")
    counts = Counter(row["descriptor"] for row in rows)
    for row in rows:
        row["definitions"] = counts[row["descriptor"]]
    return {"repository": "https://github.com/opengrep/opengrep-rules", "revision": RULES,
            "ruleInventorySha256": RULE_INVENTORY, "license": "LGPL 2.1 with Commons Clause v1.0",
            "licensor": "Semgrep, Inc.", "adoption": "BLOCKED", "policy": "docs/security/opengrep.md",
            "declarations": sorted(rows, key=lambda row: (row["path"], row["id"]))}


if __name__ == "__main__":
    print(json.dumps(register(sys.argv[1]), indent=2))
