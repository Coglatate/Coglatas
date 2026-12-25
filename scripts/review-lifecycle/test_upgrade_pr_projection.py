import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from review_webhook_worker import Ledger
from upgrade_pr_projection import upgrade


class UpgradeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name).resolve() / 'ledger.sqlite'
        Ledger.initialize(self.path)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('DROP TABLE pr_projection')
            db.execute('INSERT INTO deliveries VALUES (?,?,?,?,?,?)',
                       ('a' * 64, 'delivery-1', 5, 1.0, 1.0, 'uncertain'))
            db.execute('INSERT INTO journal (digest, recorded, entry) VALUES (?,?,?)',
                       ('a' * 64, 1.0, '{"event":"before-write"}'))

    def test_upgrade_preserves_uncertainty_and_is_idempotent(self):
        self.assertEqual(upgrade(self.path), 'upgraded')
        Ledger(self.path).require_projection_schema()
        self.assertEqual(upgrade(self.path), 'already-current')
        with closing(sqlite3.connect(self.path)) as db, db:
            self.assertEqual(db.execute('SELECT status FROM deliveries').fetchall(), [('uncertain',)])
            self.assertEqual(db.execute('SELECT entry FROM journal').fetchall(), [('{"event":"before-write"}',)])
            self.assertEqual(db.execute('SELECT * FROM pr_projection').fetchall(), [])

    def test_worker_lock_is_never_removed_or_overridden(self):
        lock = Path(str(self.path) + '.worker-lock')
        lock.write_text('owned', encoding='utf-8')
        with self.assertRaises(FileExistsError):
            upgrade(self.path)
        self.assertEqual(lock.read_text(encoding='utf-8'), 'owned')

    def test_running_claim_is_not_upgraded_or_cleared(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE deliveries SET status='running'")
        with self.assertRaises(ValueError):
            upgrade(self.path)
        with closing(sqlite3.connect(self.path)) as db, db:
            self.assertEqual(db.execute('SELECT status FROM deliveries').fetchone(), ('running',))
            self.assertIsNone(db.execute("SELECT 1 FROM sqlite_master WHERE name='pr_projection'").fetchone())

    def test_unrecognized_schema_is_not_replaced(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('CREATE TABLE pr_projection (digest TEXT)')
        with self.assertRaises(ValueError):
            upgrade(self.path)
        with closing(sqlite3.connect(self.path)) as db, db:
            self.assertEqual([r[1] for r in db.execute('PRAGMA table_info(pr_projection)')], ['digest'])


if __name__ == '__main__':
    unittest.main()

