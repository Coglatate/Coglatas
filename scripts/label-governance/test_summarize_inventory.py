import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("inventory", Path(__file__).with_name("summarize-inventory.py"))
inventory = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inventory)


class InventoryTests(unittest.TestCase):
    def test_counts_and_unused_labels(self):
        items = [
            {"number": 1, "state": "open", "labels": [{"name": "bug"}]},
            {"number": 2, "state": "closed", "labels": [], "pull_request": {}},
            {"number": 3, "state": "open", "labels": [{"name": "removed"}]},
        ]
        result = inventory.summarize(items, [{"name": "bug"}, {"name": "unused"}])
        self.assertEqual(result["item_count"], 3)
        self.assertEqual(result["item_counts"]["pull_request_unlabeled"], 1)
        self.assertEqual(result["label_usage"], {"bug": 1, "unused": 0})
        self.assertEqual(result["labels_missing_from_registry"], {"removed": 1})
        self.assertIn("review history", result["not_assessed"])

    def test_duplicate_items_and_labels_fail_closed(self):
        item = {"number": 1, "state": "open", "labels": []}
        with self.assertRaises(ValueError):
            inventory.summarize([item, item], [])
        with self.assertRaises(ValueError):
            inventory.summarize([], [{"name": "x"}, {"name": "x"}])
        with self.assertRaises(ValueError):
            inventory.summarize([{**item, "labels": [{"name": "x"}, {"name": "x"}]}], [])

    def test_invalid_capture_fails(self):
        for items in (None, {}, [{"number": 1, "state": "unknown", "labels": []}], [{"number": True, "state": "open", "labels": []}]):
            with self.subTest(items=items), self.assertRaises(ValueError):
                inventory.summarize(items, [])


if __name__ == "__main__":
    unittest.main()
