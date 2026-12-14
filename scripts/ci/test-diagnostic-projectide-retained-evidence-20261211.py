"""Refusal controls for distinct original producer checkout identities."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest

SPEC = spec_from_file_location("audit", Path(__file__).with_name("diagnostic-projectide-retained-evidence-20261211.py"))
audit = module_from_spec(SPEC)
SPEC.loader.exec_module(audit)

class ProducerSourceTests(unittest.TestCase):
    def test_supplemental_producers_require_exact_head_not_merge(self):
        for case in ("2546-entry", "2228-entry", "2228-parity", "2228-current-entry", "2228-current-parity", "2827-current-entry", "2228-r09-entry", "2228-r09-parity", "2550-r06-container", "2228-r09-sha-entry", "2228-r09-sha-parity", "3047-terminal-entry", "2228-r09-3047-entry", "2228-r09-3047-parity", "2550-r06-3047-container"):
            candidate = audit.CASES[case]
            with self.subTest(case=case):
                audit.require_source(candidate["head"], candidate)
                with self.assertRaises(ValueError):
                    audit.require_source(candidate["merge"], candidate)

    def test_ordinary_producer_requires_merge_not_head(self):
        for case in ("2228-messaging", "2228-current-messaging", "2228-r09-messaging", "2550-r06-browser", "2228-r09-sha-messaging", "2228-r09-3047-messaging", "2550-r06-3047-browser"):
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

    def test_browser_source_requires_exact_merge_head_base_tree(self):
        candidate = audit.CASES["2550-r06-browser"]
        source = {"source_sha": candidate["merge"], "pr_head": candidate["head"],
                  "pr_base": audit.case_base(candidate), "tree_sha": candidate["tree"]}
        audit.require_browser_source(source, candidate)
        for field in source:
            with self.subTest(field=field), self.assertRaises(ValueError):
                audit.require_browser_source({**source, field: "f" * 40}, candidate)

    def test_browser_attempt_requires_actual_single_attempt_zero_pass(self):
        row = {"outcome": "PASS", "expected": "passed",
               "attempts": [{"retry": 0, "status": "passed"}]}
        audit.require_first_attempt_browser([row])
        for invalid in ({**row, "outcome": "RETRY_PASS"},
                        {**row, "expected": "skipped"},
                        {**row, "attempts": []},
                        {**row, "attempts": [{"retry": 1, "status": "passed"}]},
                        {**row, "attempts": [{"retry": 0, "status": "failed"}]},
                        {**row, "attempts": row["attempts"] * 2}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                audit.require_first_attempt_browser([invalid])
        with self.assertRaises(ValueError):
            audit.require_first_attempt_browser([])

    def test_browser_cohort_refuses_missing_or_retried_cases(self):
        result = {"selected_ids": 896, "outcomes": {"PASS": 896},
                  "projects": {"chromium-desktop": 448, "chromium-mobile": 448},
                  "locale_labels": {"chromium-desktop": {"en": 224, "ja": 224},
                                    "chromium-mobile": {"en": 224, "ja": 224}}}
        audit.require_browser_summary(result)
        for change in ({"selected_ids": 895}, {"outcomes": {"PASS": 895, "RETRY_PASS": 1}},
                       {"projects": {"chromium-desktop": 896}},
                       {"locale_labels": {"chromium-desktop": {"en": 448}}}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                audit.require_browser_summary({**result, **change})

    def test_named_entry_control_evidence_requires_unique_successful_method_results(self):
        case = audit.CASES["2228-r09-sha-entry"]
        names = case["required_control_names"]
        lines = [f"{n} (test_projectide_slice2_isolated.IsolatedEvidenceTests.{n}) ... ok"
                 for n in names]
        tail = ["", "Ran 17 tests in 0.001s", "", "OK"]
        def raw(parts):
            return ("\n".join(parts) + "\n").encode()
        self.assertEqual(3, audit.verify_named_entry_controls(raw(lines + tail), names)["named_passed"])
        self.assertEqual(17, audit.verify_named_entry_controls(raw(lines + tail), names)["suite_total"])
        for changed in (lines[1:] + tail, lines + [lines[0]] + tail,
                        [lines[0].replace(" ... ok", " ... FAIL")] + lines[1:] + tail,
                        lines + tail[:-1],
                        lines + tail + ["FAILED (failures=1)"],
                        lines + ["Ran 17 tests in 0.001s"] + tail):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                audit.verify_named_entry_controls(raw(changed), names)

    def test_collaboration_rosters_require_both_complete_distinct_step_sets(self):
        msg = ["MSG-01", "MSG-02", "MSG-03", "MSG-04", "MSG-THREAD",
               "MSG-THREAD-DENIAL", "MSG-RECOVERY"]
        notif = ["NOTIF-01", "NOTIF-02", "NOTIF-03", "NOTIF-04"]
        def owners(messaging, notification):
            return {"FUNC-MSG-001": {"completed_steps": messaging},
                    "FUNC-NOTIF-001": {"completed_steps": notification}}
        audit.require_current_collaboration_steps(owners(msg, notif))
        for invalid in (owners(msg[:-1], notif), owners(msg, notif[:-1]),
                        owners(msg + [msg[0]], notif), owners(msg, notif + [notif[0]]),
                        owners(msg, notif[:-1] + ["NOTIF-OTHER"]),
                        {"FUNC-MSG-001": {"completed_steps": msg}}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                audit.require_current_collaboration_steps(invalid)

    def test_post_3047_sources_cannot_borrow_prior_head_or_base(self):
        pairs = (("2228-r09-3047-entry", "2228-r09-sha-entry"),
                 ("2228-r09-3047-parity", "2228-r09-sha-parity"),
                 ("2228-r09-3047-messaging", "2228-r09-sha-messaging"),
                 ("2550-r06-3047-container", "2550-r06-container"),
                 ("2550-r06-3047-browser", "2550-r06-browser"))
        for current, previous in pairs:
            candidate, old = audit.CASES[current], audit.CASES[previous]
            self.assertEqual("bb77ff6b2712cd81a85e96d2179f53ededb19ad6", audit.case_base(candidate))
            self.assertNotEqual(audit.case_base(candidate), audit.case_base(old))
            with self.subTest(case=current), self.assertRaises(ValueError):
                audit.require_source(audit.expected_execution_sha(old), candidate)

    def test_unknown_mode_is_refused(self):
        with self.assertRaises(ValueError):
            audit.expected_execution_sha({"mode": "unknown"})

if __name__ == "__main__":
    unittest.main()
