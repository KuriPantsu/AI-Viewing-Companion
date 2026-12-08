import hashlib
import json
import math
import re
import sqlite3
import uuid
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .models import ClipPacket


def terms(text: str) -> set[str]:
    """Index Han characters, adjacent pairs and Latin words for every film alike."""
    result = set(re.findall(r"[a-z0-9]+", text.lower()))
    for run in re.findall(r"[\u3400-\u9fff]+", text):
        result.update(run)
        result.update(run[i:i + 2] for i in range(len(run) - 1))
    return result


def lexical_order(texts: list[str], question: str) -> list[int]:
    query = terms(question)
    documents = [terms(text) for text in texts]
    frequency = Counter(term for document in documents for term in document & query)
    # Discount common characters using only the visible prefix of this film.
    weight = {term: math.log((1 + len(texts)) / (1 + count)) + 1 for term, count in frequency.items()}

    def rank(index):
        document = documents[index]
        score = sum(weight[term] for term in document & query) / math.sqrt(max(1, len(document)))
        return score, index

    return sorted(range(len(texts)), key=rank, reverse=True)


class Store:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript('''
              PRAGMA journal_mode=WAL;
              CREATE TABLE IF NOT EXISTS videos (
                video_id TEXT, version TEXT, title TEXT, duration REAL, digest TEXT,
                PRIMARY KEY(video_id,version));
              CREATE TABLE IF NOT EXISTS clips (
                video_id TEXT, version TEXT, clip_id TEXT, start REAL, end REAL, payload TEXT,
                PRIMARY KEY(video_id,version,clip_id));
              CREATE TABLE IF NOT EXISTS summaries (
                video_id TEXT, version TEXT, clip_id TEXT, model TEXT, text TEXT, usage_id TEXT,
                PRIMARY KEY(video_id,version,clip_id,model));
              CREATE TABLE IF NOT EXISTS usage (
                id TEXT PRIMARY KEY, created_at TEXT, operation TEXT, status TEXT,
                model TEXT, details TEXT, elapsed_ms REAL, cost_low REAL, cost_high REAL);
              CREATE INDEX IF NOT EXISTS clips_time ON clips(video_id,version,end);
            ''')

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=20)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def import_packet(self, packet: ClipPacket):
        payload = packet.model_dump_json()
        digest = hashlib.sha256(payload.encode()).hexdigest()
        with self.connect() as db:
            old = db.execute("SELECT digest FROM videos WHERE video_id=? AND version=?", (packet.video_id, packet.source_version)).fetchone()
            if old:
                if old["digest"] != digest:
                    raise ValueError("同一视频版本已存在不同资料，请更换 source_version，避免覆盖历史摘要。")
                return
            db.execute("INSERT INTO videos VALUES (?,?,?,?,?)", (packet.video_id, packet.source_version, packet.title, packet.duration_seconds, digest))
            db.executemany("INSERT INTO clips VALUES (?,?,?,?,?,?)", [
                (packet.video_id, packet.source_version, c.clip_id, c.start_seconds, c.end_seconds, c.model_dump_json()) for c in packet.clips
            ])

    def video(self, video_id, version):
        with self.connect() as db:
            row = db.execute("SELECT title,duration FROM videos WHERE video_id=? AND version=?", (video_id, version)).fetchone()
            return dict(row) if row else None

    def pending(self, video_id, version, cutoff, model):
        with self.connect() as db:
            return [dict(row) for row in db.execute('''SELECT c.* FROM clips c LEFT JOIN summaries s
                ON s.video_id=c.video_id AND s.version=c.version AND s.clip_id=c.clip_id AND s.model=?
                WHERE c.video_id=? AND c.version=? AND c.end<=? AND s.clip_id IS NULL ORDER BY c.start''', (model, video_id, version, cutoff))]

    def save_summary(self, clip, model, text, usage_id):
        with self.connect() as db:
            db.execute("INSERT OR IGNORE INTO summaries VALUES (?,?,?,?,?,?)", (clip["video_id"], clip["version"], clip["clip_id"], model, text, usage_id))

    @staticmethod
    def summary_rows(db, video_id, version, cutoff, model):
        return [dict(row) for row in db.execute('''SELECT c.clip_id,c.start,c.end,s.text,s.usage_id,s.model
                FROM clips c JOIN summaries s USING(video_id,version,clip_id)
                WHERE c.video_id=? AND c.version=? AND c.end<=? AND s.model=? ORDER BY c.start''', (video_id, version, cutoff, model))]

    def summaries(self, video_id, version, cutoff, model):
        with self.connect() as db:
            return self.summary_rows(db, video_id, version, cutoff, model)

    @staticmethod
    def clip_progress(db, video_id, version, cutoff, processed_count):
        total, eligible, next_end = db.execute("""SELECT COUNT(*), COUNT(CASE WHEN end<=? THEN 1 END),
            MIN(CASE WHEN end>? THEN end END) FROM clips WHERE video_id=? AND version=?""",
            (cutoff, cutoff, video_id, version)).fetchone()
        return dict(imported=bool(total), remaining=eligible-processed_count, next_update_at=next_end)

    def summary_snapshot(self, video_id, version, cutoff, model):
        with self.connect() as db:
            db.execute("BEGIN")
            rows = self.summary_rows(db, video_id, version, cutoff, model)
            return dict(records=rows, processed_until=self.coverage(rows),
                        **self.clip_progress(db, video_id, version, cutoff, len(rows)))

    @staticmethod
    def coverage(rows):
        covered = 0.0
        for row in sorted(rows, key=lambda r: r["start"]):
            if row["start"] > covered + 0.05:
                break
            covered = max(covered, row["end"])
        return covered

    def retrieve(self, video_id, version, cutoff, model, question, char_budget=6000):
        rows = self.summaries(video_id, version, cutoff, model)
        if not rows:
            return [], 0.0
        latest = len(rows) - 1
        ranked = lexical_order([row["text"] for row in rows], question)
        order = [latest, *(index for index in ranked if index != latest)]
        selected, size = [], 0
        for index in order:
            if len(selected) == 8:
                break
            row = rows[index]
            if size + len(row["text"]) > char_budget:
                continue
            selected.append(row)
            size += len(row["text"])
        return sorted(selected, key=lambda r: r["start"]), self.coverage(rows)

    def reserve_call(self, operation, model, limit):
        now = datetime.now(timezone.utc).isoformat()
        identity = str(uuid.uuid4())
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if limit > 0:
                count = db.execute("SELECT COUNT(*) FROM usage WHERE created_at>=?", (now[:10],)).fetchone()[0]
                if count >= limit:
                    raise ValueError("已达到今日 API 调用次数上限，可在 .env 调整 VIEWING_DAILY_API_CALLS。")
            db.execute("INSERT INTO usage VALUES (?,?,?,?,?,?,?,?,?)", (identity, now, operation, "pending", model, "{}", 0, None, None))
        return identity

    def finish_call(self, identity, status, details, elapsed_ms, low=None, high=None):
        with self.connect() as db:
            db.execute("UPDATE usage SET status=?,details=?,elapsed_ms=?,cost_low=?,cost_high=? WHERE id=?", (status, json.dumps(details), elapsed_ms, low, high, identity))

    def usage_report(self):
        with self.connect() as db:
            rows = [dict(row) for row in db.execute("SELECT * FROM usage ORDER BY created_at DESC LIMIT 100")]
            totals = dict(db.execute("SELECT COUNT(*) calls, COALESCE(SUM(cost_low),0) cost_low, COALESCE(SUM(cost_high),0) cost_high FROM usage").fetchone())
        for row in rows:
            row["details"] = json.loads(row["details"])
        return {"totals": totals, "recent": rows, "price_snapshot": "2026-11-16", "currency": "CNY", "cost_is_estimate": True}
