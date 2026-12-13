"""Refusal controls for distinct original producer checkout identities."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest

SPEC = spec_from_file_location("audit", Path(__file__).with_name("diagnostic-projectide-retained-evidence-20261211.py"))
audit = module_from_spec(SPEC)
SPEC.loader.exec_module(audit)

class ProducerSourceTests(unittest.TestCase):
    def test_supplemental_producers_require_exact_head_not_merge(self):
        for case in ("2546-entry", "2228-entry", "2228-parity", "2228-current-entry", "2228-current-parity", "2827-current-entry", "2228-r09-entry", "2228-r09-parity", "2550-r06-container"):
            candidate = audit.CASES[case]
            with self.subTest(case=case):
                audit.require_source(candidate["head"], candidate)
                with self.assertRaises(ValueError):
                    audit.require_source(candidate["merge"], candidate)

    def test_ordinary_producer_requires_merge_not_head(self):
        for case in ("2228-messaging", "2228-current-messaging", "2228-r09-messaging"):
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

    def test_new_cases_bind_current_base_and_distinct_producer(self):
        for name in ("2228-r09-entry", "2228-r09-parity", "2228-r09-messaging", "2550-r06-container"):
            self.assertEqual("2a796d176e57b07fe7a55dfd8cb41d498be38a75", audit.case_base(audit.CASES[name]))
        candidate = audit.CASES["2550-r06-container"]
        with self.assertRaises(ValueError):
            audit.require_source(candidate["producer_head"], candidate)

    def test_container_receipts_require_exact_source_fields_and_lanes(self):
        candidate = audit.CASES["2550-r06-container"]
        def fixtures():
            return [{"receipt.txt": "".join(f"{key}={value}\n" for key, value in
                     audit.container_receipt_fields(candidate, lane).items()).encode("utf-8")}
                    for lane in ("default", "host", "prebuilt-security")]
        positive = fixtures()
        self.assertEqual({"default", "host", "prebuilt-security"},
                         set(audit.verify_container_receipts(candidate, positive)["lanes"]))
        for before, after in ((b"qualification=PASS", b"qualification=FAIL"),
                              (b"uid=1000", b"uid=0"),
                              (b"lane=default", b"lane=host"),
                              (candidate["head"].encode(), b"f" * 40)):
            invalid = fixtures()
            invalid[0]["receipt.txt"] = invalid[0]["receipt.txt"].replace(before, after)
            with self.subTest(after=after), self.assertRaises(ValueError):
                audit.verify_container_receipts(candidate, invalid)
        duplicate = fixtures()
        duplicate[0]["receipt.txt"] += b"qualification=PASS\n"
        with self.assertRaises(ValueError):
            audit.verify_container_receipts(candidate, duplicate)
        with self.assertRaises(ValueError):
            audit.verify_container_receipts(candidate, positive[:2])
        with self.assertRaises(ValueError):
            audit.verify_container_receipts(candidate, [positive[1], positive[0], positive[2]])
        extra = fixtures()
        extra[0]["extra.txt"] = b"unexpected"
        with self.assertRaises(ValueError):
            audit.verify_container_receipts(candidate, extra)

    def test_unknown_mode_is_refused(self):
        with self.assertRaises(ValueError):
            audit.expected_execution_sha({"mode": "unknown"})

if __name__ == "__main__":
    unittest.main()
