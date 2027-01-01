#!/usr/bin/env python3
"""Reject active Sonar scanner configuration in a checked-out candidate."""

import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath


SCANNER_CONFIG = re.compile(
    r"(?:^|/)(?:\.?sonarcloud\.properties|sonar-project\.properties|"
    r"sonar-scanner\.properties|\.sonarlint(?:\.json)?)(?:/|$)", re.I
)
SCANNER = re.compile(
    r"sonarsource/|\borg\.sonarsource\.|sonarcloud\.io"
    r"|\bsonar[-_.]?(?:scanner(?:-cli)?|qube|token|maven-plugin|host[-_.]url|project[-_.]key)\b"
    r"|\b(?:dotnet-sonarscanner|sonarqube-gradle-plugin|sonar-scanner-msbuild)\b"
    r"|\bSonarAnalyzer\.(?:CSharp|VisualBasic)\b"
    r"|\bsonar\.(?:projectKey|organization|host\.url|token|login)\b", re.I
)
MANIFEST = re.compile(
    r"(?:^|/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|"
    r"dotnet-tools\.json|packages\.lock\.json|packages\.config|"
    r"pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|"
    r"pyproject\.toml|requirements[^/]*\.txt|uv\.lock|go\.(?:mod|sum)|"
    r"Cargo\.(?:toml|lock)|Jenkinsfile|Makefile|Dockerfile(?:\.[^/]*)?|"
    r"[^/]+\.(?:csproj|fsproj|vbproj|props|targets|properties)|"
    r"renovate(?:rc)?\.json5?|\.renovaterc|dependabot\.ya?ml)$", re.I
)
WORKFLOW = re.compile(
    r"(?:^\.(?:github|circleci|azure|buildkite)/(?!ISSUE_TEMPLATE/).*\.ya?ml$|"
    r"(?:^|/)(?:\.gitlab-ci|azure-pipelines|bitbucket-pipelines)\.ya?ml$)", re.I
)
SCRIPT = re.compile(
    r"^(?:scripts|eng|ci|build|\.github/actions)/.*\.(?:sh|bash|ps1|cmd|bat|py|[cm]?js|ts)$", re.I
)


def violations(root, paths):
    for relative in sorted(paths):
        file = PurePosixPath(relative)
        if SCANNER_CONFIG.search(relative):
            yield f"{relative}: retired scanner configuration"
            continue
        active_script = SCRIPT.search(relative) and not (
            file.name.startswith(("test-", "test_"))
            or file.name.endswith((".test.mjs", ".test.cjs", ".node-test.mjs"))
            or relative == "scripts/ci/check-sonar-retirement.py"
        )
        if not (
            WORKFLOW.search(relative) or MANIFEST.search(relative) or active_script
            or relative.startswith("governance/") and "required" in file.name and file.suffix == ".json"
        ):
            continue
        path = root / relative
        if path.resolve() != root / relative or not path.is_file():
            raise ValueError(f"Expected an ordinary checked-out configuration file: {relative}")
        for number, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), 1):
            if line.lstrip().startswith(("#", "//")):
                continue
            if relative == ".github/workflows/workflow-static-analysis.yml" and line.strip() in {
                '- "scripts/ci/test-sonarcloud-routing.py"',
                "run: python3 scripts/ci/test-sonarcloud-routing.py",
            }:
                continue
            if SCANNER.search(line) or (WORKFLOW.search(relative) or "required" in file.name
                                      or MANIFEST.search(relative)) and re.search(r"\bsonar[-_. ]?cloud\b", line, re.I):
                yield f"{relative}:{number}: retired scanner or required-context marker"


def main():
    root = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else Path(__file__).resolve().parents[2]
    if len(sys.argv) > 2:
        raise ValueError("Provide at most one candidate checkout path")
    git = "/usr/bin/git" if os.name != "nt" else "git"
    revision = subprocess.check_output([git, "rev-parse", "HEAD"], cwd=root, text=True).strip()
    if os.getenv("GITHUB_ACTIONS") == "true" and revision != os.environ["GITHUB_SHA"]:
        raise ValueError("Sonar retirement check must run on the exact event checkout")
    if os.getenv("GITHUB_ACTIONS") == "true":
        dirty = subprocess.check_output([git, "status", "--porcelain", "--untracked-files=no"], cwd=root)
        if dirty:
            raise ValueError("Sonar retirement check must use an unmodified candidate tree")
    tracked = subprocess.check_output([git, "ls-files", "-z"], cwd=root).decode("utf-8")
    findings = list(violations(root, filter(None, tracked.split("\0"))))
    for finding in findings:
        print(f"{finding}. Remove the active Sonar integration and retain historical references in documentation.",
              file=sys.stderr)
    if not findings:
        print(f"PASS Sonar retirement source guard for {revision}")
    return int(bool(findings))


if __name__ == "__main__":
    sys.exit(main())
