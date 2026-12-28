"""Lexical inventory. Unmatched routes require runtime descriptor reconciliation."""
import json
import re
from pathlib import Path

root = Path(__file__).resolve().parents[2]
p0 = json.loads((root / "docs/migration/avalonia/p0-operation-inventory.json").read_text())["operations"]
routes = []
for path in sorted((root / "src/Coglatas.Web/Controllers").rglob("*.cs")):
    source = path.read_text(encoding="utf-8-sig")
    prefix = re.search(r'\[Route\("([^"]+)"', source)
    for match in re.finditer(r'\[Http(Get|Post|Put|Delete|Patch|Head|Options)(?:\("([^"]*)")?', source):
        verb, template = match.groups()
        template = template or ""
        if prefix and not template.startswith(("/", "~/")):
            template = prefix[1] + "/" + template
        route = "/" + re.sub(r":[^}]+}", "}", template.strip("~/"))
        ids = [op["id"] for op in p0 if (verb.lower(), route) == (op["method"], op["path"])]
        routes.append(dict(source=path.name, line=source.count("\n", 0, match.start()) + 1,
                           method=verb, route=route, sentinels=ids))
calls = {}
for path in sorted((root / "src/Coglatas.Application").rglob("*.cs")):
    if "obj" in path.parts:
        continue
    for n, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), 1):
        for key in re.findall(r"CapabilityKeys\.(\w+)", line):
            calls.setdefault(key, []).append(f"{path.relative_to(root).as_posix()}:{n}")
print(json.dumps(dict(routes=routes, references=calls,
                      unresolved=[op["id"] for op in p0 if sum(op["id"] in r["sentinels"] for r in routes) != 1]),
                 indent=2))
