#!/usr/bin/env python3
"""Qualify the source-only Functional build archive boundary."""

import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

PACKAGER = Path(__file__).with_name("package-functional-dotnet-build.sh").resolve()
STAMP = "artifacts/ci/dotnet-build-sha"
WEB = "src/Coglatas.Web"
INFRASTRUCTURE = "src/Coglatas.Infrastructure"
FRAMEWORK = "bin/Release/net11.0"
REQUIRED = (
    f"{WEB}/{FRAMEWORK}/Coglatas.Web.dll",
    f"{WEB}/{FRAMEWORK}/Coglatas.Web.deps.json",
    f"{WEB}/{FRAMEWORK}/Coglatas.Web.runtimeconfig.json",
    f"{INFRASTRUCTURE}/{FRAMEWORK}/Coglatas.Infrastructure.dll",
    f"{WEB}/obj/project.assets.json",
    f"{INFRASTRUCTURE}/obj/project.assets.json",
)
EXCLUDED = ("tests/Fixture/obj/project.assets.json", "tools/Fixture/obj/project.assets.json")


class FunctionalDotnetBuildTests(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory()
        self.addCleanup(fixture.cleanup)
        self.root = Path(fixture.name)
        self.archive = self.root / "output/dotnet-release-build.tar"
        subprocess.run(["git", "init", "--quiet"], cwd=self.root, check=True)
        subprocess.run(
            [
                "git", "-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture",
                "commit", "--allow-empty", "--quiet", "-m", "Initialize archive fixture",
            ],
            cwd=self.root,
            check=True,
        )
        self.head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=self.root)
        self.write(STAMP, self.head)
        for name in (*REQUIRED, *EXCLUDED):
            self.write(name, name.encode())

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)

    def package(self):
        return subprocess.run(
            ["bash", str(PACKAGER), "output"], cwd=self.root, capture_output=True, text=True
        )

    def test_preserves_compiled_source_inputs_and_stamp(self):
        result = self.package()
        self.assertEqual(0, result.returncode, result.stderr)
        with tarfile.open(self.archive) as archive:
            for name in REQUIRED:
                with archive.extractfile(name) as member:
                    self.assertEqual(name.encode(), member.read())
            with archive.extractfile(STAMP) as stamp:
                self.assertEqual(self.head, stamp.read())
            self.assertTrue(set(EXCLUDED).isdisjoint(archive.getnames()))

    def test_rejects_incomplete_build(self):
        (self.root / f"{WEB}/obj/project.assets.json").unlink()
        self.assertNotEqual(0, self.package().returncode)
        self.assertFalse(self.archive.exists())

    def test_rejects_build_from_another_revision(self):
        self.write(STAMP, b"0" * 40 + b"\n")
        self.assertNotEqual(0, self.package().returncode)
        self.assertFalse(self.archive.exists())


if __name__ == "__main__":
    unittest.main()
