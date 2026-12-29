import subprocess
import tempfile
import unittest
from pathlib import Path

from scheduled_pr_projection import DEPENDENCIES, project


class ScheduledPRProjectionTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.git("init", "-q")
        for name in DEPENDENCIES:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(name, encoding="utf-8")
        self.baseline = self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args], text=True).strip()

    def commit(self):
        self.git("add", "-A")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def test_relevant_change_only_changes_projection_when_committed(self):
        digest = project(self.root, self.baseline)["projectionSha256"]
        (self.root / "unrelated.txt").write_text("unrelated", encoding="utf-8")
        unrelated = self.commit()
        (self.root / DEPENDENCIES[0]).write_text("updated", encoding="utf-8")
        self.assertEqual(project(self.root, unrelated)["projectionSha256"], digest)
        self.assertNotEqual(project(self.root, self.commit())["projectionSha256"], digest)

    def test_missing_or_symlink_dependency_fails(self):
        path = self.root / DEPENDENCIES[0]
        path.unlink()
        with self.assertRaisesRegex(ValueError, "missing"):
            project(self.root, self.commit())
        path.symlink_to("target")
        with self.assertRaisesRegex(ValueError, "regular blob"):
            project(self.root, self.commit())

    def test_revision_must_be_exact(self):
        with self.assertRaisesRegex(ValueError, "exact"):
            project(self.root, "HEAD")
