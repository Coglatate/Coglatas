from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path
from lifecycle_provenance import ProvenanceStore


class ProvenanceTests(unittest.TestCase):
    def test_interruption_retains_intent_and_blocks_reuse(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'ledger.db'
            store = ProvenanceStore(path)
            store.adopt(8, 'review: required', {'receipt': 'independently verified'})
            store.claim(8, 'review: required', 'c' * 64)
            with self.assertRaises(ValueError):
                store.record_step(8, 'c' * 64, 'add:after', {'observed': True})
            store.record_step(8, 'c' * 64, 'add:before', {'label': 'review: approved'})
            restarted = ProvenanceStore(path)
            self.assertEqual(restarted.inspect(8)['steps'], [('add:before', {'label': 'review: approved'})])
            restarted.mark_uncertain(8, 'c' * 64)
            with self.assertRaises(ValueError):
                restarted.record_step(8, 'c' * 64, 'add:after', {'observed': True})
            with self.assertRaises(sqlite3.IntegrityError):
                restarted.claim(8, 'review: required', 'd' * 64)

    def test_ordered_records_are_immutable(self):
        with tempfile.TemporaryDirectory() as directory:
            store = ProvenanceStore(Path(directory) / 'ledger.db')
            store.adopt(9, 'review: required', {'receipt': 'one'})
            store.claim(9, 'review: required', 'e' * 64)
            for phase in ('add:before', 'add:after', 'remove:before', 'remove:after'):
                store.record_step(9, 'e' * 64, phase, {'phase': phase})
            self.assertEqual(len(store.inspect(9)['steps']), 4)
            with closing(store.connect()) as db, self.assertRaises(sqlite3.IntegrityError):
                db.execute('DELETE FROM steps')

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

