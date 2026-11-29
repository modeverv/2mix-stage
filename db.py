"""SQLite storage for collected tracks."""
from __future__ import annotations

import os
import sqlite3
import threading
from datetime import datetime, timezone

DB_PATH = os.environ.get(
    "KARAOKE2MIX_DB",
    os.path.join(os.path.expanduser("~"), ".karaoke2mix", "library.sqlite3"),
)
_lock = threading.RLock()
_conn: sqlite3.Connection | None = None

SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
    id            TEXT PRIMARY KEY,      -- nico:smXXXX / pia:XXXX
    source        TEXT NOT NULL,         -- niconico / piapro
    title         TEXT NOT NULL,
    artist        TEXT DEFAULT '',
    page_url      TEXT NOT NULL,
    media_ref     TEXT NOT NULL,         -- nico content id / piapro mp3 url
    thumb         TEXT DEFAULT '',
    published_at  TEXT DEFAULT '',
    duration      INTEGER DEFAULT 0,
    tags          TEXT DEFAULT '',
    views         INTEGER DEFAULT 0,
    collected_at  TEXT NOT NULL,
    run_id        INTEGER,
    favorite      INTEGER DEFAULT 0,
    hidden        INTEGER DEFAULT 0,
    play_count    INTEGER DEFAULT 0,
    last_played   TEXT
);
CREATE INDEX IF NOT EXISTS idx_tracks_pub ON tracks(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracks_src ON tracks(source);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS lyrics (
    track_id    TEXT PRIMARY KEY,
    status      TEXT NOT NULL,          -- ok / none / manual
    provider    TEXT DEFAULT '',        -- lrclib / manual
    ext_id      TEXT DEFAULT '',
    match_title TEXT DEFAULT '',
    match_artist TEXT DEFAULT '',
    synced      TEXT DEFAULT '',        -- LRC text
    plain       TEXT DEFAULT '',
    offset_sec  REAL DEFAULT 0,
    fetched_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at  TEXT NOT NULL,
    finished_at TEXT,
    new_count   INTEGER DEFAULT 0,
    error       TEXT
);
"""

_current_run: int | None = None


def conn() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
        _conn = sqlite3.connect(DB_PATH, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA journal_mode=WAL")
        _conn.executescript(SCHEMA)
        if "key_shift" not in {r[1] for r in _conn.execute("PRAGMA table_info(tracks)")}:
            _conn.execute("ALTER TABLE tracks ADD COLUMN key_shift INTEGER DEFAULT 0")  # karaoke key, semitones
            _conn.commit()
    return _conn


def now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def start_run() -> int:
    global _current_run
    with _lock:
        cur = conn().execute("INSERT INTO runs(started_at) VALUES (?)", (now(),))
        conn().commit()
        _current_run = cur.lastrowid
        return _current_run


def finish_run(run_id: int, new_count: int, error: str | None) -> None:
    with _lock:
        conn().execute("UPDATE runs SET finished_at=?, new_count=?, error=? WHERE id=?",
                       (now(), new_count, error, run_id))
        conn().commit()


def last_finished_run() -> sqlite3.Row | None:
    with _lock:
        return conn().execute(
            "SELECT * FROM runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1").fetchone()


_UNSET = object()


def upsert_tracks(rows: list[dict], run_id=_UNSET) -> int:
    """Insert new tracks; refresh mutable metadata of known ones. Returns #new.
    run_id=None marks tracks added by a manual search (not counted as 新着)."""
    rid = _current_run if run_id is _UNSET else run_id
    new = 0
    with _lock:
        c = conn()
        for r in rows:
            exists = c.execute("SELECT 1 FROM tracks WHERE id=?", (r["id"],)).fetchone()
            if exists:
                c.execute("UPDATE tracks SET title=?, thumb=?, views=?, tags=? WHERE id=?",
                          (r["title"], r["thumb"], r["views"], r["tags"], r["id"]))
            else:
                c.execute(
                    """INSERT INTO tracks(id,source,title,artist,page_url,media_ref,thumb,
                       published_at,duration,tags,views,collected_at,run_id)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (r["id"], r["source"], r["title"], r["artist"], r["page_url"], r["media_ref"],
                     r["thumb"], r["published_at"], r["duration"], r["tags"], r["views"],
                     now(), rid))
                new += 1
        c.commit()
    return new


def exists(track_id: str) -> bool:
    with _lock:
        return conn().execute("SELECT 1 FROM tracks WHERE id=?", (track_id,)).fetchone() is not None


def count(source: str | None = None) -> int:
    with _lock:
        if source:
            return conn().execute("SELECT COUNT(*) FROM tracks WHERE source=?", (source,)).fetchone()[0]
        return conn().execute("SELECT COUNT(*) FROM tracks").fetchone()[0]


def latest_published(source: str) -> str | None:
    with _lock:
        r = conn().execute("SELECT MAX(published_at) FROM tracks WHERE source=?", (source,)).fetchone()
        return r[0] if r and r[0] else None


def get(track_id: str) -> sqlite3.Row | None:
    with _lock:
        return conn().execute("SELECT * FROM tracks WHERE id=?", (track_id,)).fetchone()


def query(view: str = "all", q: str = "", sort: str = "new", limit: int = 2000) -> list[dict]:
    where, args = ["hidden=0"], []
    if view == "niconico":
        where.append("source='niconico'")
    elif view == "piapro":
        where.append("source='piapro'")
    elif view == "favorites":
        where.append("favorite=1")
    elif view == "recent":
        where.append("last_played IS NOT NULL")
    elif view == "famous":
        where.append("fame>0")
    elif view == "fresh":
        with _lock:
            r = conn().execute(
                "SELECT MAX(run_id) FROM tracks WHERE run_id IS NOT NULL").fetchone()
        where.append("run_id=?")
        args.append(r[0] if r and r[0] else -1)
    for word in q.split():
        where.append("(title LIKE ? OR artist LIKE ? OR tags LIKE ?)")
        args += [f"%{word}%"] * 3
    order = {
        "new": "published_at DESC",
        "old": "published_at ASC",
        "title": "title COLLATE NOCASE ASC",
        "plays": "play_count DESC, published_at DESC",
        "views": "views DESC",
        "fame": "fame DESC, views DESC",
    }.get(sort, "published_at DESC")
    if view == "recent":
        order = "last_played DESC"
    elif view == "famous" and sort == "new":
        order = "fame DESC, views DESC"
    sql = f"SELECT * FROM tracks WHERE {' AND '.join(where)} ORDER BY {order} LIMIT ?"
    with _lock:
        return [dict(r) for r in conn().execute(sql, (*args, limit)).fetchall()]


def stats() -> dict:
    with _lock:
        c = conn()
        r = c.execute("""SELECT COUNT(*) total,
              SUM(source='niconico') nico, SUM(source='piapro') pia,
              SUM(favorite=1) fav, SUM(fame>0) famous FROM tracks WHERE hidden=0""").fetchone()
        mr = c.execute("SELECT MAX(run_id) FROM tracks").fetchone()[0]
        fresh = c.execute("SELECT COUNT(*) FROM tracks WHERE run_id=? AND hidden=0",
                          (mr if mr else -1,)).fetchone()[0]
    return {"total": r["total"] or 0, "niconico": r["nico"] or 0, "piapro": r["pia"] or 0,
            "favorites": r["fav"] or 0, "famous": r["famous"] or 0, "fresh": fresh}


def set_flag(track_id: str, field: str, value: int) -> None:
    assert field in ("favorite", "hidden")
    with _lock:
        conn().execute(f"UPDATE tracks SET {field}=? WHERE id=?", (value, track_id))
        conn().commit()


def mark_played(track_id: str) -> None:
    with _lock:
        conn().execute("UPDATE tracks SET play_count=play_count+1, last_played=? WHERE id=?",
                       (now(), track_id))
        conn().commit()


def set_duration(track_id: str, seconds: int) -> None:
    with _lock:
        conn().execute("UPDATE tracks SET duration=? WHERE id=? AND (duration IS NULL OR duration=0)",
                       (seconds, track_id))
        conn().commit()


def meta_get(k: str) -> str | None:
    with _lock:
        r = conn().execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
        return r[0] if r else None


def meta_set(k: str, v: str) -> None:
    with _lock:
        conn().execute("INSERT OR REPLACE INTO meta(k,v) VALUES (?,?)", (k, v))
        conn().commit()


LYRIC_COLS = ("status", "provider", "ext_id", "match_title", "match_artist", "synced", "plain", "offset_sec")


def lyrics_get(track_id: str) -> dict | None:
    with _lock:
        r = conn().execute("SELECT * FROM lyrics WHERE track_id=?", (track_id,)).fetchone()
        return dict(r) if r else None


def lyrics_put(track_id: str, **kw) -> None:
    cur = lyrics_get(track_id) or {"status": "none", "provider": "", "ext_id": "", "match_title": "",
                                   "match_artist": "", "synced": "", "plain": "", "offset_sec": 0}
    cur.update({k: v for k, v in kw.items() if k in LYRIC_COLS})
    with _lock:
        conn().execute(
            f"INSERT OR REPLACE INTO lyrics(track_id,{','.join(LYRIC_COLS)},fetched_at) VALUES (?,{','.join('?'*len(LYRIC_COLS))},?)",
            (track_id, *[cur[c] for c in LYRIC_COLS], now()))
        conn().commit()


def tracks_without_lyrics(limit: int) -> list[dict]:
    with _lock:
        return [dict(r) for r in conn().execute(
            """SELECT t.* FROM tracks t LEFT JOIN lyrics l ON l.track_id=t.id
               WHERE l.track_id IS NULL AND t.hidden=0
               ORDER BY t.favorite DESC, t.published_at DESC LIMIT ?""", (limit,)).fetchall()]


def set_key(track_id: str, semitones: int) -> None:
    with _lock:
        conn().execute("UPDATE tracks SET key_shift=? WHERE id=?", (max(-12, min(12, int(semitones))), track_id))
        conn().commit()
