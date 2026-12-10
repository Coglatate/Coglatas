#!/usr/bin/env python3
"""Run the immutable Main lint policy with native message capture only."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import subprocess

RUNNER_BLOB = "be5f958ccce15e4eb77ca53f8aa06c2ba84e99ac"
RELATIVE = "tools/frontend-inspections/run.mjs"
ANCHOR = "const eslintResults = await eslint.lintFiles(eslintTargets);"
CAPTURE = "\n// Preserve the exact ESLint message stream used by the ratchet. SARIF is a\n// presentation format and is not the authoritative count denominator.\nawait writeFile(\n  path.join(artifactsRoot, 'eslint-native.json'),\n  JSON.stringify({\n    schema: 1,\n    files: eslintResults.map((result) => ({\n      path: path.relative(repoRoot, result.filePath).split(path.sep).join('/'),\n      messages: result.messages.map((message) => ({\n        ruleId: message.ruleId ?? null,\n        fatal: message.fatal === true,\n        severity: message.severity\n      }))\n    }))\n  }),\n  'utf8'\n);\n"


def prepare(root: Path, expected_base: str) -> tuple[Path, str]:
    if not re.fullmatch(r"[0-9a-f]{40}", expected_base):
        raise ValueError("Expected full Main control SHA")
    def git(*args: str) -> str:
        return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()

    runner = root / RELATIVE
    if git("rev-parse", "HEAD") != expected_base:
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--expected-base", required=True)
    args = parser.parse_args()
    root = args.root.resolve()
    cwd, source = prepare(root, args.expected_base)
    result = subprocess.run(
        ["node", "--input-type=module", "-", "--enforce"],
        cwd=cwd, input=source, text=True, check=False,
    )
    if subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip() != args.expected_base:
        raise ValueError("Main control revision changed during qualification")
    if subprocess.check_output(["git", "-C", str(root), "hash-object", str(root / RELATIVE)], text=True).strip() != RUNNER_BLOB:
        raise ValueError("Main runner changed during qualification")
    raise SystemExit(result.returncode)
