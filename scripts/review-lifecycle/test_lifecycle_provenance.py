from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path
from lifecycle_provenance import ProvenanceStore


class ProvenanceTests(unittest.TestCase):
    def test_attribution_is_immutable_and_claim_is_exclusive_across_instances(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'ledger.db'
            first, second = ProvenanceStore(path), ProvenanceStore(path)
            with self.assertRaises(ValueError):
                first.claim(7, 'review: required', 'a' * 64)
            first.adopt(7, 'review: required', {'receipt': 'one'})
            first.adopt(7, 'review: required', {'receipt': 'one'})
            with self.assertRaises(ValueError):
                second.adopt(7, 'review: required', {'receipt': 'two'})
            first.claim(7, 'review: required', 'a' * 64)
            with self.assertRaises(sqlite3.IntegrityError):
                second.claim(7, 'review: required', 'b' * 64)
            first.mark_uncertain(7, 'a' * 64)
            with self.assertRaises(sqlite3.IntegrityError):
                second.claim(7, 'review: required', 'b' * 64)
            with closing(first.connect()) as db, self.assertRaises(sqlite3.IntegrityError):
                db.execute('DELETE FROM adoption')


if __name__ == '__main__':
    unittest.main()

