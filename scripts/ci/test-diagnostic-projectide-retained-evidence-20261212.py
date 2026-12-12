"""Refusal controls for current Entry producer identities."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest

SPEC = spec_from_file_location("audit", Path(__file__).with_name("diagnostic-projectide-retained-evidence-20261212.py"))
audit = module_from_spec(SPEC)
SPEC.loader.exec_module(audit)

class ProducerSourceTests(unittest.TestCase):
    def test_exact_head_and_refusal_controls(self):
        for case, candidate in audit.CASES.items():
            with self.subTest(case=case):
                audit.require_source(candidate["head"], candidate)
                for revision in (candidate["merge"], audit.BASE, "f" * 40, None):
                    with self.assertRaises(ValueError):
                        audit.require_source(revision, candidate)

    def test_unknown_mode_refused(self):
        with self.assertRaises(ValueError):
            audit.expected_execution_sha({"mode": "unknown"})

if __name__ == "__main__":
    unittest.main()
