"""2mix / off-vocal collector for niconico and piapro.

- niconico: official Snapshot Search API v2 (metadata only)
- piapro:   NOT collected any more (see PIAPRO_AUTO_COLLECT); tracks collected by older versions stay in the library.

Incremental: every run fetches only items newer than what is already in the DB
(stops paging when it reaches known items), with a polite delay between requests.
"""
from __future__ import annotations

import html
import json
import os
import re
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

import db

UA = "Mozilla/5.0 (Macintosh) Karaoke2mixCollector/1.0"
NICO_API = "https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search"
NICO_QUERY = "オフボーカル OR offvocal OR off_vocal OR カラオケ OR ニコカラ OR 2mix OR 音源配布 OR karaoke"
# piapro 利用規約 第8条: 「当社が許諾した機関を除き、本サイトのコンテンツをクローリング、スクレイピングすること」は禁止。
# Off until piapro (Crypton) permits it.
PIAPRO_AUTO_COLLECT = False
PIAPRO_TAGS = ["オフボーカル", "カラオケ", "インスト", "オケ"]
PIAPRO_MAX_PAGES_FIRST = 3      # first run: how deep to backfill per tag
PIAPRO_MAX_PAGES = 20           # safety cap for incremental runs
NICO_FIRST_LIMIT = 500
NICO_POPULAR_LIMIT = 2000       # one-time: most viewed karaoke uploads of all time
LYRICS_PER_RUN = 150            # lyrics prefetch per collect run
LYRICS_DELAY = 0.6
REQUEST_DELAY = 1.0             # seconds between requests to each site

KARAOKE_WORDS = re.compile(
    r"off\s*_?vocal|オフボ|カラオケ|ニコカラ|2\s*mix|\binst\b|karaoke|伴奏|instrumental|音源配布",
    re.I,
)


def _ssl_context() -> ssl.SSLContext:
    """python.org builds on macOS often lack a CA bundle; fall back to certifi or the system keychain."""
    ctx = ssl.create_default_context()
    try:
        import certifi  # type: ignore
        ctx.load_verify_locations(certifi.where())
        return ctx
    except Exception:
        pass
    if sys.platform == "darwin":
        pem = os.path.join(os.path.expanduser("~"), ".karaoke2mix", "system-ca.pem")
        try:
            if not os.path.exists(pem):
                os.makedirs(os.path.dirname(pem), exist_ok=True)
                out = subprocess.run(
                    ["security", "find-certificate", "-a", "-p",
                     "/System/Library/Keychains/SystemRootCertificates.keychain",
                     "/Library/Keychains/System.keychain"],
                    capture_output=True, check=True).stdout
                with open(pem, "wb") as f:
                    f.write(out)
            ctx.load_verify_locations(pem)
        except Exception:
            pass
    return ctx


SSL_CTX = _ssl_context()


def _get(url: str, timeout: int = 20) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "ja"})
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as r:
        return r.read()


class Collector:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.thread: threading.Thread | None = None
        self.state = {"running": False, "phase": "idle", "message": "", "new": 0,
                      "started_at": None, "finished_at": None, "log": []}

    # ---------------------------------------------------------------- control
    def start(self) -> bool:
        with self.lock:
            if self.state["running"]:
                return False
            self.state.update(running=True, phase="starting", message="", new=0,
                              started_at=_now(), finished_at=None, log=[])
            self.thread = threading.Thread(target=self._run, daemon=True)
            self.thread.start()
            return True

    def status(self) -> dict:
        with self.lock:
            return json.loads(json.dumps(self.state))

    def _log(self, msg: str) -> None:
        with self.lock:
            self.state["message"] = msg
            self.state["log"] = (self.state["log"] + [f"{datetime.now():%H:%M:%S} {msg}"])[-60:]

    def _phase(self, p: str) -> None:
        with self.lock:
            self.state["phase"] = p

    def _added(self, n: int) -> None:
        with self.lock:
            self.state["new"] += n

    def _run(self) -> None:
        run_id = db.start_run()
        err = None
        try:
            self._phase("niconico")
            self.collect_niconico()
            if PIAPRO_AUTO_COLLECT:
                self._phase("piapro")
                self.collect_piapro()
            self._phase("fame")
            import fame
            fame.run(self._log, self._added)
            self._phase("lyrics")
            self.prefetch_lyrics()
        except Exception as e:  # keep the app alive whatever happens
            err = repr(e)
            self._log(f"エラー: {e}")
        finally:
            new = self.state["new"]
            db.finish_run(run_id, new, err)
            self._log(f"完了: 新着 {new} 件")
            with self.lock:
                self.state.update(running=False, phase="idle", finished_at=_now())

    # --------------------------------------------------------------- niconico
    def collect_niconico(self) -> None:
        # watermark of the incremental pass (searches/back-fills don't move it)
        latest = db.meta_get("nico_latest") or db.latest_published("niconico")
        newest = latest or ""
        offset, limit, total_new = 0, 100, 0
        cap = NICO_FIRST_LIMIT if not latest else 1600
        while offset < cap:
            self._log(f"niconico 検索中… offset={offset}")
            data = nico_search(NICO_QUERY, "-startTime", offset, limit, after=latest)
            items = data.get("data", [])
            newest = max([newest] + [it.get("startTime", "") for it in items])
            rows = nico_rows(items)
            n = db.upsert_tracks(rows)
            total_new += n
            self._added(n)
            if len(items) < limit:
                break
            offset += limit
            time.sleep(REQUEST_DELAY)
        if newest:
            db.meta_set("nico_latest", newest)
        self._log(f"niconico: 新着 {total_new} 件")
        if db.meta_get("nico_popular_done") != "1":
            self.collect_niconico_popular()

    def collect_niconico_popular(self) -> None:
        """One-time back-fill of the most-played karaoke uploads of all time (famous songs)."""
        added = 0
        for offset in range(0, NICO_POPULAR_LIMIT, 100):
            self._log(f"niconico 人気オケを取得中… {offset}/{NICO_POPULAR_LIMIT}")
            data = nico_search(NICO_QUERY, "-viewCounter", offset, 100)
            items = data.get("data", [])
            n = db.upsert_tracks(nico_rows(items), run_id=None)
            added += n
            self._added(n)
            if len(items) < 100:
                break
            time.sleep(REQUEST_DELAY)
        db.meta_set("nico_popular_done", "1")
        self._log(f"niconico 人気オケ: {added} 件追加")

    # ----------------------------------------------------------------- lyrics
    def prefetch_lyrics(self) -> None:
        import lyrics
        todo = db.tracks_without_lyrics(LYRICS_PER_RUN)
        hit = 0
        for k, t in enumerate(todo, 1):
            self._log(f"歌詞を探しています… {k}/{len(todo)}")
            r = lyrics.fetch_best(t)
            if r.get("status") == "ok":
                hit += 1
            time.sleep(LYRICS_DELAY)
        self._log(f"歌詞: {len(todo)} 曲を調べて {hit} 曲見つかりました")

    # ----------------------------------------------------------------- piapro
    def collect_piapro(self) -> None:
        total_new = 0
        for tag in PIAPRO_TAGS:
            # Until a tag has been back-filled once, walk a few pages deep even if
            # page 1 is already known (an interrupted first run resumes here).
            backfilled = db.meta_get(f"piapro_backfilled:{tag}") == "1"
            max_pages = PIAPRO_MAX_PAGES if backfilled else PIAPRO_MAX_PAGES_FIRST
            completed = False
            for page in range(1, max_pages + 1):
                url = f"https://piapro.jp/content_tag/audio/{urllib.parse.quote(tag)}/{page}"
                self._log(f"piapro #{tag} p{page} 取得中…")
                try:
                    body = _get(url).decode("utf-8", "replace")
                except Exception as e:
                    self._log(f"piapro #{tag}: {e}")
                    completed = page > 1
                    break
                time.sleep(REQUEST_DELAY)
                ids = list(dict.fromkeys(re.findall(r'href="/t/([A-Za-z0-9_\-]+)"', body)))
                if not ids:
                    completed = True
                    break
                unknown = [i for i in ids if not db.exists(f"pia:{i}") and not db.meta_get(f"pia_skip:{i}")]
                for k, cid in enumerate(unknown, 1):
                    self._log(f"piapro #{tag} p{page} 詳細 {k}/{len(unknown)}")
                    row = self._piapro_detail(cid, tag)
                    time.sleep(REQUEST_DELAY)
                    if row:
                        n = db.upsert_tracks([row])
                        total_new += n
                        self._added(n)
                    else:
                        db.meta_set(f"pia_skip:{cid}", "1")  # not audio / no stream: don't refetch
                # Listing is newest-first: once a whole page is known we're caught up.
                if not unknown and backfilled:
                    completed = True
                    break
            else:
                completed = True
            if completed and not backfilled:
                db.meta_set(f"piapro_backfilled:{tag}", "1")
        self._log(f"piapro: 新着 {total_new} 件")

    def _piapro_detail(self, cid: str, tag: str) -> dict | None:
        try:
            body = _get(f"https://piapro.jp/t/{cid}").decode("utf-8", "replace")
        except Exception as e:
            self._log(f"piapro {cid}: {e}")
            return None
        mp3 = re.search(r"https?://cdn\.piapro\.jp/mp3_a/[^\"' ]+?\.mp3", body)
        if not mp3:
            return None  # not an audio work or not streamable
        def og(name: str) -> str:
            m = re.search(rf'property="og:{name}" content="([^"]*)"', body) or \
                re.search(rf'og:{name}" content="([^"]*)"', body)
            return html.unescape(m.group(1)) if m else ""
        title = og("title").replace("[piaproオンガク]", "").strip()
        date = re.search(r"投稿日：(20\d\d)/(\d\d)/(\d\d) (\d\d):(\d\d)(?::(\d\d))?", body)
        published = ""
        if date:
            y, mo, d, h, mi, s = date.groups()
            published = f"{y}-{mo}-{d}T{h}:{mi}:{s or '00'}+09:00"
        artist = ""
        m = re.search(r'class="contents_creator_txt">([^<]+)<', body)
        if m:
            artist = html.unescape(m.group(1)).strip()
        thumb = og("image")
        return {
            "id": f"pia:{cid}",
            "source": "piapro",
            "title": title or cid,
            "artist": artist,
            "page_url": f"https://piapro.jp/t/{cid}",
            "media_ref": mp3.group(0),
            "thumb": thumb,
            "published_at": published,
            "duration": 0,
            "tags": tag,
            "views": 0,
        }


STRONG_WORDS = re.compile(r"off\s*_?vocal|オフボ|ニコカラ|2\s*mix|\binst\b|karaoke|音源配布", re.I)


def nico_search(q: str, sort: str, offset: int, limit: int, after: str | None = None,
                targets: str = "title,tags") -> dict:
    params = {
        "q": q,
        "targets": targets,
        "fields": "contentId,title,startTime,userId,thumbnailUrl,lengthSeconds,viewCounter,tags",
        "_sort": sort,
        "_offset": str(offset),
        "_limit": str(limit),
        "_context": "karaoke2mix-player",
    }
    if after:
        params["filters[startTime][gt]"] = after
    return json.loads(_get(NICO_API + "?" + urllib.parse.urlencode(params)))


def nico_rows(items: list[dict]) -> list[dict]:
    rows = []
    for it in items:
        if not is_karaokeish(it.get("title", ""), it.get("tags", "")):
            continue
        cid = it["contentId"]
        rows.append({
            "id": f"nico:{cid}",
            "source": "niconico",
            "title": it.get("title", ""),
            "artist": "",
            "page_url": f"https://www.nicovideo.jp/watch/{cid}",
            "media_ref": cid,
            "thumb": it.get("thumbnailUrl") or "",
            "published_at": it.get("startTime", ""),
            "duration": it.get("lengthSeconds") or 0,
            "tags": it.get("tags") or "",
            "views": it.get("viewCounter") or 0,
        })
    return rows


KARAOKE_OR = "(オフボーカル OR offvocal OR off_vocal OR カラオケ OR ニコカラ OR 2mix OR karaoke OR 音源配布)"


def search_remote(q: str, limit: int = 100) -> dict:
    """On-demand: find karaoke tracks for a song across all time (most viewed first)."""
    q = q.strip()
    if not q:
        return {"found": 0, "new": 0, "ids": []}
    data = nico_search(f"{q} {KARAOKE_OR}", "-viewCounter", 0, limit)
    rows = nico_rows(data.get("data", []))
    new = db.upsert_tracks(rows, run_id=None)
    if new:
        import fame
        fame.recompute()
    return {"found": len(rows), "new": new, "ids": [r["id"] for r in rows]}


def is_karaokeish(title: str, tags: str) -> bool:
    """Drop obvious noise (game walkthroughs, plain vocal covers)."""
    text = f"{title} {tags}"
    if not KARAOKE_WORDS.search(text):
        return False
    if "歌ってみた" in title and not STRONG_WORDS.search(title):
        return False
    return True


def _now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


_ORIG_CACHE: dict = {}
_COVERISH = re.compile(r"歌いました|歌った|歌わせ|cover|カバー|弾い|叩い|演奏|吹い|アレンジ|remix|リミックス|MAD|手描き|踊", re.I)
_NOT_ORIGINAL = "-オフボーカル -offvocal -off_vocal -カラオケ -ニコカラ -歌ってみた -弾いてみた -踊ってみた -インスト -2mix"


def find_originals(track_row: dict) -> dict:
    """Vocal originals for a karaoke track: YouTube (from harvested stats, no quota) + niconico search."""
    if track_row["id"] in _ORIG_CACHE:
        return _ORIG_CACHE[track_row["id"]]
    import fame
    import lyrics
    t, a = lyrics.guess(track_row["title"])
    lr = db.lyrics_get(track_row["id"]) or {}
    if lr.get("match_title") and fame.norm(lr["match_title"]) == fame.norm(t):
        a = a or lr.get("match_artist") or ""   # trust the lyrics match only when the song name agrees
    key = fame.norm(t)
    out = {"song": t, "artist": a, "youtube": [], "niconico": []}
    with db._lock:
        try:
            rows = db.conn().execute(
                "SELECT id, title, channel, views FROM yt_videos WHERE song_key=? ORDER BY views DESC LIMIT 3",
                (key,)).fetchall()
        except Exception:
            rows = []
    out["youtube"] = [{"url": f"https://www.youtube.com/watch?v={r['id']}", "title": r["title"],
                       "by": r["channel"], "views": r["views"]} for r in rows]
    try:
        data = nico_search(f"{t} {_NOT_ORIGINAL}", "-viewCounter", 0, 20, targets="title")
        for it in data.get("data", []):
            title = it.get("title", "")
            if is_karaokeish(title, "") or _COVERISH.search(title) or (key and key not in fame.norm(title)):
                continue
            out["niconico"].append({"url": f"https://www.nicovideo.jp/watch/{it['contentId']}", "title": title,
                                    "by": "", "views": it.get("viewCounter") or 0})
            if len(out["niconico"]) >= 3:
                break
    except Exception:
        pass
    q = urllib.parse.quote(f"{t} {a}".strip())
    out["youtube_search"] = f"https://www.youtube.com/results?search_query={q}"
    out["niconico_search"] = f"https://www.nicovideo.jp/search/{urllib.parse.quote(t)}?sort=v&order=d"
    _ORIG_CACHE[track_row["id"]] = out
    return out
