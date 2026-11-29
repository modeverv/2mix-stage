"""Lyrics lookup via LRCLIB (https://lrclib.net) — a free, open lyrics API made for music players.

Lyrics are fetched on demand (or prefetched politely in the background) and cached in SQLite.
They are only displayed locally; nothing is redistributed.
"""
from __future__ import annotations

import json
import re
import unicodedata
import urllib.parse
import urllib.request

import db

API = "https://lrclib.net/api"
UA = "2MIX-STAGE/1.0 (local karaoke player)"

_NOISE = re.compile(
    r"off\s*_?vocal|on\s*_?vocal|オフボーカル|オンボーカル|オフボ|ニコカラ|カラオケ|karaoke|"
    r"\b2\s*mix\b|\binst(?:rumental)?\b|インスト|音源配布|配布|ピアノ伴奏|伴奏|オケ|"
    r"ガイドメロディー?(?:なし|無し|あり|有り|付き?)?|ガイドメロ(?:なし|あり|付き?)?|ふりがな|フリガナ|ルビ付?き?|歌える音源|練習用|アニソン|\bBGM\b|20\d\d年?|"
    r"静止画(?:バージョン|ver\.?)?|修正版?|再うp|再アップ|改訂版?|歌詞(?:付き|あり|なし)?|字幕|ガイド(?:メロ)?(?:あり|なし|付き)?|"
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
    t = re.sub(r"[♪♬♫☆★◆◇■□●○※]+", " ", t)
    t = _BRACKETS.sub(keep, t)
    t = _NOISE.sub(" ", t)
    t = re.sub(r"[\s　]+", " ", t).strip(" 　-_/／|｜~〜・")
    artist = ""
    for sep in (" / ", "／", "/", " - ", " feat.", " ft."):
        if sep in t:
            a, b = t.split(sep, 1)
            if a.strip() and b.strip():
                t, artist = a.strip(), b.strip(" 　-_/／,、，")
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
    # NFKC: full-width "ＷＡＫＥ" and half-width "ｶﾗｵｹ" compare equal to their normal forms
    return re.sub(r"[\s　\W_]+", "", unicodedata.normalize("NFKC", s or "")).lower()


_JA = re.compile(r"[ぁ-んァ-ヶ一-龯]")


_PAREN = re.compile(r"\s*[(（\[［][^)）\]］]*[)）\]］]")
_SPLIT_ARTISTS = re.compile(r"\s*(?:,|、|，|&|＆|/|／|・|\bfeat\.?|\bft\.?|\bwith\b|\bx\b|×|\(|\)|（|）)\s*", re.I)


def _title_key(s: str) -> str:
    """Song name without '(feat. …)', '(… Ver.)', '[Remix]' etc."""
    return _norm(_PAREN.sub("", s)) or _norm(s)


def _names(s: str) -> list[str]:
    return [n for n in (_norm(x) for x in _SPLIT_ARTISTS.split(s or "")) if len(n) >= 2]


def artist_hints(track_row: dict, guessed_artist: str) -> list[str]:
    """Who might have sung this: artist parsed from the title, piapro creator, niconico tags."""
    # (name, loose): names from the title / piapro creator may match partially ("ryo" ⊂ "ryo(supercell)"),
    # niconico tags only exactly (a tag "LiSA" must not match "ELISA")
    hints = [(n, True) for n in _names(guessed_artist) + _names(track_row.get("artist") or "")]
    if track_row.get("source") == "niconico":
        hints += [(n, False) for n in (_norm(t) for t in (track_row.get("tags") or "").split()) if len(n) >= 2]
    seen, out = set(), []
    for n, loose in hints:
        if n not in seen:
            seen.add(n); out.append((n, loose))
    return out


def judge(c: dict, track: str, hints: list, duration: int) -> float:
    """Score a candidate, or -99 to reject it. Strict on purpose: wrong lyrics are worse than none."""
    if c["instrumental"] or not (c["synced"] or c["plain"]):
        return -99
    nt = _title_key(track)
    cand = _names(c["artist"])
    ct_keys = {_title_key(c["track"]), _norm(c["track"])}
    artist_in_title = False
    if not nt or nt not in ct_keys:
        # "マシュマロ DECO*27" = song + the candidate's own artist name
        artist_in_title = any(nt.startswith(k) and nt[len(k):] in cand for k in ct_keys if k)
        if not artist_in_title:
            return -99                                    # song name must match exactly
    artist_ok = artist_in_title or any(h == n or (loose and min(len(h), len(n)) >= 3 and (h in n or n in h))
                                       for h, loose in hints for n in cand)
    named = [h for h, loose in hints if loose]            # singers we actually read off the title / creator
    d = abs(duration - c["duration"]) if duration and c["duration"] else None
    if artist_ok:
        if d is not None and d > 40:
            return -99                                    # same singer, clearly a different take/song
    elif named:
        # we know the singer and the names differ: only allow the romanised-name case
        # (e.g. 浦島太郎 vs "Taro Urashima"), and only when the length agrees closely
        def script(x):  # "ja" / "latin" / "mixed"
            ja, la = bool(_JA.search(x)), bool(re.search(r"[a-z]", x))
            return "mixed" if ja and la else "ja" if ja else "latin"
        cs = script(_norm(c["artist"]))
        romanised = any({script(h), cs} == {"ja", "latin"} for h in named)
        if not romanised or d is None or d > 3:
            return -99
    else:
        if d is None or d > 8:
            return -99                                    # nothing to go on but the title: need the length too
    s = 2.0 + (3 if c["synced"] else 0) + (5 if artist_ok else 0)   # the right singer beats everything
    if d is not None:
        s += 2 if d <= 4 else 1 if d <= 12 else 0
    if re.search(r"cover|remix|live|acoustic", c["track"], re.I) and not re.search(r"cover|remix|live|acoustic", track, re.I):
        s -= 1
    return s


def candidates(track_row: dict, q: str | None = None) -> list[dict]:
    t, a = guess(track_row["title"])
    hints = artist_hints(track_row, a)
    query = q or (f"{t} {a}".strip())
    found = search(query)
    if not found and a and not q:
        found = search(t)
    for c in found:
        c["score"] = judge(c, t, hints, track_row.get("duration") or 0)
    found.sort(key=lambda c: c["score"], reverse=True)
    return found


def _save_candidate(track_id: str, c: dict, provider: str = "lrclib") -> dict:
    db.lyrics_put(track_id, status="ok", provider=provider, ext_id=str(c["id"]),
                  match_title=c["track"], match_artist=c["artist"],
                  synced=c["_syncedText"], plain=c["_plainText"])
    return db.lyrics_get(track_id)


def fetch_best(track_row: dict) -> dict:
    """Look up and cache the best match. Always leaves a row (status none if not found)."""
    try:
        cs = candidates(track_row)
    except Exception:
        return db.lyrics_get(track_row["id"]) or {"status": "error"}
    best = cs[0] if cs and cs[0]["score"] > 0 else None
    if best:
        return _save_candidate(track_row["id"], best)
    # no trustworthy match: also drop any earlier (now rejected) lyrics text
    db.lyrics_put(track_row["id"], status="none", provider="", ext_id="", match_title="", match_artist="",
                  synced="", plain="")
    return db.lyrics_get(track_row["id"])


def choose(track_id: str, lrclib_id: int) -> dict:
    r = _get(f"get/{int(lrclib_id)}", {})
    c = {"id": r["id"], "track": r.get("trackName") or "", "artist": r.get("artistName") or "",
         "_syncedText": r.get("syncedLyrics") or "", "_plainText": r.get("plainLyrics") or ""}
    return _save_candidate(track_id, c, provider="lrclib-pick")   # chosen by the user


def public(row: dict | None, track_row: dict) -> dict:
    t, a = guess(track_row["title"])
    out = {"guess": {"track": t, "artist": a}}
    if row:
        out.update({k: row[k] for k in ("status", "provider", "ext_id", "match_title", "match_artist",
                                        "synced", "plain", "offset_sec")})
        if row["status"] not in ("ok", "manual"):
            out.update(synced="", plain="", match_title="", match_artist="")
    else:
        out["status"] = "missing"
    return out
