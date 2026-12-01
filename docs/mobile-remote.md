# スマホ・タブレットのデンモク — protocol

Phones and tablets (iPhone, iPad, Android) act as デンモク for the desktop app over the home LAN.
The desktop app (Python server) is the hub; the player (歌う画面 / 3-pane window) and every デンモク
talk to it over HTTP. This replaces BroadcastChannel, which only worked inside one browser.

```
 phone / tablet  ──HTTP + SSE──▶  desktop server (LAN listener :8766, token)  ◀──HTTP + SSE──  player window (localhost)
 desktop デンモク window ─────────▶ (localhost listener, no token) ─────────────┘
```

## 1. Listeners

- **Local listener** (as today): `127.0.0.1:<random>` served as `http://localhost:PORT/`. Full API, no token.
- **LAN listener** (new): `0.0.0.0:<lan_port>` (default **8766**, stored in meta `remote_port`), started only while
  meta `remote_enabled = 1`. Toggling it on/off starts/stops this listener without restarting the app.
  - **Pairing code is optional** (meta `remote_require_code`, default off): on a home Wi-Fi
    `http://<ip>:<port>/denmoku.html` is enough. Always on, code or not: the Host header must be an IP address,
    this computer's name or `*.local` (else 403, DNS rebinding guard); a non-GET with an `Origin` that differs
    from Host gets 403 (CSRF guard); the allow-list below still applies.
  - When `remote_require_code = 1`, every request must carry the pairing token (meta `remote_token`, 24 random URL-safe chars, created on first enable):
    `?k=TOKEN` query, `X-K2-Token` header, or the `k2token` cookie. A valid `?k=` sets the cookie
    (`HttpOnly; SameSite=Lax; Max-Age=31536000; Path=/`) so fetch / EventSource calls work without the code.
  - The デンモク page URL **keeps** `?k=`: `GET /` and a cookie-only `GET /denmoku.html` redirect (302) to
    `/denmoku.html?k=TOKEN`. 「ホーム画面に追加」 saves the current URL, and on iOS a home-screen app has its own
    cookie jar, so the icon must carry the code. The LAN `manifest.webmanifest` also gets `start_url` with the code.
  - Without a valid token: `401` with a small Japanese HTML page 「デスクトップの 2MIX STAGE に表示された QR コードを読み取ってください」.
  - Allow-list only (everything else → 404):
    `GET /` (→ 302 `/denmoku.html`), `/denmoku.html`, `/denmoku.js`, `/denmoku.css`, `/icon.svg`, `/manifest.webmanifest`,
    `/sw.js`, `/icons/*`, `GET /api/tracks`, `GET /api/stats`, `GET /api/queue`, `POST /api/queue…` (all queue routes),
    `GET /api/remote/state`, `GET /api/remote/events`, `POST /api/remote/cmd`, `GET /api/remote/ping`.
  - Thumbnails are external URLs (niconico/piapro CDNs) — fine to load directly from the phone.

## 2. Pairing / settings (local listener only)

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/api/remote/info` | — | `{"enabled": bool, "port": 8766, "token": "...", "urls": ["http://192.168.1.23:8766/denmoku.html?k=TOKEN", ...], "error": null}` (one URL per non-loopback IPv4; best one first) |
| POST | `/api/remote/settings` | `{"enabled": true}` / `{"require_code": true}` / `{"regenerate": true}` / `{"port": 8766}` | same as info. `regenerate` makes a new token (old phones must re-scan) |

`error` is set (e.g. 「ポート 8766 は使用中です」) if the LAN listener could not start.

**QR code content = the first URL** (`http://<ip>:<port>/denmoku.html`, plus `?k=<token>` when the code is required). The mobile app shell parses this too.

## 3. Hub: commands, state, events

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/api/remote/cmd` | `{"cmd": "...", "value": ..., "track_id": "..."}` | same cmds as before: `toggle`, `skip`, `restart`, `seek`, `key`, `vol`, `lyrics-offset`, `play-now`, plus `hello`. Pushed to players. Returns `{"ok": true, "players": n}` |
| POST | `/api/remote/state` | the player state object (shape below) | player only (local listener). Stored as latest and pushed to remotes |
| GET | `/api/remote/state` | — | latest state + `"age": seconds since it was posted` (null if never) |
| GET | `/api/remote/events?role=player\|remote` | — | **SSE** (`text/event-stream`). Each event: `data: <json>\n\n`. Keep-alive comment `: ping` every 15 s. On connect a remote immediately gets the latest `state` (if any) |
| GET | `/api/remote/ping` | — | `{"ok": true, "name": "2MIX STAGE", "version": "x.y.z"}` — used by the mobile shell to test an address |

Events:
- to players: `{"type":"cmd", ...}` (as posted), `{"type":"queue-changed"}`
- to remotes: `{"type":"state", ...}`, `{"type":"queue-changed"}`, `{"type":"player-gone"}` when the last player SSE disconnects

State object (unchanged from docs/two-window-protocol.md):
`{type:"state", cur: track|null, rid, playing, pos, dur, key, vol, line, mode}`.
The player posts it on every change and ~1 s while playing (throttle: at most 4/s).

**Every queue mutation on the server** (`POST /api/queue…`) pushes `queue-changed` to all SSE subscribers itself,
so clients no longer broadcast it.

The server must use ThreadingHTTPServer threads for SSE (one thread per open stream); stream writes must handle
broken pipes and remove the subscriber.

## 4. Clients

- **Player** (`static/app.js`): opens `EventSource('/api/remote/events?role=player')`, handles `cmd` / `queue-changed`
  exactly as the old BroadcastChannel handler did, and POSTs state to `/api/remote/state`. BroadcastChannel is removed.
- **デンモク** (`static/denmoku.*`): same page for the desktop window, a phone browser and the mobile app shell.
  Commands via `POST /api/remote/cmd`, state via `EventSource('/api/remote/events?role=remote')` (fallback: poll
  `GET /api/remote/state` every 2 s if EventSource errors repeatedly). Connection light: connected when a state with
  `age < 5` arrived recently; 「歌う画面が開いていません」 otherwise. Touch-first layout for phones (≥ 360 px wide) and tablets.
- **PWA**: `manifest.webmanifest` (name 「2MIX STAGE デンモク」, `start_url: /denmoku.html`, `display: standalone`, theme
  `#0b0a12`), icons 192/512 + apple-touch-icon 180 in `static/icons/`, `sw.js` (no API caching; just enables install).
  iOS Safari: 「共有 › ホーム画面に追加」 works; LAN pages are http, so no service-worker offline features are required.

## 5. Mobile app shell (`mobile/`, Capacitor) — optional, not distributed

The main path is the browser + 「ホーム画面に追加」 (§4). The native shell below is kept as an experiment;
it is not built in CI or attached to releases.

- Native wrapper for iPhone / iPad / Android whose bundled page is a **connect screen**: scan the QR code (camera)
  or type the address and code; remembers the last server; offers 「前回の 2MIX STAGE に接続」.
- After connecting it loads `http://<ip>:<port>/denmoku.html?k=<token>` in the WebView (the デンモク UI always comes
  from the desktop, so it stays in sync with the desktop version).
- iOS: `NSLocalNetworkUsageDescription`, `NSCameraUsageDescription`, ATS `NSAllowsLocalNetworking = YES`.
  Android: cleartext HTTP allowed (network security config for local addresses), CAMERA permission.
- If the desktop is unreachable: a friendly error with 「もう一度」 and 「接続先を変える」.
