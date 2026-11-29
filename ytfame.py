"""Quota-efficient YouTube view counts for 有名度.

Avoids search.list (100 units) for bulk work. Video IDs come from cheap endpoints:
  - videos.list chart=mostPopular (JP, Music)      1 unit / 50 videos
  - chart playlists (e.g. "Top 100 Songs Japan")     1 unit / 50 items
  - artists' upload playlists (UC… → UU…)           1 unit / 50 items
and statistics are read 50 at a time with videos.list (1 unit).
search.list is used sparingly: once a week to find chart playlists, and to
resolve an artist's channel the first time we see that artist.

Default quota is 10,000 units/day; we keep under YT_DAILY_BUDGET.

YouTube API Services policy: API data (view counts, titles, channel info) must not be kept
longer than 30 days without being refreshed. Harvest refreshes weekly; expire() deletes
whatever was not refreshed within YT_RETENTION_DAYS.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta

import db

API = "https://www.googleapis.com/youtube/v3"
YT_DAILY_BUDGET = 8000
YT_RETENTION_DAYS = 30
ARTIST_PAGES = 6            # up to 300 most recent uploads per artist
NEW_ARTISTS_PER_RUN = 25    # channel lookups (search.list, 100 units each)
CHART_QUERIES = ["Top 100 Songs Japan", "Top 100 Music Videos Japan", "Weekly Top Songs Japan",
                 "J-Pop hits", "ボカロ 人気曲"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS yt_videos (
    id        TEXT PRIMARY KEY,
    title     TEXT,
    channel   TEXT,
    views     INTEGER DEFAULT 0,
    song_key  TEXT DEFAULT '',
    fetched   TEXT
);
CREATE TABLE IF NOT EXISTS yt_artists (
    name       TEXT PRIMARY KEY,
    channel_id TEXT DEFAULT '',
    harvested  TEXT
);
"""

# Words that decorate official upload titles but aren't part of the song name.
_DECOR = re.compile(
    r"official\s*(music\s*)?(video|audio|mv|lyric\s*video|visualizer)|music\s*video|lyric\s*video|"
    r"\bmv\b|\bpv\b|\bvideo\b|\baudio\b|\blive\b.*|\bfull\b|\bteaser\b|\btrailer\b|"
    r"ミュージックビデオ|公式|オフィシャル|歌詞付き?|ライブ.*|短縮版|フル|ver\.?\s*\S*|feat\.?.*|ft\.?.*|with\s.+",
    re.I,
)
_SKIP = re.compile(r"#shorts|ショート|cover|歌ってみた|弾いてみた|踊ってみた|reaction|メドレー|medley|作業用|BGM|"
                   r"karaoke|カラオケ|instrumental|インスト|off\s*vocal|切り抜き|配信|making|メイキング|behind|interview", re.I)


_JP = re.compile(r"[ぁ-んァ-ヶ一-龯]")


def japanese(*texts: str) -> bool:
    return any(_JP.search(t or "") for t in texts)


class Quota(Exception):
    pass


class YT:
    def __init__(self, key: str, log):
        self.key, self.log = key, log
        self.today = date.today().isoformat()
        self.used = int(db.meta_get(f"yt_units:{self.today}") or 0)

    def left(self) -> int:
        return YT_DAILY_BUDGET - self.used

    def call(self, path: str, cost: int, **params) -> dict:
        if self.used + cost > YT_DAILY_BUDGET:
            raise Quota()
        from collector import SSL_CTX, UA
        params["key"] = self.key
        url = f"{API}/{path}?{urllib.parse.urlencode(params)}"
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}),
                                        timeout=20, context=SSL_CTX) as r:
                data = json.loads(r.read())
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")
            if e.code == 403 and "quota" in body.lower():
                self.used = YT_DAILY_BUDGET
                db.meta_set(f"yt_units:{self.today}", str(self.used))
                raise Quota()
            raise
        finally:
            self.used += cost
            db.meta_set(f"yt_units:{self.today}", str(self.used))
        return data


def ensure_schema() -> None:
    db.conn().executescript(SCHEMA)
    db.conn().commit()


def expire() -> dict:
    """Delete / clear YouTube-derived data not refreshed in the last YT_RETENTION_DAYS."""
    cutoff = (datetime.now().astimezone() - timedelta(days=YT_RETENTION_DAYS)).isoformat(timespec="seconds")
    c = db.conn()
    out = {}
    with db._lock:
        out["videos"] = c.execute("DELETE FROM yt_videos WHERE fetched IS NULL OR fetched < ?", (cutoff,)).rowcount
        out["artists"] = c.execute("DELETE FROM yt_artists WHERE harvested IS NULL OR harvested < ?", (cutoff,)).rowcount
        # songs known only through YouTube: the row itself is API data
        out["songs_deleted"] = c.execute(
            "DELETE FROM songs WHERE sources='youtube' AND (yt_fetched IS NULL OR yt_fetched < ?)", (cutoff,)).rowcount
        out["songs_cleared"] = c.execute(
            "UPDATE songs SET yt_views=0, yt_checked=NULL, yt_fetched=NULL, "
            "sources=TRIM(REPLACE(REPLACE(sources,'youtube',''),',,',','),',') "
            "WHERE yt_fetched IS NOT NULL AND yt_fetched < ?", (cutoff,)).rowcount
        # chart playlist ids are refreshed weekly; usage counters older than 2 days are useless
        c.execute("DELETE FROM meta WHERE k LIKE 'yt_units:%' AND k < ?",
                  ("yt_units:" + (date.today() - timedelta(days=2)).isoformat(),))
        pl = json.loads(db.meta_get("yt_chart_playlists") or "{}")
        if pl.get("date", "") < (date.today() - timedelta(days=YT_RETENTION_DAYS)).isoformat():
            c.execute("DELETE FROM meta WHERE k='yt_chart_playlists'")
        c.commit()
    if any(out.values()):
        import fame
        fame.recompute()
    return out


# ------------------------------------------------------------------ title parsing
def song_from_video_title(title: str, artist: str = "") -> str:
    """'YOASOBI「アイドル」 Official Music Video' → 'アイドル';  'Mrs. GREEN APPLE - ライラック' → 'ライラック'"""
    if _SKIP.search(title):
        return ""
    t = title
    m = re.search(r"[「『]([^」』]+)[」』]", t)
    if m:
        t = m.group(1)
    else:
        t = re.sub(r"[【\[(（［〔][^】\])）］〕]*[】\])）］〕]", " ", t)       # drop bracketed decorations
        if artist:
            t = re.sub(re.escape(artist), " ", t, flags=re.I)
        # "Artist - Song" (J-pop style) vs "Song / Artist" (VOCALOID style)
        for sep, song_first in ((" - ", False), (" – ", False), (" — ", False), ("／", True), (" / ", True),
                                ("|", True), ("｜", True)):
            if sep in t:
                parts = [p.strip() for p in t.split(sep) if p.strip()]
                if parts:
                    t = parts[0] if (song_first or len(parts) == 1) else parts[-1]
                break
    t = _DECOR.sub(" ", t)
    t = re.sub(r"\s+", " ", t).strip(" 　-_/|・:：\"'")
    return t if 1 < len(t) <= 40 else ""


# ------------------------------------------------------------------ harvesting
def _record(yt: YT, items: list[dict], artist: str, upsert_song, norm) -> int:
    """items: videos.list resources with snippet+statistics."""
    n = 0
    c = db.conn()
    for v in items:
        sn, st = v.get("snippet", {}), v.get("statistics", {})
        views = int(st.get("viewCount", 0) or 0)
        who = artist or sn.get("channelTitle", "").replace(" - Topic", "").replace("Official", "").strip()
        name = song_from_video_title(sn.get("title", ""), who)
        key = norm(name) if name else ""
        with db._lock:
            c.execute("INSERT OR REPLACE INTO yt_videos(id,title,channel,views,song_key,fetched) VALUES (?,?,?,?,?,?)",
                      (v["id"], sn.get("title", ""), sn.get("channelTitle", ""), views, key, db.now()))
            c.commit()
        # charts are global-ish: keep only Japanese songs unless the artist came from our own lists
        if key and views and (artist or japanese(name, sn.get("title", ""), sn.get("channelTitle", ""))):
            upsert_song(name, who, yt_views=views, source="youtube")
            n += 1
    return n


def _stats(yt: YT, ids: list[str], artist: str, upsert_song, norm) -> int:
    n = 0
    for i in range(0, len(ids), 50):
        chunk = ids[i:i + 50]
        res = yt.call("videos", 1, part="snippet,statistics", id=",".join(chunk), maxResults=50)
        n += _record(yt, res.get("items", []), artist, upsert_song, norm)
    return n


def _playlist_ids(yt: YT, playlist_id: str, pages: int) -> list[str]:
    ids, token = [], None
    for _ in range(pages):
        p = {"part": "contentDetails", "playlistId": playlist_id, "maxResults": 50}
        if token:
            p["pageToken"] = token
        res = yt.call("playlistItems", 1, **p)
        ids += [it["contentDetails"]["videoId"] for it in res.get("items", []) if it.get("contentDetails")]
        token = res.get("nextPageToken")
        if not token:
            break
    return ids


def harvest(key: str, log, upsert_song, norm) -> None:
    ensure_schema()
    yt = YT(key, log)
    total = 0
    try:
        # 1. trending music in Japan (1 unit / 50)
        token = None
        for _ in range(4):
            p = {"part": "snippet,statistics", "chart": "mostPopular", "regionCode": "JP",
                 "videoCategoryId": "10", "maxResults": 50}
            if token:
                p["pageToken"] = token
            res = yt.call("videos", 1, **p)
            total += _record(yt, res.get("items", []), "", upsert_song, norm)
            token = res.get("nextPageToken")
            if not token:
                break
        log(f"YouTube 急上昇(音楽/JP): 累計 {total} 曲")

        # 2. chart playlists (found once a week with search.list)
        cached = json.loads(db.meta_get("yt_chart_playlists") or "{}")
        if not cached or cached.get("date", "") < (date.today() - timedelta(days=7)).isoformat():
            pls = []
            for q in CHART_QUERIES:
                res = yt.call("search", 100, part="snippet", q=q, type="playlist", maxResults=3, regionCode="JP")
                pls += [it["id"]["playlistId"] for it in res.get("items", []) if it.get("id", {}).get("playlistId")]
            cached = {"date": date.today().isoformat(), "ids": list(dict.fromkeys(pls))}
            db.meta_set("yt_chart_playlists", json.dumps(cached))
        for pl in cached.get("ids", []):
            ids = _playlist_ids(yt, pl, 4)
            total += _stats(yt, ids, "", upsert_song, norm)
        log(f"YouTube チャート系プレイリスト: 累計 {total} 曲")

        # 3. artists' upload playlists — artists from charts/songs/lyrics matches
        with db._lock:
            c = db.conn()
            names = [r[0] for r in c.execute(
                "SELECT artist FROM songs WHERE artist!='' GROUP BY artist ORDER BY MAX(fame) DESC LIMIT 400")]
            names += [r[0] for r in c.execute(
                "SELECT match_artist FROM lyrics WHERE match_artist!='' GROUP BY match_artist ORDER BY COUNT(*) DESC LIMIT 400")]
            done = {r[0]: (r[1], r[2]) for r in c.execute("SELECT name, channel_id, harvested FROM yt_artists")}
        week_ago = (datetime.now() - timedelta(days=7)).isoformat()
        looked_up = 0
        for name in dict.fromkeys(n.strip() for n in names if n and n.strip()):
            ch, harvested = done.get(name, ("", None))
            if harvested and harvested > week_ago:
                continue
            if not ch:
                if name in done or looked_up >= NEW_ARTISTS_PER_RUN:
                    continue  # unknown channel already tried, or lookup budget for this run used
                res = yt.call("search", 100, part="snippet", q=name, type="channel", maxResults=1, regionCode="JP")
                items = res.get("items", [])
                ch = items[0]["id"]["channelId"] if items else ""
                looked_up += 1
            if ch.startswith("UC"):
                try:
                    ids = _playlist_ids(yt, "UU" + ch[2:], ARTIST_PAGES)
                    total += _stats(yt, ids, name, upsert_song, norm)
                except urllib.error.HTTPError as e:   # uploads list hidden / channel gone: skip this artist
                    log(f"YouTube「{name}」: HTTP {e.code}")
            with db._lock:
                db.conn().execute("INSERT OR REPLACE INTO yt_artists(name, channel_id, harvested) VALUES (?,?,?)",
                                  (name, ch, db.now()))
                db.conn().commit()
            log(f"YouTube アーティスト「{name}」… 累計 {total} 曲（残り {yt.left()} ユニット）")
    except Quota:
        log("YouTube: 今日の利用枠に達しました（続きは明日）")
    except Exception as e:
        log(f"YouTube: {e}")
    log(f"YouTube 再生数: {total} 曲を更新（今日の使用 {yt.used} / {YT_DAILY_BUDGET} ユニット）")
