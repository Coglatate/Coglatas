"""Durable intent/observation records for the inactive additive executor.

This ledger does not authenticate the caller or exclude other databases and
GitHub integrations. A host must establish those properties before use. An
observation records what the caller observed, not proof of exclusive ownership.
"""
import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)


def digest(value):
    return hashlib.sha256(encode(value).encode('utf-8')).hexdigest()


class AdditiveLedger:
    def __init__(self, path):
        self.path = Path(path).resolve()
        with closing(self.connect(create=True)) as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS intents (
                    digest TEXT PRIMARY KEY, number INTEGER NOT NULL, intent TEXT NOT NULL,
                    state TEXT NOT NULL CHECK(state IN ('held','uncertain','complete')),
                    after_json TEXT, after_digest TEXT);
                CREATE UNIQUE INDEX IF NOT EXISTS one_fenced_record_per_pr ON intents(number);
                CREATE TRIGGER IF NOT EXISTS immutable_intent BEFORE UPDATE OF digest,number,intent ON intents
                    BEGIN SELECT RAISE(ABORT, 'immutable intent'); END;
                CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON intents
                    BEGIN SELECT RAISE(ABORT, 'immutable record'); END;
                CREATE TRIGGER IF NOT EXISTS no_reopen BEFORE UPDATE ON intents
                    WHEN OLD.state='complete' OR (OLD.state='uncertain' AND NEW.state!='uncertain')
                    BEGIN SELECT RAISE(ABORT, 'terminal or uncertain record'); END;
            ''')

    def connect(self, *, create=False):
        mode = 'rwc' if create else 'rw'
        db = sqlite3.connect(f'{self.path.as_uri()}?mode={mode}', uri=True, timeout=10, isolation_level=None)
        db.execute('PRAGMA synchronous=FULL')
        return db

    @staticmethod
    def _validate(intent):
        keys = {'number', 'head', 'decision', 'beforeLabels', 'add', 'registrySha256', 'mainSha'}
        if (not isinstance(intent, dict) or set(intent) != keys or type(intent['number']) is not int
                or intent['number'] < 1 or not isinstance(intent['head'], str)
                or not re.fullmatch('[0-9a-f]{40}', intent['head'])
                or not isinstance(intent['mainSha'], str) or not re.fullmatch('[0-9a-f]{40}', intent['mainSha'])
                or not isinstance(intent['registrySha256'], str) or not re.fullmatch('[0-9a-f]{64}', intent['registrySha256'])
                or not isinstance(intent['decision'], str) or not intent['decision']
                or not isinstance(intent['add'], str) or not intent['add'].startswith('review: ')
                or not isinstance(intent['beforeLabels'], list)
                or any(not isinstance(x, str) or not x for x in intent['beforeLabels'])
                or len(set(intent['beforeLabels'])) != len(intent['beforeLabels'])
                or intent['add'] in intent['beforeLabels']):
            raise ValueError('invalid additive intent')

    def prepare(self, intent):
        self._validate(intent)
        text, key = encode(intent), digest(intent)
        with closing(self.connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                # Replays do not constitute a fresh admission, even for identical input.
                db.execute('INSERT INTO intents(digest,number,intent,state) VALUES (?,?,?,?)',
                           (key, intent['number'], text, 'held'))
                db.execute('COMMIT')
            except Exception:
                db.execute('ROLLBACK')
                raise
        return {'status': 'durable-fenced', 'intentSha256': key, 'number': intent['number']}

    def complete(self, intent, after):
        self._validate(intent)
        if (not isinstance(after, list) or any(not isinstance(x, str) or not x for x in after)
                or len(set(after)) != len(after)
                or set(after) != set(intent['beforeLabels']) | {intent['add']}):
            raise ValueError('postcondition does not match intent')
        key, after_text, after_hash = digest(intent), encode(after), digest(after)
        with closing(self.connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                changed = db.execute("UPDATE intents SET state='complete',after_json=?,after_digest=? "
                                     "WHERE digest=? AND number=? AND intent=? AND state='held'",
                                     (after_text, after_hash, key, intent['number'], encode(intent))).rowcount
                if changed != 1:
                    raise ValueError('matching held intent required')
                db.execute('COMMIT')
            except Exception:
                db.execute('ROLLBACK')
                raise
        return {'status': 'durable-complete', 'intentSha256': key,
                'afterSha256': after_hash, 'number': intent['number']}

    def uncertain(self, intent):
        self._validate(intent)
        with closing(self.connect()) as db:
            changed = db.execute("UPDATE intents SET state='uncertain' WHERE digest=? AND number=? "
                                 "AND intent=? AND state='held'",
                                 (digest(intent), intent['number'], encode(intent))).rowcount
            if changed != 1:
                raise ValueError('matching held intent required')

    def has_unresolved(self, number):
        if type(number) is not int or number < 1:
            raise ValueError('invalid pull request number')
        with closing(self.connect()) as db:
            # Completion records are observations, not authenticated provenance.
            # They remain fenced until a separately qualified recovery mechanism exists.
            return db.execute('SELECT 1 FROM intents WHERE number=?', (number,)).fetchone() is not None
