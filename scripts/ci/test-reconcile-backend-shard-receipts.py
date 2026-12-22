import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SCRIPT = Path(__file__).with_name("reconcile-backend-shard-results.py")
ENV = {**os.environ, "GITHUB_SHA": "a" * 40, "GITHUB_RUN_ID": "15", "GITHUB_RUN_ATTEMPT": "1"}
LANES = ("control", "provider", "architecture", "remaining")


class ShardReceipts(unittest.TestCase):
    def cli(self, *arguments):
        return subprocess.run([sys.executable, "-B", SCRIPT, *arguments], env=ENV,
                              capture_output=True, text=True, check=False)

    def emit(self, root, lane, names, outcome="Passed"):
        trx = root / f"{lane}.trx"
        rows = "".join(f'<UnitTestResult testName="{name}" outcome="{outcome}"/>' for name in names)
        trx.write_text(
            f'<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010"><Results>{rows}</Results></TestRun>',
            encoding="utf-8",
        )
        return self.cli("--emit-receipt", lane, trx)

    def test_same_attempt_reconciles_and_rejects_wrong_attempt_or_missing_multiplicity(self):
        with TemporaryDirectory() as name:
            root = Path(name)
            rosters = (["private-a", "private-a", "private-b", "private-c"], ["private-a", "private-a"],
                       ["private-b"], ["private-c"])
            paths = []
            for lane, names in zip(LANES, rosters, strict=True):
                result = self.emit(root, lane, names)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertNotIn("private-", result.stdout)
                path = root / f"{lane}.json"
                path.write_bytes(result.stdout.encode("utf-8"))
                paths.append(path)
            result = self.cli("--compare-receipts", *paths)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"total": 4, "shardCounts": [2, 1, 1], "outcomes": {"Passed": 4}})
            original = json.loads(paths[1].read_bytes())
            for mutation, message in [
                ({**original, "runAttempt": "2"}, "wrong checkout, run, attempt or lane"),
                ({**original, "results": [[*original["results"][0][:2], 1]]}, "names, multiplicities or outcomes"),
            ]:
                paths[1].write_bytes((json.dumps(mutation, sort_keys=True) + "\n").encode("utf-8"))
                rejected = self.cli("--compare-receipts", *paths)
                self.assertEqual(rejected.returncode, 1)
                self.assertIn(message, rejected.stderr)

    def test_failed_input_cannot_emit_a_receipt(self):
        with TemporaryDirectory() as name:
            result = self.emit(Path(name), "provider", ["private-a"], outcome="Failed")
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, "")
            self.assertIn("Only successful observed results", result.stderr)


if __name__ == "__main__":
    unittest.main()
