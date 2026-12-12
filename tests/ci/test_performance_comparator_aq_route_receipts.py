"""Run the AQ diagnostic receipt contract through existing performance CI."""

import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VALIDATOR = ROOT / "scripts" / "performance" / "aq-loopback" / "verify-phase-receipt.py"


class AqRouteReceiptContractTests(unittest.TestCase):
    def test_offline_closed_route_observation_contract(self) -> None:
        completed = subprocess.run(
            [sys.executable, "-B", str(VALIDATOR)],
            cwd=ROOT,
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(0, completed.returncode, completed.stderr)
        self.assertIn("Offline closed provider-phase aggregation contract passed.", completed.stdout)


if __name__ == "__main__":
    unittest.main()
