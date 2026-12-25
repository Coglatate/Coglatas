"""Inactive local lifecycle adoption records and per-PR fences.

A caller must independently authorize and verify adoption evidence and ensure
all writers use this same durable database. This module does neither.
"""
from contextlib import closing
import json
import re
import sqlite3


class ProvenanceStore:
    def __init__(self, path):
        self.path = path
        with closing(self.connect()) as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS adoption (
                    number INTEGER NOT NULL, label TEXT NOT NULL, evidence TEXT NOT NULL,
                    PRIMARY KEY(number, label));
                CREATE TABLE IF NOT EXISTS fences (
                    number INTEGER PRIMARY KEY, plan_hash TEXT NOT NULL, state TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS steps (
                    number INTEGER NOT NULL, plan_hash TEXT NOT NULL, sequence INTEGER NOT NULL,
                    phase TEXT NOT NULL, details TEXT NOT NULL,
                    PRIMARY KEY(number, plan_hash, sequence));
                CREATE TRIGGER IF NOT EXISTS steps_no_update BEFORE UPDATE ON steps
                    BEGIN SELECT RAISE(ABORT, 'immutable step'); END;
                CREATE TRIGGER IF NOT EXISTS steps_no_delete BEFORE DELETE ON steps
                    BEGIN SELECT RAISE(ABORT, 'immutable step'); END;
                CREATE TRIGGER IF NOT EXISTS adoption_no_update BEFORE UPDATE ON adoption
                    BEGIN SELECT RAISE(ABORT, 'immutable adoption'); END;
                CREATE TRIGGER IF NOT EXISTS adoption_no_delete BEFORE DELETE ON adoption
                    BEGIN SELECT RAISE(ABORT, 'immutable adoption'); END;
            ''')

    def connect(self):
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        db.execute('PRAGMA synchronous=FULL')
        return db

    def adopt(self, number, label, evidence):
        if type(number) is not int or number < 1 or not isinstance(label, str) or not label:
            raise ValueError('invalid adoption identity')
        if not isinstance(evidence, dict) or not evidence:
            raise ValueError('independent adoption evidence is required')
        encoded = json.dumps(evidence, sort_keys=True, separators=(',', ':'), allow_nan=False)
        with closing(self.connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                prior = db.execute('SELECT evidence FROM adoption WHERE number=? AND label=?', (number, label)).fetchone()
                if prior and prior[0] != encoded:
                    raise ValueError('conflicting immutable adoption')
                if not prior:
                    db.execute('INSERT INTO adoption VALUES (?,?,?)', (number, label, encoded))
                db.execute('COMMIT')
            except Exception:
                db.execute('ROLLBACK')
                raise

    def claim(self, number, label, plan_hash):
        if type(number) is not int or number < 1 or not isinstance(label, str) or not label or not isinstance(plan_hash, str) or not re.fullmatch(r'[0-9a-f]{64}', plan_hash):
            raise ValueError('invalid claim')
        with closing(self.connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                if not db.execute('SELECT 1 FROM adoption WHERE number=? AND label=?', (number, label)).fetchone():
                    raise ValueError('label is not attributed')
                db.execute('INSERT INTO fences VALUES (?,?,?)', (number, plan_hash, 'held'))
                db.execute('COMMIT')
            except Exception:
                db.execute('ROLLBACK')
                raise

    def mark_uncertain(self, number, plan_hash):
        with closing(self.connect()) as db:
            if db.execute("UPDATE fences SET state='uncertain' WHERE number=? AND plan_hash=? AND state='held'", (number, plan_hash)).rowcount != 1:
                raise ValueError('matching held fence required')

    def record_step(self, number, plan_hash, phase, details):
        phases = ('add:before', 'add:after', 'remove:before', 'remove:after')
        if phase not in phases or not isinstance(details, dict) or not details:
            raise ValueError('invalid step')
        encoded = json.dumps(details, sort_keys=True, separators=(',', ':'), allow_nan=False)
        with closing(self.connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                fence = db.execute('SELECT plan_hash,state FROM fences WHERE number=?', (number,)).fetchone()
                if fence != (plan_hash, 'held'):
                    raise ValueError('matching held fence required')
                count = db.execute('SELECT COUNT(*) FROM steps WHERE number=? AND plan_hash=?', (number, plan_hash)).fetchone()[0]
                if count >= len(phases) or phases[count] != phase:
                    raise ValueError('unexpected step order')
                db.execute('INSERT INTO steps VALUES (?,?,?,?,?)', (number, plan_hash, count, phase, encoded))
                db.execute('COMMIT')
            except Exception:
                db.execute('ROLLBACK')
                raise

    def inspect(self, number):
        """Return retained state for independent operator recovery; never release a fence."""
        with closing(self.connect()) as db:
            fence = db.execute('SELECT plan_hash,state FROM fences WHERE number=?', (number,)).fetchone()
            if fence is None:
                return None
            rows = db.execute('SELECT phase,details FROM steps WHERE number=? AND plan_hash=? ORDER BY sequence',
                              (number, fence[0])).fetchall()
            return {'planSha256': fence[0], 'state': fence[1],
                    'steps': [(phase, json.loads(details)) for phase, details in rows]}

