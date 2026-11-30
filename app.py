#!/usr/bin/env python3
"""Karaoke 2mix Player — local server + web GUI.

    python3 app.py            # starts server, auto-collects, opens the GUI
    python3 app.py --no-open  # don't open a browser window
    python3 app.py --no-collect
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import db
import fame
import lyrics
from collector import SSL_CTX, UA, Collector, find_originals, search_remote

# frozen (PyInstaller) builds keep static/ next to the server executable
HERE = os.path.dirname(os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__))
STATIC = os.path.join(HERE, "static")
COLLECTOR = Collector()
MIME = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".js": "application/javascript; charset=utf-8", ".svg": "image/svg+xml",
        ".png": "image/png", ".ico": "image/x-icon"}


class Handler(BaseHTTPRequestHandler):
    server_version = "Karaoke2mix/1.0"

    def log_message(self, fmt, *args):  # quieter console
        if "/api/status" not in (args[0] if args else ""):
            sys.stderr.write("  " + (fmt % args) + "\n")

    # ------------------------------------------------------------ helpers
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    # ------------------------------------------------------------- routes
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        qs = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        p = u.path
        host = (self.headers.get("Host") or "").split(":")
        if p in ("/", "/index.html") and host[0] == "127.0.0.1":
            # niconico's embed player refuses to play inside pages served from a bare IP
            self.send_response(302)
            self.send_header("Location", f"http://localhost:{host[1] if len(host) > 1 else 80}/")
            self.end_headers()
            return
        if p == "/api/tracks":
            return self._json(db.query(qs.get("view", "all"), qs.get("q", ""), qs.get("sort", "new")))
        if p == "/api/queue":
            return self._json(db.queue_get())
        if p == "/api/stats":
            last = db.last_finished_run()
            return self._json({**db.stats(), "last_run": dict(last) if last else None})
        if p == "/api/settings":
            k = db.meta_get("youtube_api_key") or ""
            with db._lock:
                n = db.conn().execute("SELECT COUNT(*), SUM(yt_views>0) FROM songs").fetchone()
            return self._json({"youtube_key_set": bool(k), "youtube_key_hint": (k[:4] + "…" + k[-3:]) if k else "",
                               "songs": n[0] or 0, "songs_with_youtube": n[1] or 0})
        if p == "/api/status":
            return self._json(COLLECTOR.status())
        if p.startswith("/api/lyrics/"):
            rest = p[len("/api/lyrics/"):]
            if rest.endswith("/candidates"):
                t = db.get(urllib.parse.unquote(rest[: -len("/candidates")]))
                if not t:
                    return self._json({"error": "no track"}, 404)
                try:
                    cs = lyrics.candidates(dict(t), qs.get("q") or None)
                except Exception as e:
                    return self._json({"error": str(e)}, 502)
                return self._json([{k: v for k, v in c.items() if not k.startswith("_")} for c in cs[:25]])
            t = db.get(urllib.parse.unquote(rest))
            if not t:
                return self._json({"error": "no track"}, 404)
            row = db.lyrics_get(t["id"])
            if row is None or (qs.get("refresh") and row["status"] != "manual"):
                row = lyrics.fetch_best(dict(t))
            return self._json(lyrics.public(row if row.get("status") != "error" else None, dict(t)))
        if p.startswith("/api/original/"):
            t = db.get(urllib.parse.unquote(p[len("/api/original/"):]))
            if not t:
                return self._json({"error": "no track"}, 404)
            return self._json(find_originals(dict(t)))
        if p.startswith("/stream/"):
            return self._stream(urllib.parse.unquote(p[len("/stream/"):]))
        return self._static(p)

    def do_POST(self):
        p = urllib.parse.urlparse(self.path).path
        if p == "/api/settings":
            b = self._body()
            if "youtube_api_key" in b:
                db.meta_set("youtube_api_key", (b["youtube_api_key"] or "").strip())
            return self._json({"ok": True})
        if p == "/api/search_remote":
            try:
                return self._json(search_remote(self._body().get("q", "")))
            except Exception as e:
                return self._json({"error": str(e)}, 502)
        if p.startswith("/api/lyrics/"):
            t = db.get(urllib.parse.unquote(p[len("/api/lyrics/"):]))
            if not t:
                return self._json({"error": "no track"}, 404)
            b = self._body()
            try:
                if "lrclib_id" in b:
                    lyrics.choose(t["id"], int(b["lrclib_id"]))
                elif "text" in b:
                    txt = b["text"] or ""
                    is_lrc = bool(__import__("re").search(r"^\s*\[\d+:\d", txt, __import__("re").M))
                    db.lyrics_put(t["id"], status="manual" if txt.strip() else "none", provider="manual",
                                  ext_id="", match_title="", match_artist="",
                                  synced=txt if is_lrc else "", plain="" if is_lrc else txt)
                if "offset" in b:
                    db.lyrics_put(t["id"], offset_sec=float(b["offset"]))
            except Exception as e:
                return self._json({"error": str(e)}, 502)
            return self._json(lyrics.public(db.lyrics_get(t["id"]), dict(t)))
        if p == "/api/queue" or p.startswith("/api/queue/"):
            return self._queue_post(p)
        if p == "/api/collect":
            return self._json({"started": COLLECTOR.start(), **COLLECTOR.status()})
        if p.startswith("/api/tracks/"):
            parts = p.split("/")  # ['', 'api', 'tracks', id, action]
            if len(parts) == 5:
                tid, action = urllib.parse.unquote(parts[3]), parts[4]
                b = self._body()
                if action == "favorite":
                    db.set_flag(tid, "favorite", 1 if b.get("value") else 0)
                elif action == "hide":
                    db.set_flag(tid, "hidden", 1 if b.get("value", True) else 0)
                elif action == "played":
                    db.mark_played(tid)
                elif action == "key":
                    db.set_key(tid, int(b.get("value") or 0))
                elif action == "duration":
                    db.set_duration(tid, int(b.get("seconds") or 0))
                else:
                    return self._json({"error": "unknown action"}, 404)
                return self._json({"ok": True})
        return self._json({"error": "not found"}, 404)

    # ----------------------------------------------------------- handlers
    def _queue_post(self, p: str):
        """Reservation queue (デンモク). Every call returns the full queue."""
        try:
            b = self._body()
        except ValueError:
            return self._json({"error": "bad json"}, 400)
        parts = p.split("/")  # ['', 'api', 'queue', ...]
        try:
            if len(parts) == 3:
                tid = str(b.get("track_id") or "")
                if not tid:
                    return self._json({"error": "track_id required"}, 400)
                return self._json(db.queue_add(tid, bool(b.get("top"))))
            if len(parts) == 4 and parts[3] in ("clear", "next", "stop"):
                return self._json({"clear": db.queue_clear, "next": db.queue_next,
                                   "stop": db.queue_stop}[parts[3]]())
            if len(parts) == 5 and parts[3].isdigit() and parts[4] in ("remove", "move"):
                rid = int(parts[3])
                if parts[4] == "remove":
                    return self._json(db.queue_remove(rid))
                try:
                    to = int(b.get("to"))
                except (TypeError, ValueError):
                    return self._json({"error": "to (index) required"}, 400)
                return self._json(db.queue_move(rid, to))
        except KeyError as e:
            return self._json({"error": f"not in queue / unknown track: {e.args[0]}"}, 404)
        return self._json({"error": "not found"}, 404)

    def _static(self, path: str):
        if path in ("", "/"):
            path = "/index.html"
        full = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not full.startswith(STATIC) or not os.path.isfile(full):
            return self._json({"error": "not found"}, 404)
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(full)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def _stream(self, track_id: str):
        """Proxy piapro audio so the page can use WebAudio (same origin) and seek."""
        t = db.get(track_id)
        if not t or t["source"] != "piapro":
            return self._json({"error": "not streamable"}, 404)
        headers = {"User-Agent": UA, "Referer": t["page_url"]}
        if self.headers.get("Range"):
            headers["Range"] = self.headers["Range"]
        try:
            up = urllib.request.urlopen(urllib.request.Request(t["media_ref"], headers=headers), timeout=30, context=SSL_CTX)
        except urllib.error.HTTPError as e:
            if e.code != 416:
                return self._json({"error": f"upstream {e.code}"}, 502)
            up = e
        try:
            self.send_response(up.status if hasattr(up, "status") else up.code)
            for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified"):
                if up.headers.get(h):
                    self.send_header(h, up.headers[h])
            if not up.headers.get("Accept-Ranges"):
                self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            shutil.copyfileobj(up, self.wfile, 64 * 1024)
        except (BrokenPipeError, ConnectionResetError):
            pass  # browser seeked / switched track
        finally:
            up.close()


def open_window(url: str) -> None:
    """Prefer a chromeless app window (Chrome/Edge --app); fall back to default browser."""
    if sys.platform == "darwin":
        for app in ("Google Chrome", "Microsoft Edge", "Brave Browser"):
            if os.path.isdir(f"/Applications/{app}.app"):
                subprocess.Popen(["open", "-na", app, "--args", f"--app={url}",
                                  "--window-size=1320,860"])
                return
    webbrowser.open(url)


def main():
    for stream in (sys.stdout, sys.stderr):  # Windows consoles/pipes default to a legacy code page
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    ap = argparse.ArgumentParser(description="Karaoke 2mix Player")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-open", action="store_true")
    ap.add_argument("--no-collect", action="store_true", help="skip auto collect on startup")
    ap.add_argument("--exit-with-parent", action="store_true", help="quit when the launching app exits")
    a = ap.parse_args()
    if a.exit_with_parent:
        import threading
        # The launching app keeps our stdin open; EOF means it is gone (works on Windows too,
        # where orphaned processes are not re-parented).
        def watch():
            try:
                while sys.stdin.buffer.read(1024):
                    pass
            except Exception:
                pass
            os._exit(0)
        threading.Thread(target=watch, daemon=True).start()
    db.conn()
    fame.ensure_schema()
    db.queue_reset_stale()  # nothing is playing right after start
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)  # --port 0 picks a free port
    url = f"http://localhost:{srv.server_port}/"  # not 127.0.0.1: niconico embeds refuse bare IPs
    print(f"READY {url}", flush=True)  # the macOS wrapper app waits for this line
    print(f"♪ Karaoke 2mix Player  {url}\n  DB: {db.DB_PATH}", flush=True)
    if not a.no_collect:
        COLLECTOR.start()  # gather what's new since last launch, in the background
    if not a.no_open:
        open_window(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
