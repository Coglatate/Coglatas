#!/usr/bin/env python3
"""Run the immutable Main lint policy with native message capture only."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys

MAIN = "a173af80574fb8da4ff7802d7fc8ae492c3a96d1"
RUNNER_BLOB = "be5f958ccce15e4eb77ca53f8aa06c2ba84e99ac"
RELATIVE = "tools/frontend-inspections/run.mjs"
ANCHOR = "const eslintResults = await eslint.lintFiles(eslintTargets);"
CAPTURE = "\n// Preserve the exact ESLint message stream used by the ratchet. SARIF is a\n// presentation format and is not the authoritative count denominator.\nawait writeFile(\n  path.join(artifactsRoot, 'eslint-native.json'),\n  JSON.stringify({\n    schema: 1,\n    files: eslintResults.map((result) => ({\n      path: path.relative(repoRoot, result.filePath).split(path.sep).join('/'),\n      messages: result.messages.map((message) => ({\n        ruleId: message.ruleId ?? null,\n        fatal: message.fatal === true,\n        severity: message.severity\n      }))\n    }))\n  }),\n  'utf8'\n);\n"


def prepare(root: Path) -> tuple[Path, str]:
    def git(*args: str) -> str:
        return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()

    runner = root / RELATIVE
    if git("rev-parse", "HEAD") != MAIN:
        raise ValueError("Main control revision mismatch")
    if git("rev-parse", f"HEAD:{RELATIVE}") != RUNNER_BLOB or git("hash-object", str(runner)) != RUNNER_BLOB:
        raise ValueError("Main runner blob mismatch")
    source = runner.read_text(encoding="utf-8")
    if source.count(ANCHOR) != 1 or source.count("import.meta.url") != 1:
        raise ValueError("Unexpected control runner source")
    # Execute via stdin from the original inspection workspace. Preserve the
    # original module URL for path calculations and do not add a JS file to the
    # lint subjects. The sole extra operation serializes native messages.
    source = source.replace("import.meta.url", json.dumps(runner.as_uri()), 1)
    source = source.replace(ANCHOR, ANCHOR + CAPTURE, 1)
    return runner.parent, source


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    cwd, source = prepare(root)
    result = subprocess.run(
        ["node", "--input-type=module", "-", "--enforce"],
        cwd=cwd, input=source, text=True, check=False,
    )
    if subprocess.check_output(["git", "-C", str(root), "hash-object", str(root / RELATIVE)], text=True).strip() != RUNNER_BLOB:
        raise ValueError("Main runner changed during qualification")
    raise SystemExit(result.returncode)
