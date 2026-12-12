"""Refusal controls for distinct original producer checkout identities."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest

SPEC = spec_from_file_location("audit", Path(__file__).with_name("diagnostic-projectide-retained-evidence-20261211.py"))
audit = module_from_spec(SPEC)
SPEC.loader.exec_module(audit)

class ProducerSourceTests(unittest.TestCase):
    def test_supplemental_producers_require_exact_head_not_merge(self):
        for case in ("2546-entry", "2228-entry", "2228-parity", "2228-current-entry", "2228-current-parity", "2827-current-entry"):
            candidate = audit.CASES[case]
            with self.subTest(case=case):
                audit.require_source(candidate["head"], candidate)
                with self.assertRaises(ValueError):
                    audit.require_source(candidate["merge"], candidate)

    def test_ordinary_producer_requires_merge_not_head(self):
        for case in ("2228-messaging", "2228-current-messaging"):
            candidate = audit.CASES[case]
            with self.subTest(case=case):
                audit.require_source(candidate["merge"], candidate)
                with self.assertRaises(ValueError):
                    audit.require_source(candidate["head"], candidate)

    def test_base_and_unrelated_sources_are_refused(self):
        for case, candidate in audit.CASES.items():
            for revision in (audit.BASE, audit.case_base(candidate), "f" * 40, None):
                with self.subTest(case=case, revision=revision), self.assertRaises(ValueError):
                    audit.require_source(revision, candidate)

    def test_historical_and_current_bases_remain_distinct(self):
        self.assertEqual(audit.BASE, audit.case_base(audit.CASES["2228-entry"]))
        for case in ("2228-current-entry", "2228-current-parity", "2228-current-messaging", "2827-current-entry"):
            self.assertEqual("959d6775fe847aa574d2b205dcddc0a456b37553",
                             audit.case_base(audit.CASES[case]))
            self.assertNotEqual(audit.BASE, audit.case_base(audit.CASES[case]))

    def test_unknown_mode_is_refused(self):
        with self.assertRaises(ValueError):
            audit.expected_execution_sha({"mode": "unknown"})

if __name__ == "__main__":
    unittest.main()
