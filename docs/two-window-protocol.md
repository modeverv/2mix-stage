# デンモク＋歌う画面 — window protocol

> **Superseded (transport):** the BroadcastChannel messaging described below was replaced by the server hub in
> [mobile-remote.md](mobile-remote.md) (`POST /api/remote/cmd`, `POST /api/remote/state`, SSE `/api/remote/events`),
> so phones and tablets can be デンモク too. The window layout, the queue API, the message shapes (`cmd`, `state`,
> `queue-changed`) and the player rules below still apply. Clients no longer send `queue-changed`: the server pushes it
> after every `POST /api/queue…`.

2MIX STAGE can run as one 3-pane window (通常モード) or as two windows:

- **歌う画面 (sing window)** — `/?mode=sing`. The player (static/app.js) in a video + lyrics only layout.
  It is the only window that plays audio.
- **デンモク (remote / reservation window)** — `/denmoku.html`. Search, reserve songs, reorder the
  reservation list, and remote-control the player. It never plays audio.

The 3-pane window and the sing window are the same page (index.html + app.js). Sing mode is a
layout class on `<body class="sing">`; it can also be toggled inside the 3-pane window (歌うモード).

Both windows talk through the server hub (see mobile-remote.md). *Before that* they used
**BroadcastChannel("2mix-stage")**, which only worked inside one browser.
The reservation list lives on the **server** (SQLite) so it survives reloads.

## Server: reservation queue (app.py + db.py)

Table `reservations(rid INTEGER PRIMARY KEY AUTOINCREMENT, track_id TEXT, pos REAL, added_at TEXT,
status TEXT DEFAULT 'queued')` — status `queued` | `playing` | `done`.

A queue item in JSON is `{"rid": 12, "track": <same object as one row of GET /api/tracks>}`.

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/api/queue` | — | `{"items": [item…] (queued, in order), "now": item \| null}` |
| POST | `/api/queue` | `{"track_id": "...", "top": false}` | `top: true` = 割り込み (insert first). Returns the queue (same shape as GET) |
| POST | `/api/queue/<rid>/remove` | — | queue |
| POST | `/api/queue/<rid>/move` | `{"to": index}` | queue (index within queued items) |
| POST | `/api/queue/clear` | — | queue (removes queued items only) |
| POST | `/api/queue/next` | — | marks current `playing` → `done`, first `queued` → `playing`; returns queue (`now` = new item or null) |
| POST | `/api/queue/stop` | — | marks current `playing` → `done` (track finished with nothing queued, or stopped); returns queue |

Every mutating call returns the full queue. On startup the server marks a stale `playing` row `done`.

## Messages (formerly BroadcastChannel("2mix-stage"); now carried by the hub)

All messages are plain objects with a `type`.

From anyone who changed the queue (after the POST returned):
- `{type: "queue-changed"}` — everyone re-fetches `GET /api/queue`.

デンモク → player:
- `{type: "cmd", cmd: "toggle"}` play/pause
- `{type: "cmd", cmd: "skip"}` 演奏中止 — stop this song and start the next reservation (if any)
- `{type: "cmd", cmd: "restart"}` 最初から
- `{type: "cmd", cmd: "seek", value: seconds}`
- `{type: "cmd", cmd: "key", value: semitones}` (absolute, −12…+12)
- `{type: "cmd", cmd: "vol", value: 0..1}`
- `{type: "cmd", cmd: "lyrics-offset", value: deltaSeconds}` (same meaning as the [ / ] keys)
- `{type: "cmd", cmd: "play-now", track_id}` — play this track immediately (does not touch the queue)
- `{type: "hello"}` — ask the player for a state message now

player → everyone (on every change, and ~every 1 s while playing):
- `{type: "state", cur: track|null, rid: number|null, playing: bool, pos: sec, dur: sec, key: semis,
   vol: 0..1, line: "current lyric line" | "", mode: "sing" | "normal"}`

## Player rules (app.js)

- When a reservation exists, it wins: when a song ends (or on `skip` / N key), the player calls
  `POST /api/queue/next`; if `now` is non-null it plays that track, otherwise it falls back to the
  old list queue in normal mode, or shows the idle screen in sing mode (calling `/api/queue/stop`).
- When idle (nothing playing) and a `queue-changed` arrives with queued items, the player starts the
  first one automatically (via `/api/queue/next`).
- The 3-pane list gets a 「予約」 action per row (and a `Q` key) that POSTs `/api/queue`.

## Electron (macos/electron/main.js)

- Menu 表示 › 「カラオケモード（デンモク＋歌う画面）」 ⌘K: the main window loads `/?mode=sing` and a
  second window opens `/denmoku.html`. 「通常モード」 ⌘⇧K closes デンモク and returns the main window to `/`.
- The chosen mode and both window bounds are remembered in `~/.karaoke2mix/window.json`.
- `window.open` / `target=_blank` to a localhost URL of the app opens an app window (デンモク),
  anything else still goes to the default browser.
