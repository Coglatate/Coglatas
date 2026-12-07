#!/usr/bin/env python3
"""Exercise the real Git control preparation without executing synthetic JS."""
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("main_lint", Path(__file__).with_name("run-main-lint-control.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class MainControlTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic test")
        self.git("config", "user.email", "test@example.invalid")
        self.runner = self.root / module.RELATIVE
        self.runner.parent.mkdir(parents=True)
        self.source = "const url = import.meta.url;\n" + module.ANCHOR + "\n"
        self.runner.write_text(self.source, encoding="utf-8")
        self.git("add", ".")
        self.git("commit", "-qm", "control")
        self.sha = self.git("rev-parse", "HEAD")
        self.blob = self.git("rev-parse", "HEAD:" + module.RELATIVE)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def test_exact_control_inserts_capture_without_modifying_source(self):
        with patch.object(module, "MAIN", self.sha), patch.object(module, "RUNNER_BLOB", self.blob):
            cwd, source = module.prepare(self.root)
        self.assertEqual(cwd, self.runner.parent)
        self.assertIn(module.CAPTURE, source)
        self.assertIn(self.runner.as_uri(), source)
        self.assertEqual(self.runner.read_text(encoding="utf-8"), self.source)

    def test_wrong_revision_refused(self):
        with patch.object(module, "MAIN", "0" * 40):
            with self.assertRaisesRegex(ValueError, "revision mismatch"):
                module.prepare(self.root)

    def test_mutated_runner_refused(self):
        self.runner.write_text(self.source + "// changed\n", encoding="utf-8")
        with patch.object(module, "MAIN", self.sha), patch.object(module, "RUNNER_BLOB", self.blob):
            with self.assertRaisesRegex(ValueError, "blob mismatch"):
                module.prepare(self.root)


if __name__ == "__main__":
    unittest.main()
