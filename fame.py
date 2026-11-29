"""Song popularity ("有名度") and famous-song driven karaoke discovery.

Sources (all official / public APIs):
  - Apple Music RSS: Japan "most played" top songs (no key)
  - niconico Snapshot API: most viewed VOCALOID originals of all time (no key)
  - YouTube Data API v3: view counts — only when the user sets an API key (free quota,
    ~100 searches/day, so it is filled in gradually)

fame = best known play count across sources (chart rank is converted to an estimate).
Tracks get the fame of the song they are a karaoke of, matched by normalized song title.
"""
from __future__ import annotations

import json
import re
import time
import urllib.parse
import urllib.request
from datetime import date

import db
from lyrics import guess

APPLE_JP = "https://rss.applemarketingtools.com/api/v2/jp/music/most-played/50/songs.json"
YT_API = "https://www.googleapis.com/youtube/v3"
VOCALOID_TOP = 300
KARAOKE_SEARCH_PER_RUN = 120
YT_SEARCH_FALLBACK = 15    # per run: search.list (100 units) only for famous songs still lacking views

SCHEMA = """
CREATE TABLE IF NOT EXISTS songs (
    key        TEXT PRIMARY KEY,       -- normalized title
    title      TEXT NOT NULL,
    artist     TEXT DEFAULT '',
    nico_views INTEGER DEFAULT 0,
    yt_views   INTEGER DEFAULT 0,
    chart_rank INTEGER DEFAULT 0,      -- Apple Music JP rank (0 = not charting)
    fame       INTEGER DEFAULT 0,
    sources    TEXT DEFAULT '',
    karaoke_checked TEXT,
    yt_checked TEXT,
    updated_at TEXT
);
"""

_SINGERS = re.compile(r"初音ミク|鏡音リン|鏡音レン|巡音ルカ|GUMI|IA|KAITO|MEIKO|重音テト|可不|flower|v\s*flower|"
                      r"結月ゆかり|東北きりたん|歌愛ユキ|音街ウナ|ずんだもん|オリジナル曲?|オリジナル|PV|MV|"
                      r"Music Video|feat\.?.*|ft\.?.*|ボカロ|VOCALOID|official", re.I)


def ensure_schema() -> None:
    c = db.conn()
    c.executescript(SCHEMA)
    cols = {r[1] for r in c.execute("PRAGMA table_info(tracks)")}
    if "fame" not in cols:
        c.execute("ALTER TABLE tracks ADD COLUMN fame INTEGER DEFAULT 0")
    if "song_key" not in cols:
        c.execute("ALTER TABLE tracks ADD COLUMN song_key TEXT DEFAULT ''")
    scols = {r[1] for r in c.execute("PRAGMA table_info(songs)")}
    if "yt_fetched" not in scols:   # when YouTube data on this row was last obtained from the API
        c.execute("ALTER TABLE songs ADD COLUMN yt_fetched TEXT")
        c.execute("UPDATE songs SET yt_fetched=COALESCE(yt_checked, updated_at) WHERE yt_views>0")
    c.commit()
    import ytfame
    ytfame.ensure_schema()
    ytfame.expire()


def norm(s: str) -> str:
    s = s.lower()
    s = re.sub(r"[\s　\-‐―ー~〜・･.,!?！？、。'\"“”‘’()（）\[\]【】「」『』]+", "", s)
    return s


def song_key_for_track(title: str) -> str:
    t, _ = guess(title)
    return norm(t)


def vocaloid_song_name(title: str) -> str:
    """Pull the song name out of a VOCALOID original's upload title."""
    def clean(x: str) -> str:
        return re.sub(r"\s+", " ", _SINGERS.sub(" ", x)).strip(" 　-_/・･&＆,、が♪")

    def ok(x: str) -> bool:
        return len(norm(x)) >= 2
    for m in re.finditer(r"[「『]([^」』]+)[」』]", title):          # 1. quoted
        if ok(clean(m.group(1))):
            return clean(m.group(1))
    rest = re.sub(r"[「『【\[][^」』】\]]*[」』】\]]", " ", title)    # 2. outside brackets
    if " - " in rest:
        rest = rest.split(" - ", 1)[1]
    if ok(clean(rest)):
        return clean(rest)
    for m in re.finditer(r"[【\[]([^】\]]+)[】\]]", title):          # 3. 【】
        if ok(clean(m.group(1))):
            return clean(m.group(1))
    return ""


def _http_json(url: str) -> dict:
    from collector import SSL_CTX, UA
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=20, context=SSL_CTX) as r:
        return json.loads(r.read())


def _upsert_song(title: str, artist: str, **vals) -> None:
    key = norm(title)
    if not key or len(key) < 2:
        return
    c = db.conn()
    with db._lock:
        row = c.execute("SELECT * FROM songs WHERE key=?", (key,)).fetchone()
        if row:
            sets = []
            args = []
            for k, v in vals.items():
                if k == "chart_rank":
                    sets.append("chart_rank=?"); args.append(v)
                elif k == "source":
                    src = set(filter(None, (row["sources"] or "").split(","))) | {v}
                    sets.append("sources=?"); args.append(",".join(sorted(src)))
                else:
                    sets.append(f"{k}=MAX({k},?)"); args.append(v)
                    if k == "yt_views":
                        sets.append("yt_fetched=?"); args.append(db.now())
            if artist and not row["artist"]:
                sets.append("artist=?"); args.append(artist)
            sets.append("updated_at=?"); args.append(db.now())
            c.execute(f"UPDATE songs SET {','.join(sets)} WHERE key=?", (*args, key))
        else:
            c.execute("INSERT INTO songs(key,title,artist,nico_views,yt_views,chart_rank,sources,updated_at,yt_fetched) "
                      "VALUES (?,?,?,?,?,?,?,?,?)",
                      (key, title, artist, vals.get("nico_views", 0), vals.get("yt_views", 0),
                       vals.get("chart_rank", 0), vals.get("source", ""), db.now(),
                       db.now() if vals.get("yt_views") else None))
        c.commit()


def recompute() -> None:
    """fame = max(YouTube views, niconico views, chart estimate); propagate to tracks."""
    c = db.conn()
    with db._lock:
        c.execute("""UPDATE songs SET fame = MAX(yt_views, nico_views,
                     CASE WHEN chart_rank>0 THEN 60000000 - chart_rank*500000 ELSE 0 END)""")
        rows = c.execute("SELECT id, title FROM tracks WHERE song_key IS NULL OR song_key=''").fetchall()
        for r in rows:
            c.execute("UPDATE tracks SET song_key=? WHERE id=?", (song_key_for_track(r["title"]), r["id"]))
        c.execute("""UPDATE tracks SET fame = COALESCE((SELECT s.fame FROM songs s WHERE s.key = tracks.song_key), 0)""")
        c.commit()


# --------------------------------------------------------------------------- sources
def refresh_lists(log) -> None:
    today = date.today().isoformat()
    if db.meta_get("fame_lists_date") == today:
        return
    try:
        feed = _http_json(APPLE_JP)["feed"]["results"]
        with db._lock:
            db.conn().execute("UPDATE songs SET chart_rank=0")
            db.conn().commit()
        for i, r in enumerate(feed, 1):
            _upsert_song(r["name"], r.get("artistName", ""), chart_rank=i, source="apple")
        log(f"有名度: Apple Music JP トップ {len(feed)} 曲")
    except Exception as e:
        log(f"有名度: Apple Music 取得失敗 {e}")
    try:
        from collector import nico_search
        got = 0
        for off in range(0, VOCALOID_TOP, 100):
            data = nico_search("VOCALOID", "-viewCounter", off, 100, targets="tagsExact")
            for it in data.get("data", []):
                name = vocaloid_song_name(it.get("title", ""))
                if name:
                    _upsert_song(name, "", nico_views=it.get("viewCounter") or 0, source="nico")
                    got += 1
            time.sleep(1)
        log(f"有名度: ニコニコ ボカロ人気曲 {got} 曲")
    except Exception as e:
        log(f"有名度: ニコニコ取得失敗 {e}")
    db.meta_set("fame_lists_date", today)


def youtube_enrich(log) -> None:
    """Bulk view counts via cheap playlist/chart endpoints (see ytfame.py), then a few
    targeted searches for famous songs that still have no YouTube number."""
    key = (db.meta_get("youtube_api_key") or "").strip()
    if not key:
        return
    import ytfame
    ytfame.harvest(key, log, _upsert_song, norm)
    yt = ytfame.YT(key, log)
    with db._lock:
        todo = db.conn().execute(
            "SELECT * FROM songs WHERE yt_views=0 AND yt_checked IS NULL ORDER BY fame DESC LIMIT ?",
            (YT_SEARCH_FALLBACK,)).fetchall()
    for s in todo:
        try:
            res = yt.call("search", 100, part="id", q=f"{s['title']} {s['artist']}".strip(),
                          type="video", maxResults=5, regionCode="JP")
            ids = [i["id"]["videoId"] for i in res.get("items", []) if i.get("id", {}).get("videoId")]
            views = 0
            if ids:
                st = yt.call("videos", 1, part="statistics", id=",".join(ids))
                views = max((int(v["statistics"].get("viewCount", 0)) for v in st.get("items", [])), default=0)
            with db._lock:
                db.conn().execute("UPDATE songs SET yt_views=MAX(yt_views,?), yt_checked=?, yt_fetched=? WHERE key=?",
                                  (views, db.now(), db.now(), s["key"]))
                db.conn().commit()
        except ytfame.Quota:
            break
        except Exception as e:
            log(f"YouTube: {e}")
            break


def discover_karaoke(log, added_cb) -> None:
    """For famous songs, search niconico for their karaoke uploads."""
    from collector import search_remote
    with db._lock:
        todo = db.conn().execute(
            "SELECT * FROM songs WHERE karaoke_checked IS NULL AND fame>0 ORDER BY fame DESC LIMIT ?",
            (KARAOKE_SEARCH_PER_RUN,)).fetchall()
    for k, s in enumerate(todo, 1):
        log(f"有名曲のオケを探しています… {k}/{len(todo)}「{s['title']}」")
        try:
            r = search_remote(s["title"], limit=20)
            added_cb(r["new"])
        except Exception as e:
            log(f"検索失敗「{s['title']}」: {e}")
        with db._lock:
            db.conn().execute("UPDATE songs SET karaoke_checked=? WHERE key=?", (db.now(), s["key"]))
            db.conn().commit()
        time.sleep(1)


def run(log, added_cb) -> None:
    ensure_schema()   # also drops YouTube data older than 30 days
    refresh_lists(log)
    recompute()
    youtube_enrich(log)
    recompute()
    discover_karaoke(log, added_cb)
    recompute()
