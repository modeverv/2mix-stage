#!/usr/bin/env python3
"""Karaoke 2mix Player — local server + web GUI.

    python3 app.py            # starts server, auto-collects, opens the GUI
    python3 app.py --no-open  # don't open a browser window
    python3 app.py --no-collect
"""
from __future__ import annotations

import argparse
import hmac
import ipaddress
import json
import os
import queue
import re
import secrets
import select
import shutil
import socket
import subprocess
import sys
import threading
import time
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
        ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
        ".json": "application/json; charset=utf-8"}


def _app_version() -> str:
    try:
        with open(os.path.join(HERE, "macos", "electron", "package.json"), encoding="utf-8") as f:
            return json.load(f).get("version") or "1.2.0"
    except Exception:
        return "1.2.0"


APP_NAME = "2MIX STAGE"
APP_VERSION = _app_version()


# =================================================================== remote hub
# Phones / tablets / the デンモク window talk to the player through this server (docs/mobile-remote.md).
# Every open SSE stream (/api/remote/events) is one subscriber with its own queue; the handler thread
# drains it. ThreadingHTTPServer gives each stream its own (daemon) thread.

class Sub:
    __slots__ = ("role", "lan", "q", "dead")

    def __init__(self, role: str, lan: bool):
        self.role, self.lan, self.dead = role, lan, False
        self.q: queue.Queue = queue.Queue(maxsize=256)


class Hub:
    def __init__(self):
        self.lock = threading.Lock()
        self.subs: list[Sub] = []
        self.state: dict | None = None
        self.state_at = 0.0

    def subscribe(self, role: str, lan: bool) -> Sub:
        s = Sub(role, lan)
        with self.lock:
            self.subs.append(s)
        return s

    def unsubscribe(self, s: Sub) -> None:
        with self.lock:
            if s not in self.subs:
                return
            self.subs.remove(s)
            last_player = s.role == "player" and not any(x.role == "player" for x in self.subs)
        if last_player:
            self.publish({"type": "player-gone"}, roles=("remote",))

    def count(self, role: str) -> int:
        with self.lock:
            return sum(1 for x in self.subs if x.role == role)

    def publish(self, msg: dict, roles=("player", "remote")) -> int:
        with self.lock:
            targets = [s for s in self.subs if s.role in roles]
        for s in targets:
            try:
                s.q.put_nowait(msg)
            except queue.Full:  # a stalled client: drop it, its handler thread ends on the sentinel
                s.dead = True
        return len(targets)

    def kick_lan(self) -> None:
        """Close every stream that came in through the LAN listener (listener off / new token)."""
        with self.lock:
            targets = [s for s in self.subs if s.lan]
        for s in targets:
            s.dead = True
            try:
                s.q.put_nowait(None)
            except queue.Full:
                pass

    def set_state(self, st: dict) -> None:
        st = {**st, "type": "state"}
        with self.lock:
            self.state, self.state_at = st, time.time()
        self.publish(st, roles=("remote",))

    def get_state(self) -> dict:
        with self.lock:
            if self.state is None:
                return {"type": "state", "cur": None, "playing": False, "age": None}
            return {**self.state, "age": round(time.time() - self.state_at, 2)}


HUB = Hub()
REMOTE_CMDS = {"toggle", "skip", "restart", "seek", "key", "vol", "lyrics-offset", "play-now", "hello"}
DEFAULT_REMOTE_PORT = 8766


def _ip_rank(ip: str, default: str | None) -> tuple:
    a = ipaddress.ip_address(ip)
    private = a.is_private and not a.is_link_local
    # home LAN ranges first (192.168 > 10 > 172.16/12), the default-route address first within its class
    order = 0 if ip.startswith("192.168.") else 1 if ip.startswith("10.") else 2 if private else 3
    if a.is_link_local:
        order = 4
    return (order, ip != default, ip)


def lan_ips() -> list[str]:
    """Non-loopback IPv4 addresses of this machine, best (home Wi-Fi / default route) first."""
    found: list[str] = []
    default = None
    try:  # the interface the default route uses (no packet is sent for a UDP connect)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))
            default = s.getsockname()[0]
            found.append(default)
    except OSError:
        pass
    for host in {socket.gethostname(), socket.gethostname().split(".")[0] + ".local"}:
        try:
            for info in socket.getaddrinfo(host, None, socket.AF_INET, socket.SOCK_STREAM):
                found.append(info[4][0])
        except OSError:
            pass
    ips = []
    for ip in found:
        try:
            a = ipaddress.ip_address(ip)
        except ValueError:
            continue
        if a.is_loopback or a.is_unspecified or a.is_multicast or ip in ips:
            continue
        ips.append(ip)
    if any(not ipaddress.ip_address(i).is_link_local for i in ips):
        ips = [i for i in ips if not ipaddress.ip_address(i).is_link_local]
    return sorted(ips, key=lambda i: _ip_rank(i, default))


class Remote:
    """LAN listener for phones / tablets (meta remote_enabled / remote_port / remote_token)."""

    def __init__(self):
        self.lock = threading.RLock()
        self.srv: ThreadingHTTPServer | None = None
        self.thread: threading.Thread | None = None
        self.error: str | None = None
        self._token: str | None = None

    # settings live in the meta table so they survive restarts
    @property
    def token(self) -> str:
        with self.lock:
            if self._token is None:
                t = db.meta_get("remote_token")
                if not t:
                    t = secrets.token_urlsafe(18)[:24]
                    db.meta_set("remote_token", t)
                self._token = t
            return self._token

    def regenerate(self) -> None:
        with self.lock:
            self._token = secrets.token_urlsafe(18)[:24]
            db.meta_set("remote_token", self._token)
        HUB.kick_lan()  # phones with the old code must re-scan

    @property
    def port(self) -> int:
        try:
            return int(db.meta_get("remote_port") or DEFAULT_REMOTE_PORT)
        except ValueError:
            return DEFAULT_REMOTE_PORT

    @property
    def enabled(self) -> bool:
        return db.meta_get("remote_enabled") == "1"

    @property
    def require_code(self) -> bool:
        """Off by default: on a home Wi-Fi the plain URL is enough. On for shared networks (cafe, hotel)."""
        return db.meta_get("remote_require_code") == "1"

    def check(self, given: str | None) -> bool:
        return bool(given) and hmac.compare_digest(given.encode(), self.token.encode())

    def start(self) -> None:
        with self.lock:
            if self.srv:
                return
            self.token  # make sure one exists
            port = self.port
            try:
                srv = ThreadingHTTPServer(("0.0.0.0", port), LanHandler)
            except OSError as e:
                self.error = (f"ポート {port} は使用中です" if getattr(e, "errno", None) in (48, 98, 10048)
                              else f"LAN 接続を開始できませんでした: {e}")
                print(f"  remote: {self.error}", file=sys.stderr, flush=True)
                return
            srv.daemon_threads = True
            self.srv, self.error = srv, None
            self.thread = threading.Thread(target=srv.serve_forever, name="lan-listener", daemon=True)
            self.thread.start()
            print(f"  remote: LAN listener on :{port}", file=sys.stderr, flush=True)

    def stop(self) -> None:
        with self.lock:
            srv, self.srv, self.thread = self.srv, None, None
        if srv:
            srv.shutdown()
            srv.server_close()
        HUB.kick_lan()

    def apply(self, b: dict) -> None:
        with self.lock:
            restart = False
            if "port" in b:
                try:
                    port = int(b["port"])
                except (TypeError, ValueError):
                    port = 0
                if not 1024 <= port <= 65535:
                    self.error = "ポート番号は 1024〜65535 で指定してください"
                    return
                if port != self.port:
                    db.meta_set("remote_port", str(port))
                    restart = True
            if b.get("regenerate"):
                self.regenerate()
            if "require_code" in b:
                on = bool(b["require_code"])
                if on != self.require_code:
                    db.meta_set("remote_require_code", "1" if on else "0")
                    if on:
                        HUB.kick_lan()  # phones without the code must scan the QR code
            if "enabled" in b:
                db.meta_set("remote_enabled", "1" if b["enabled"] else "0")
            if not self.enabled:
                self.stop()
                self.error = None
            else:
                if restart:
                    self.stop()
                self.start()

    def info(self) -> dict:
        with self.lock:
            on = self.enabled
            port = self.srv.server_port if self.srv else self.port
            tok, req = self.token, self.require_code
            q = f"?k={tok}" if req else ""
            urls = [f"http://{ip}:{port}/denmoku.html{q}" for ip in lan_ips()] if self.srv else []
            return {"enabled": on, "running": bool(self.srv), "port": port, "token": tok, "require_code": req,
                    "urls": urls, "error": self.error}


REMOTE = Remote()


# LAN listener allow-list (docs/mobile-remote.md §1) — everything else is 404 there
LAN_STATIC = {"/denmoku.html", "/denmoku.js", "/denmoku.css", "/icon.svg", "/manifest.webmanifest", "/sw.js"}
LAN_GET_API = {"/api/tracks", "/api/stats", "/api/queue", "/api/remote/state", "/api/remote/events", "/api/remote/ping"}
LAN_ICON_RE = re.compile(r"^/icons/[A-Za-z0-9][A-Za-z0-9._-]*$")
UNPAIRED_HTML = """<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>2MIX STAGE デンモク</title></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0a12;
color:#ece9f7;font:16px/1.7 -apple-system,'Hiragino Sans',sans-serif;text-align:center;padding:24px;box-sizing:border-box">
<div><div style="font-size:48px">📱</div><p><b>デスクトップの 2MIX STAGE に表示された QR コードを読み取ってください</b></p>
<p style="color:#8e88a8;font-size:13px">2MIX STAGE のメニュー 表示 › スマホ・タブレットでデンモク… で表示できます。<br>
コードを作り直した場合は、もう一度読み取ってください。</p></div></body></html>""".encode()


def _lan_host_ok(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        pass
    me = socket.gethostname().lower()
    return host in ("localhost", me, me.split(".")[0], me.split(".")[0] + ".local") or host.endswith(".local")


def _lan_allowed(method: str, p: str) -> bool:
    if method == "GET":
        return p == "/" or p in LAN_STATIC or p in LAN_GET_API or bool(LAN_ICON_RE.match(p))
    return p in ("/api/remote/cmd", "/api/queue") or p.startswith("/api/queue/")


class Handler(BaseHTTPRequestHandler):
    server_version = "Karaoke2mix/1.0"
    lan = False  # LanHandler: phones / tablets on the home network

    # -------------------------------------------------------- LAN gate
    def _lan_gate(self, method: str) -> bool:
        """Token + allow-list for the LAN listener. Returns True when the request was answered here."""
        u = urllib.parse.urlparse(self.path)
        p = u.path
        pairs = urllib.parse.parse_qsl(u.query, keep_blank_values=True)
        k = next((v for n, v in pairs if n == "k"), None)
        cookie = None
        for part in (self.headers.get("Cookie") or "").split(";"):
            n, _, v = part.strip().partition("=")
            if n == "k2token":
                cookie = v
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        if not _lan_host_ok(host):
            # DNS rebinding guard: only IP addresses and this computer's own names
            self._json({"error": "bad host"}, 403)
            return True
        origin = self.headers.get("Origin")
        if method != "GET" and origin and urllib.parse.urlparse(origin).netloc.lower() != (self.headers.get("Host") or "").lower():
            # another web page posting to the デンモク (CSRF)
            self._json({"error": "bad origin"}, 403)
            return True
        if not REMOTE.require_code:
            self._lan_cookie = False
            if not _lan_allowed(method, p):
                self._json({"error": "not found"}, 404)
                return True
            if p == "/":
                self.send_response(302)
                self.send_header("Location", "/denmoku.html")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return True
            return False
        self._lan_cookie = bool(k and REMOTE.check(k) and not REMOTE.check(cookie))
        if method == "GET" and p in ("/", "/denmoku.html") and not REMOTE.check(k) and REMOTE.check(cookie):
            # keep the code in the address bar: "ホーム画面に追加" saves this URL, and a home-screen app
            # may not share the browser's cookies (iOS)
            rest = [(n, v) for n, v in pairs if n != "k"] + [("k", REMOTE.token)]
            self.send_response(302)
            self.send_header("Location", "/denmoku.html?" + urllib.parse.urlencode(rest))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return True
        if not (REMOTE.check(k) or REMOTE.check(self.headers.get("X-K2-Token")) or REMOTE.check(cookie)):
            self.send_response(401)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(UNPAIRED_HTML)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(UNPAIRED_HTML)
            return True
        if not _lan_allowed(method, p):
            self._json({"error": "not found"}, 404)
            return True
        if p == "/":
            self.send_response(302)
            self._cookie_header()
            self.send_header("Location", "/denmoku.html?" + urllib.parse.urlencode([("k", REMOTE.token)]))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return True
        return False

    def _cookie_header(self):
        """LAN: remember a valid ?k= in a cookie (for fetch / EventSource calls without the code)."""
        if self.lan and getattr(self, "_lan_cookie", False):
            self.send_header("Set-Cookie", f"k2token={REMOTE.token}; HttpOnly; SameSite=Lax; Max-Age=31536000; Path=/")

    def _local_only(self) -> bool:
        """Pairing / player-only routes: local listener, Host must be localhost (no DNS rebinding)."""
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        return not self.lan and host in ("localhost", "127.0.0.1")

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
        if self.lan and self._lan_gate("GET"):
            return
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
        if p.startswith("/api/remote/"):
            return self._remote_get(p[len("/api/remote/"):], qs)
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
        if self.lan and self._lan_gate("POST"):
            return
        p = urllib.parse.urlparse(self.path).path
        if p.startswith("/api/remote/"):
            return self._remote_post(p[len("/api/remote/"):])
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
        res = None
        try:
            if len(parts) == 3:
                tid = str(b.get("track_id") or "")
                if not tid:
                    return self._json({"error": "track_id required"}, 400)
                res = db.queue_add(tid, bool(b.get("top")))
            elif len(parts) == 4 and parts[3] in ("clear", "next", "stop"):
                res = {"clear": db.queue_clear, "next": db.queue_next, "stop": db.queue_stop}[parts[3]]()
            elif len(parts) == 5 and parts[3].isdigit() and parts[4] in ("remove", "move"):
                rid = int(parts[3])
                if parts[4] == "remove":
                    res = db.queue_remove(rid)
                else:
                    try:
                        to = int(b.get("to"))
                    except (TypeError, ValueError):
                        return self._json({"error": "to (index) required"}, 400)
                    res = db.queue_move(rid, to)
        except KeyError as e:
            return self._json({"error": f"not in queue / unknown track: {e.args[0]}"}, 404)
        if res is None:
            return self._json({"error": "not found"}, 404)
        self._json(res)
        # everyone re-fetches; src lets the client that made the change skip its own echo
        HUB.publish({"type": "queue-changed", "src": self._client()})

    # ------------------------------------------------- remote hub routes
    def _client(self) -> str:
        return (self.headers.get("X-K2-Client") or "")[:64]

    def _remote_get(self, what: str, qs: dict):
        if what == "state":
            return self._json(HUB.get_state())
        if what == "events":
            return self._events(qs.get("role", "remote"))
        if what == "ping":
            return self._json({"ok": True, "name": APP_NAME, "version": APP_VERSION})
        if what == "info" and self._local_only():
            return self._json(REMOTE.info())
        return self._json({"error": "not found"}, 404)

    def _remote_post(self, what: str):
        try:
            b = self._body()
        except ValueError:
            return self._json({"error": "bad json"}, 400)
        if not isinstance(b, dict):
            return self._json({"error": "bad json"}, 400)
        if what == "cmd":
            name = str(b.get("cmd") or b.get("type") or "")
            if name not in REMOTE_CMDS:
                return self._json({"error": f"unknown cmd: {name}"}, 400)
            msg = {"type": "cmd", "cmd": name}
            if "value" in b:
                msg["value"] = b["value"]
            if b.get("track_id"):
                msg["track_id"] = str(b["track_id"])
            n = HUB.publish(msg, roles=("player",))
            return self._json({"ok": True, "players": n})
        if what == "state" and self._local_only():
            HUB.set_state(b)
            return self._json({"ok": True, "remotes": HUB.count("remote")})
        if what == "settings" and self._local_only():
            # JSON only: a cross-site form/no-cors POST can't send this content type without a preflight
            if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                return self._json({"error": "application/json required"}, 415)
            REMOTE.apply(b)
            return self._json(REMOTE.info())
        return self._json({"error": "not found"}, 404)

    def _peer_closed(self) -> bool:
        try:
            r, _, _ = select.select([self.connection], [], [], 0)
            return bool(r) and not self.connection.recv(1, socket.MSG_PEEK)
        except (OSError, ValueError):
            return True

    def _events(self, role: str):
        """Server-sent events: one thread per open stream (docs/mobile-remote.md §3)."""
        role = "player" if role == "player" and not self.lan else "remote"
        sub = HUB.subscribe(role, self.lan)
        self.close_connection = True
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            self.wfile.write(b"retry: 2000\n\n")
            if role == "remote":
                st = HUB.get_state()
                if st.get("age") is not None:
                    self.wfile.write(b"data: " + json.dumps(st, ensure_ascii=False).encode() + b"\n\n")
            self.wfile.flush()
            last = time.monotonic()
            while not sub.dead:
                try:
                    msg = sub.q.get(timeout=1)
                except queue.Empty:
                    if self._peer_closed():  # notice a closed page within ~1 s (→ player-gone)
                        break
                    if time.monotonic() - last >= 15:
                        self.wfile.write(b": ping\n\n")
                        self.wfile.flush()
                        last = time.monotonic()
                    continue
                if msg is None:
                    break
                self.wfile.write(b"data: " + json.dumps(msg, ensure_ascii=False).encode() + b"\n\n")
                self.wfile.flush()
                last = time.monotonic()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass  # client went away
        finally:
            HUB.unsubscribe(sub)

    def _static(self, path: str):
        if path in ("", "/"):
            path = "/index.html"
        full = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not full.startswith(STATIC) or not os.path.isfile(full):
            return self._json({"error": "not found"}, 404)
        with open(full, "rb") as f:
            data = f.read()
        if self.lan and path == "/manifest.webmanifest":
            # a home-screen app may get its own cookie jar (iOS): start it with the pairing code
            m = json.loads(data)
            m["start_url"] = f"/denmoku.html?k={REMOTE.token}" if REMOTE.require_code else "/denmoku.html"
            data = json.dumps(m, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(full)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self._cookie_header()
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


class LanHandler(Handler):
    lan = True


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
    srv.daemon_threads = True  # open SSE streams never block exit
    if REMOTE.enabled:
        REMOTE.start()  # phones / tablets (docs/mobile-remote.md)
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
    finally:
        REMOTE.stop()


if __name__ == "__main__":
    main()
