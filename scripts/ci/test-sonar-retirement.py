#!/usr/bin/env python3
"""Exercise retirement detection on an actual Git integration checkout."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SOURCE = Path(__file__).with_name("check-sonar-retirement.py")


class SonarRetirementTests(unittest.TestCase):
    def test_candidate_tree_includes_integrated_scanner_routes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.PIPE)

            def write(name, content):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content, encoding="utf-8")

            def scan():
                env = os.environ.copy()
                env.pop("GITHUB_ACTIONS", None)
                return subprocess.run(
                    [sys.executable, "-B", str(root / "scripts/ci" / SOURCE.name)],
                    env=env,
                    capture_output=True, text=True, check=False,
                )

            git("init", "-b", "base")
            git("config", "user.email", "wave0-fixture@example.invalid")
            git("config", "user.name", "Wave 0 fixture")
            git("config", "commit.gpgsign", "false")
            (root / "scripts/ci").mkdir(parents=True)
            shutil.copyfile(SOURCE, root / "scripts/ci" / SOURCE.name)
            write("docs/history.md", "Historical reference to sonarcloud.io")
            write(".github/workflows/coverage.yml", "# Coverage previously published to SonarCloud\nname: Coverage\n")
            write(".github/workflows/qodana.yml", "name: Qodana\nsteps:\n  - uses: JetBrains/qodana-action@v1\n")
            write("package.json", '{"devDependencies":{"eslint":"10.17.0","stylelint":"17.16.0"}}')
            git("add", ".")
            git("commit", "-m", "Retired candidate")
            base = git("rev-parse", "HEAD").strip().decode()
            self.assertEqual(scan().returncode, 0)

            git("switch", "-c", "legacy")
            variants = {
                "nested/sonar-project.properties": "",
                ".github/workflows/renamed.yml": "steps:\n  - run: npx sonar-scanner\n",
                ".github/workflows/reuse.yml": "jobs:\n  audit:\n    uses: org/ci/.github/workflows/sonarcloud.yml@main\n",
                ".github/actions/check/action.yaml": "runs:\n  steps:\n    - uses: SonarSource/sonarqube-scan-action@v1\n",
                "governance/required-checks.json": '{"context": "SonarCloud Code Analysis"}',
                "eng/.config/dotnet-tools.json": '{"tools":{"dotnet-sonarscanner":{}}}',
                "Directory.Packages.props": '<PackageVersion Include="SonarAnalyzer.CSharp" Version="1" />',
                "pom.xml": "<artifactId>sonar-maven-plugin</artifactId>",
                "config/quality.properties": "sonar.projectKey=synthetic",
                "scripts/build/analyze.sh": "curl https://sonarcloud.io/api/project_analyses/search\n",
            }
            for name, content in variants.items():
                write(name, content)
            git("add", ".")
            git("commit", "-m", "Historical scanner routes")
            legacy = git("rev-parse", "HEAD").strip().decode()
            self.assertNotEqual(scan().returncode, 0)
            git("switch", "base")
            git("merge", "--no-ff", "--no-edit", "legacy")
            failure = scan()
            self.assertEqual(failure.returncode, 1, failure.stderr)
            for name in variants:
                self.assertIn(name + ":", failure.stderr)
            git("revert", "-m", "1", "--no-edit", "HEAD")
            self.assertEqual(scan().returncode, 0)

            git("switch", "-c", "cherry-picked", base)
            git("cherry-pick", legacy)
            self.assertEqual(scan().returncode, 1)

            git("switch", "-c", "retirement-target", base)
            write("docs/retirement.md", "Scanner retired")
            git("add", ".")
            git("commit", "-m", "Retirement destination")
            git("switch", "-c", "rebased", legacy)
            git("rebase", "retirement-target")
            self.assertEqual(scan().returncode, 1)

            git("switch", "-c", "continued-retirement", legacy)
            git("rm", "--", *variants)
            git("commit", "-m", "Remove obsolete integrations")
            git("switch", "-c", "unchanged-historical-branch", legacy)
            write("docs/history.md", "Historical reference to sonarcloud.io, updated")
            git("add", ".")
            git("commit", "-m", "Keep historical evidence")
            git("switch", "continued-retirement")
            git("merge", "--no-ff", "--no-edit", "unchanged-historical-branch")
            self.assertEqual(scan().returncode, 0)


if __name__ == "__main__":
    unittest.main()
