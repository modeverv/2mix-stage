"""Lyrics lookup via LRCLIB (https://lrclib.net) — a free, open lyrics API made for music players.

Lyrics are fetched on demand (or prefetched politely in the background) and cached in SQLite.
They are only displayed locally; nothing is redistributed.
"""
from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request

import db

API = "https://lrclib.net/api"
UA = "2MIX-STAGE/1.0 (local karaoke player)"

_NOISE = re.compile(
    r"off\s*_?vocal|on\s*_?vocal|オフボーカル|オンボーカル|オフボ|ニコカラ|カラオケ|karaoke|"
    r"\b2\s*mix\b|\binst(?:rumental)?\b|インスト|音源配布|配布|ピアノ伴奏|伴奏|オケ|"
    r"静止画(?:バージョン|ver\.?)?|歌詞(?:付き|あり|なし)?|字幕|ガイド(?:メロ)?(?:あり|なし|付き)?|"
    r"[+\-−]\s*\d+\s*(?:key)?|原曲キー|キー|ver\.?\s*\S*|full|フル|short|ショート",
    re.I,
)
_BRACKETS = re.compile(r"[【\[［(（〔<＜《「『]([^】\]］)）〕>＞》」』]*)[】\]］)）〕>＞》」』]")


def guess(title: str) -> tuple[str, str]:
    """Best-effort (track, artist) from a messy upload title."""
    t = title
    # bracket groups: drop the ones that are just karaoke noise, keep e.g. artist names
    def keep(m: re.Match) -> str:
        inner = m.group(1)
        return " " if not _NOISE.sub("", inner).strip(" 　/／-_・") else f" {inner} "
    t = _BRACKETS.sub(keep, t)
    t = _NOISE.sub(" ", t)
    t = re.sub(r"[\s　]+", " ", t).strip(" 　-_/／|｜~〜・")
    artist = ""
    for sep in (" / ", "／", "/", " - ", " feat.", " ft."):
        if sep in t:
            a, b = t.split(sep, 1)
            if a.strip() and b.strip():
                t, artist = a.strip(), b.strip(" 　-_/／")
                break
    return t, artist


def _get(path: str, params: dict) -> object:
    url = f"{API}/{path}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    from collector import SSL_CTX
    with urllib.request.urlopen(req, timeout=15, context=SSL_CTX) as r:
        return json.loads(r.read())


def search(q: str) -> list[dict]:
    if not q.strip():
        return []
    res = _get("search", {"q": q})
    return [
        {"id": r["id"], "track": r.get("trackName") or "", "artist": r.get("artistName") or "",
         "duration": r.get("duration") or 0, "synced": bool(r.get("syncedLyrics")),
         "plain": bool(r.get("plainLyrics")), "instrumental": bool(r.get("instrumental")),
         "_syncedText": r.get("syncedLyrics") or "", "_plainText": r.get("plainLyrics") or ""}
        for r in res if isinstance(r, dict)
    ]


def _norm(s: str) -> str:
    return re.sub(r"[\s　\W_]+", "", s).lower()


def _score(c: dict, track: str, artist: str, duration: int) -> float:
    s = 0.0
    if c["instrumental"] or not (c["synced"] or c["plain"]):
        return -99
    if c["synced"]:
        s += 3
    nt, ct = _norm(track), _norm(c["track"])
    if nt and ct == nt:
        s += 4
    elif nt and (nt in ct or ct in nt):
        s += 2
    if artist and _norm(artist) and _norm(artist) in _norm(c["artist"]):
        s += 2
    if duration and c["duration"]:
        d = abs(duration - c["duration"])
        s += 2 if d <= 4 else 1 if d <= 12 else 0
    if "cover" in c["track"].lower() or "remix" in c["track"].lower():
        s -= 1
    return s


def candidates(track_row: dict, q: str | None = None) -> list[dict]:
    t, a = guess(track_row["title"])
    query = q or (f"{t} {a}".strip())
    found = search(query)
    if not found and a and not q:
        found = search(t)
    for c in found:
        c["score"] = _score(c, t, a, track_row.get("duration") or 0)
    found.sort(key=lambda c: c["score"], reverse=True)
    return found


def _save_candidate(track_id: str, c: dict) -> dict:
    db.lyrics_put(track_id, status="ok", provider="lrclib", ext_id=str(c["id"]),
                  match_title=c["track"], match_artist=c["artist"],
                  synced=c["_syncedText"], plain=c["_plainText"])
    return db.lyrics_get(track_id)


def fetch_best(track_row: dict) -> dict:
    """Look up and cache the best match. Always leaves a row (status none if not found)."""
    try:
        cs = candidates(track_row)
    except Exception:
        return db.lyrics_get(track_row["id"]) or {"status": "error"}
    best = cs[0] if cs and cs[0]["score"] >= 3 else None
    if best:
        return _save_candidate(track_row["id"], best)
    db.lyrics_put(track_row["id"], status="none")
    return db.lyrics_get(track_row["id"])


def choose(track_id: str, lrclib_id: int) -> dict:
    r = _get(f"get/{int(lrclib_id)}", {})
    c = {"id": r["id"], "track": r.get("trackName") or "", "artist": r.get("artistName") or "",
         "_syncedText": r.get("syncedLyrics") or "", "_plainText": r.get("plainLyrics") or ""}
    return _save_candidate(track_id, c)


def public(row: dict | None, track_row: dict) -> dict:
    t, a = guess(track_row["title"])
    out = {"guess": {"track": t, "artist": a}}
    if row:
        out.update({k: row[k] for k in ("status", "provider", "ext_id", "match_title", "match_artist",
                                        "synced", "plain", "offset_sec")})
    else:
        out["status"] = "missing"
    return out
