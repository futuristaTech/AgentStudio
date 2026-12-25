"""SQLite, transactional writes and initial schema. Single scheduler process."""
import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

def now() -> str:
    return datetime.now(timezone.utc).isoformat()

def uid() -> str:
    return uuid.uuid4().hex

def dump(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))

class Database:
    def __init__(self, path: str):
        self.path = path
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.execute('PRAGMA journal_mode=WAL')
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table'").fetchone():
                schema = Path(__file__).with_name('schema.sql').read_text(encoding='utf8')
                db.executescript('BEGIN IMMEDIATE;\n' + schema + '\nCOMMIT;')
            elif db.execute('PRAGMA user_version').fetchone()[0] != 1 or not db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='result_sync'"
            ).fetchone():
                raise RuntimeError("Base incompatible. Choisissez un nouveau fichier SQLite pour Agent Studio v1.")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        try:
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def rows(self, sql, args=()):
        with self.connect() as db:
            return [dict(r) for r in db.execute(sql, args)]

    def one(self, sql, args=()):
        rows = self.rows(sql, args)
        return rows[0] if rows else None

    def insert(self, table, data, db=None):
        if db is None:
            with self.connect() as tx:
                return self.insert(table, data, tx)
        db.execute(f"INSERT INTO {table} ({','.join(data)}) VALUES ({','.join('?' for _ in data)})", tuple(data.values()))
        return data

    def audit(self, action, entity, details=None, db=None):
        return self.insert('audit', dict(id=uid(), actor='operator', action=action,
            entity_id=entity, details_json=dump(details or {}), created_at=now()), db)

    def event(self, execution, attempt, origin, key, kind, payload):
        with self.connect() as db:
            db.execute('INSERT OR IGNORE INTO events (execution_id,attempt_id,origin,dedup_key,kind,payload_json,created_at) VALUES (?,?,?,?,?,?,?)',
                (execution, attempt, origin, key, kind, dump(payload), now()))
