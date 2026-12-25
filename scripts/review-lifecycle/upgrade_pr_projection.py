#!/usr/bin/env python3
"""Offline, lock-protected upgrade of an existing webhook delivery ledger.

This upgrades storage only. It does not enable a worker or resolve a write.
"""
import argparse
import os
import sqlite3
from pathlib import Path

from review_webhook_worker import Ledger


def upgrade(path):
    ledger = Ledger(path)
    lock = Path(str(ledger.path) + '.worker-lock')
    # Use exactly the worker's lock. A stale lock requires operator review.
    fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    try:
        with ledger.connect() as db:
            db.execute('BEGIN EXCLUSIVE')
            if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                raise ValueError('ledger integrity check failed')
            if db.execute('PRAGMA foreign_key_check').fetchone() is not None:
                raise ValueError('ledger foreign key check failed')
            columns = [row[1] for row in db.execute('PRAGMA table_info(deliveries)')]
            if columns != ['digest', 'delivery_id', 'number', 'received', 'signed_at', 'status']:
                raise ValueError('unrecognized delivery schema')
            journal = [row[1] for row in db.execute('PRAGMA table_info(journal)')]
            if journal != ['id', 'digest', 'recorded', 'entry']:
                raise ValueError('unrecognized journal schema')
            if db.execute("SELECT 1 FROM deliveries WHERE status = 'running' LIMIT 1").fetchone():
                raise ValueError('running delivery requires interruption investigation')
            row = db.execute("SELECT type FROM sqlite_master WHERE name='pr_projection'").fetchone()
            if row is not None:
                expected = [('digest', 'TEXT', 0, 1), ('body', 'TEXT', 1, 0),
                            ('projection_sha256', 'TEXT', 1, 0)]
                actual = [(r[1], r[2], r[3], r[5]) for r in db.execute('PRAGMA table_info(pr_projection)')]
                foreign = db.execute('PRAGMA foreign_key_list(pr_projection)').fetchall()
                if row[0] != 'table' or actual != expected or len(foreign) != 1 or foreign[0][2:5] != ('deliveries', 'digest', 'digest'):
                    raise ValueError('unrecognized projection schema')
                return 'already-current'
            db.execute('''CREATE TABLE pr_projection (digest TEXT PRIMARY KEY, body TEXT NOT NULL,
                       projection_sha256 TEXT NOT NULL, FOREIGN KEY(digest) REFERENCES deliveries(digest))''')
            return 'upgraded'
    finally:
        lock.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ledger', required=True, type=Path)
    args = parser.parse_args()
    try:
        print(upgrade(args.ledger))
    except (OSError, sqlite3.Error, ValueError) as error:
        parser.exit(1, f'ledger upgrade refused: {type(error).__name__}\n')


if __name__ == '__main__':
    main()
