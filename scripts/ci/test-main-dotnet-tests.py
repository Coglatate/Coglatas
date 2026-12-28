#!/usr/bin/env python3
"""Verify parallel scheduling and fail-closed exit aggregation without a .NET SDK."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

RUNNER = Path(__file__).with_name("run-main-dotnet-tests.sh").resolve()


class MainDotnetParallelTests(unittest.TestCase):
    def execute(self, backend=0, architecture=0):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake = root / "dotnet"
            fake.write_text("""#!/usr/bin/env bash
set -euo pipefail
case "$2" in
  *Architecture.Tests*) lane=architecture; other=backend; code=$ARCH_CODE ;;
  *Coglatas.Tests*) lane=backend; other=architecture; code=$BACKEND_CODE ;;
  *) exit 98 ;;
esac
printf '%s\\n' "$@" > "$lane.args"
touch "$lane.started"
for i in {1..100}; do
  [[ ! -f "$other.started" ]] || break
  sleep 0.02
done
test -f "$other.started"
touch "$lane.completed"
exit "$code"
""", encoding="utf-8")
            fake.chmod(0o755)
            result = subprocess.run(["bash", str(RUNNER)], cwd=root, text=True,
                                    capture_output=True, timeout=10,
                                    env=os.environ | {"PATH": f"{tmp}:{os.environ['PATH']}",
                                                      "BACKEND_CODE": str(backend),
                                                      "ARCH_CODE": str(architecture)})
            for lane in ("backend", "architecture"):
                self.assertTrue((root / f"{lane}.completed").is_file())
                args = (root / f"{lane}.args").read_text().splitlines()
                self.assertIn("--no-build", args)
                self.assertIn("--no-restore", args)
                self.assertIn("console;verbosity=normal", args)
                self.assertIn(f"artifacts/test-results/{lane}", args)
                self.assertIn(f"trx;LogFileName={lane}-tests.trx", args)
            return result

    def test_both_test_processes_overlap(self):
        self.assertEqual(0, self.execute().returncode)

    def test_failure_in_either_or_both_is_not_masked(self):
        for backend, architecture in ((1, 0), (0, 1), (1, 2)):
            with self.subTest(backend=backend, architecture=architecture):
                self.assertNotEqual(0, self.execute(backend, architecture).returncode)


if __name__ == "__main__":
    unittest.main()
