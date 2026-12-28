"""Controlled change in a disposable copy. Remove group-only inheritance."""
from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root))
import compare

changed = {"group-bound", "group-private-grant", "remaining-group"}
with tempfile.TemporaryDirectory() as directory:
    out = Path(directory)
    shutil.copytree(root / "casbin", out / "casbin", ignore=shutil.ignore_patterns("bin", "obj"))
    for name in ("graph.py", "engines.py", "sync.py", "compare.py"):
        shutil.copy(root / name, out)

    def edit(name, old, new):
        path = out / name
        source = path.read_text()
        if source.count(old) != 1:
            raise ValueError(old)
        path.write_text(source.replace(old, new))

    edit("casbin/policy.csv", "g, groupManager, creator, T/A\n", "")
    edit("graph.py", 'union("manager", "delegated", "group_manager")', 'union("manager", "delegated")')
    edit("graph.py", "(manager + delegated + group_manager)", "(manager + delegated)")
    for key in changed:
        line = next(line for line in (out / "compare.py").read_text().splitlines()
                    if line.startswith('    ("' + key + '"'))
        if '"allow"' not in line:
            raise ValueError(key)
        edit("compare.py", line, line.replace('"allow"', '"deny"'))

    subprocess.run(["dotnet", "run", "--", str(Path(sys.argv[1]).resolve() / "inputs.json"),
                    "../casbin.json"], cwd=out / "casbin", check=True)
    expected = {key: outcome for key, _, outcome in compare.CASES}
    actual = json.loads((out / "casbin.json").read_text())
    if {row["id"] for row in actual if row["outcome"] != expected[row["id"]]} != changed:
        raise ValueError("unexpected changed set")
    subprocess.run([sys.executable, "-B", "compare.py", "--check", "casbin.json"], cwd=out, check=True)
    subprocess.run([sys.executable, "-B", "engines.py", str(Path(sys.argv[1]).resolve())], cwd=out, check=True)
