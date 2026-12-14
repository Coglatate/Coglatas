#!/usr/bin/env python3
"""Regression tests for the bounded metadata-only npm notice inventory."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "frontend_license_notices", Path(__file__).with_name("review-frontend-license-notices.py")
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ReviewedLockTests(unittest.TestCase):
    def setUp(self):
        self.raw = (module.ROOT / module.LOCK).read_bytes()

    def test_exact_reviewed_lock_and_target_identity(self):
        packages = module.reviewed_packages(self.raw, self.raw)
        self.assertEqual(module.blob(self.raw), module.LOCK_BLOB)
        self.assertEqual(set(module.TARGETS), {"svg-tags", "jschardet"})
        for name, (version, integrity, _) in module.TARGETS.items():
            with self.subTest(name=name):
                entry = packages["node_modules/" + name]
                self.assertEqual(entry["version"], version)
                self.assertEqual(entry["integrity"], integrity)
                self.assertEqual(
                    entry["resolved"],
                    f"https://registry.npmjs.org/{name}/-/{name}-{version}.tgz",
                )
                self.assertIs(entry["dev"], True)
        for name, expected in {
            "svg-tags": [("node_modules/stylelint", "17.16.0", "^1.0.0")],
            "jschardet": [("node_modules/@microsoft/eslint-formatter-sarif", "3.1.0", "latest")],
        }.items():
            with self.subTest(parent=name):
                actual = sorted(
                    (key, value.get("version"), value["dependencies"][name])
                    for key, value in packages.items()
                    if name in value.get("dependencies", {})
                )
                self.assertEqual(actual, expected)

    def test_unknown_committed_lock_is_rejected_even_with_same_targets(self):
        mutated = self.raw + b"\n"
        self.assertEqual(json.loads(mutated), json.loads(self.raw))
        with self.assertRaisesRegex(ValueError, "Lock differs from reviewed revision"):
            module.reviewed_packages(mutated, mutated)

    def test_worktree_differs_from_commit_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "Lock differs from reviewed revision"):
            module.reviewed_packages(self.raw, self.raw + b"\n")

    def test_unknown_lock_fails_before_archive_fetch_or_receipt(self):
        mutated = self.raw + b"\n"
        sha = "a" * 40
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / module.LOCK
            path.parent.mkdir(parents=True)
            path.write_bytes(mutated)
            with (
                patch.object(module, "ROOT", root),
                patch.object(module, "git", side_effect=[sha.encode(), mutated]) as git,
                patch.dict(module.os.environ, {"GITHUB_SHA": sha}),
                patch.object(module, "fetch") as fetch,
                patch.object(module, "inspect") as inspect,
            ):
                with self.assertRaisesRegex(ValueError, "Lock differs from reviewed revision"):
                    module.main()
                self.assertEqual(git.call_count, 2)
                fetch.assert_not_called()
                inspect.assert_not_called()
            self.assertFalse((root / "artifacts").exists())


if __name__ == "__main__":
    unittest.main()
