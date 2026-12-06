#!/usr/bin/env python3
"""Synthetic inventory parser and analyzer identity refusal controls."""
import copy
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from inventory_sdk_security import (aggregate_sarif, descriptor_suppression_state,
                                    require_sdk_analyzers, load_json)

GOOD = {
    "version": "2.1.0",
    "runs": [{
        "tool": {"driver": {"name": "Microsoft C# Compiler", "version": "test",
                            "rules": [{"id": "CA5394", "properties": {"category": "Security"}}]}},
        "results": [{"ruleId": "CA5394", "level": "warning", "message": {"text": "private example"},
                     "locations": [{"physicalLocation": {"artifactLocation": {"uri": "private.cs"}}}]}],
    }],
}


class InventoryTests(unittest.TestCase):
    def test_aggregates_without_private_message_or_location(self):
        result = aggregate_sarif(GOOD)
        self.assertEqual(result["diagnostics"], 1)
        self.assertEqual(result["categories"], {"security": 1})
        self.assertNotIn("private", json.dumps(result))

    def test_empty_compiler_run_is_valid_inventory_not_gate_pass(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"] = []
        self.assertEqual(aggregate_sarif(document)["diagnostics"], 0)

    def test_duplicate_id_with_indices_preserves_each_category(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append(
            {"id": "CA5394", "properties": {"category": "Design"}}
        )
        run["results"][0]["ruleIndex"] = 0
        run["results"].append({"ruleId": "CA5394", "ruleIndex": 1, "level": "warning"})
        result = aggregate_sarif(document)
        self.assertEqual(result["diagnostics"], 2)
        self.assertEqual(result["categories"], {"security": 1, "other-described": 1})
        self.assertEqual(result["duplicateRuleIdCount"], 1)
        self.assertEqual(result["descriptorCount"], 2)

    def test_duplicate_id_without_index_refused(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA5394"})
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            aggregate_sarif(document)

    def test_unused_duplicate_descriptors_do_not_block_empty_inventory(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA5394"})
        run["results"] = []
        result = aggregate_sarif(document)
        self.assertEqual(result["diagnostics"], 0)
        self.assertEqual(result["duplicateRuleIdCount"], 1)

    def test_rule_index_out_of_range_or_invalid_refused(self):
        for index in (-1, 1, True, "0", None):
            with self.subTest(index=index):
                document = copy.deepcopy(GOOD)
                document["runs"][0]["results"][0]["ruleIndex"] = index
                with self.assertRaisesRegex(ValueError, "descriptor index"):
                    aggregate_sarif(document)

    def test_rule_index_different_id_refused(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA0000"})
        run["results"][0]["ruleIndex"] = 1
        with self.assertRaisesRegex(ValueError, "ID does not match"):
            aggregate_sarif(document)

    def test_nested_descriptor_reference(self):
        document = copy.deepcopy(GOOD)
        item = document["runs"][0]["results"][0]
        del item["ruleId"]
        item["rule"] = {"id": "CA5394", "index": 0}
        self.assertEqual(aggregate_sarif(document)["categories"], {"security": 1})

    def test_conflicting_descriptor_indices_refused(self):
        document = copy.deepcopy(GOOD)
        run = document["runs"][0]
        run["tool"]["driver"]["rules"].append({"id": "CA5394"})
        run["results"][0].update({"ruleIndex": 0, "rule": {"id": "CA5394", "index": 1}})
        with self.assertRaisesRegex(ValueError, "Conflicting diagnostic descriptor indices"):
            aggregate_sarif(document)

    def test_conflicting_descriptor_ids_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["rule"] = {"id": "CA0000", "index": 0}
        with self.assertRaisesRegex(ValueError, "Conflicting diagnostic identities"):
            aggregate_sarif(document)

    def test_unsupported_component_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["rule"] = {"id": "CA5394", "toolComponent": {"index": 0}}
        with self.assertRaisesRegex(ValueError, "Unsupported compiler"):
            aggregate_sarif(document)

    def test_descriptor_suppressions_aggregated_without_rule_details(self):
        document = copy.deepcopy(GOOD)
        props = document["runs"][0]["tool"]["driver"]["rules"][0]["properties"]
        props.update({"isEverSuppressed": True, "suppressionKinds": ["external", "inSource"]})
        result = aggregate_sarif(document)
        self.assertEqual(result["descriptorSuppression"], {"everSuppressed": 1, "external": 1, "inSource": 1})
        self.assertNotIn("CA5394", json.dumps(result))

    def test_roslyn_documented_string_true_is_counted(self):
        document = copy.deepcopy(GOOD)
        props = document["runs"][0]["tool"]["driver"]["rules"][0]["properties"]
        props.update({"isEverSuppressed": "true", "suppressionKinds": ["external"]})
        result = aggregate_sarif(document)
        self.assertEqual(result["descriptorSuppression"],
                         {"everSuppressed": 1, "external": 1, "inSource": 0})

    def test_false_string_and_absent_flag_are_not_truthy(self):
        for props in ({}, {"isEverSuppressed": False}, {"isEverSuppressed": "false"}):
            with self.subTest(props=props):
                self.assertEqual(descriptor_suppression_state(props), (False, []))

    def test_malformed_flag_refused(self):
        for flag in (1, 0, None, "TRUE", "1", "yes", "", [], {}):
            with self.subTest(flag=flag):
                with self.assertRaisesRegex(ValueError, "suppression flag"):
                    descriptor_suppression_state({"isEverSuppressed": flag})

    def test_conflicting_suppression_metadata_refused(self):
        for props in (
            {"isEverSuppressed": "false", "suppressionKinds": ["inSource"]},
            {"isEverSuppressed": "true"},
            {"suppressionKinds": ["external"]},
        ):
            with self.subTest(props=props):
                with self.assertRaisesRegex(ValueError, "Conflicting"):
                    descriptor_suppression_state(props)

    def test_invalid_or_duplicate_suppression_kind_refused(self):
        for kinds in ("external", ["unknown"], [1], ["inSource", "inSource"], [{}]):
            with self.subTest(kinds=kinds):
                with self.assertRaisesRegex(ValueError, "suppression kinds"):
                    descriptor_suppression_state(
                        {"isEverSuppressed": "true", "suppressionKinds": kinds}
                    )

    def test_analyzer_failure_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["ruleId"] = "AD0001"
        with self.assertRaisesRegex(ValueError, "execution failed"):
            aggregate_sarif(document)

    def test_wrong_producer_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["tool"]["driver"]["name"] = "Other"
        with self.assertRaisesRegex(ValueError, "producer"):
            aggregate_sarif(document)

    def test_invalid_result_refused(self):
        document = copy.deepcopy(GOOD)
        document["runs"][0]["results"][0]["level"] = "invalid"
        with self.assertRaisesRegex(ValueError, "level"):
            aggregate_sarif(document)

    def test_missing_run_refused(self):
        with self.assertRaisesRegex(ValueError, "one compiler"):
            aggregate_sarif({"version": "2.1.0", "runs": []})

    def test_duplicate_json_keys_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "data.json"
            path.write_text('{"a": 1, "a": 2}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                load_json(path)

    def test_analyzer_identity_and_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            sdk = Path(directory) / "sdk"
            sdk.mkdir()
            dll = sdk / "example.dll"
            dll.write_bytes(b"original")
            expected = {"example.dll": {"path": "example.dll",
                                       "sha256": hashlib.sha256(b"original").hexdigest()}}
            require_sdk_analyzers([str(dll)], sdk, expected)
            dll.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "identity"):
                require_sdk_analyzers([str(dll)], sdk, expected)

    def test_duplicate_analyzer_refused(self):
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            require_sdk_analyzers(["/tmp/example.dll", "/tmp/example.dll"],
                                  Path("/tmp"), {"example.dll": {}})


if __name__ == "__main__":
    unittest.main()
