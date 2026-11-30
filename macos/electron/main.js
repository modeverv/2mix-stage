// 2MIX STAGE — macOS shell (Electron / Chromium).
// Starts the bundled Python server on a free port and shows the UI in a Chromium window.
// Chromium is used (instead of WebKit) because niconico's embedded player needs third-party
// cookies and scripted autoplay, which WebKit blocks.
const { app, BrowserWindow, Menu, shell, dialog, screen, ipcMain } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

app.setName("2MIX STAGE");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

// Where the Python server lives:
//  - release builds (electron-builder): a frozen executable in resources/server (no Python needed)
//  - macos/build.sh builds: the .py sources in resources/app/server, run with the user's python3
//  - development (npx electron .): the repository root
const FROZEN_DIR = path.join(process.resourcesPath, "server");
const FROZEN_EXE = path.join(FROZEN_DIR, process.platform === "win32" ? "2mix-server.exe" : "2mix-server");
const FROZEN = app.isPackaged && fs.existsSync(FROZEN_EXE);
const SERVER_DIR = FROZEN ? FROZEN_DIR
  : app.isPackaged ? path.join(process.resourcesPath, "app", "server")
  : path.resolve(__dirname, "..", "..");
const STATE_FILE = path.join(os.homedir(), ".karaoke2mix", "window.json");

let win = null;        // main window: 3-pane player (通常モード) or 歌う画面 (カラオケモード)
let denmoku = null;    // デンモク window (カラオケモード only)
let mode = "normal";   // "normal" | "karaoke"
let server = null;
let serverURL = null;
let output = "";

function startServer() {
  const args = ["--port", "0", "--no-open", "--exit-with-parent"];
  let cmd, argv;
  if (FROZEN) { cmd = FROZEN_EXE; argv = args; }
  else if (process.platform === "win32") { cmd = "python"; argv = ["-u", "app.py", ...args]; }
  else {
    // login shell so Homebrew / mise / pyenv python3 on the user's PATH is found
    cmd = process.platform === "darwin" ? "/bin/zsh" : (process.env.SHELL || "/bin/sh");
    argv = ["-lc", `exec python3 -u app.py ${args.join(" ")}`];
  }
  // stdin stays open as a lifeline: the server exits when it closes (i.e. when this app goes away)
  server = spawn(cmd, argv, { cwd: SERVER_DIR, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const onData = (buf) => {
    output = (output + buf.toString()).slice(-20000);
    const m = !serverURL && output.match(/READY (http:\/\/\S+)/);
    if (m) {
      serverURL = m[1];  // ends with "/"
      win.loadURL(mainURL());
      if (mode === "karaoke") openDenmoku();
    }
  };
  server.stdout.on("data", onData);
  server.stderr.on("data", onData);
  server.on("exit", (code) => {
    if (!serverURL) {
      dialog.showErrorBox("2MIX STAGE を起動できませんでした",
        `サーバーが起動できませんでした (exit ${code})\n${output.slice(-800)}` +
          (FROZEN ? "" : "\n\npython3 (3.9 以上) がインストールされているか確認してください。"));
      app.quit();
    }
  });
}

// ~/.karaoke2mix/window.json = {mode, main: bounds, denmoku: bounds}
// (older versions stored just the main window bounds {x, y, width, height})
const saved = { mode: "normal", main: null, denmoku: null };

function onScreen(b) {
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
  });
  return visible ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if ("width" in s && !("main" in s)) saved.main = s;  // old format
    else Object.assign(saved, { mode: s.mode, main: s.main || null, denmoku: s.denmoku || null });
  } catch {}
  mode = saved.mode === "karaoke" ? "karaoke" : "normal";
}

function saveState() {
  if (win && !win.isDestroyed()) saved.main = win.getBounds();
  if (denmoku && !denmoku.isDestroyed()) saved.denmoku = denmoku.getBounds();
  saved.mode = mode;
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(saved));
  } catch {}
}

const mainURL = () => (mode === "karaoke" ? `${serverURL}?mode=sing` : serverURL);

function isAppURL(url) {
  try {
    const u = new URL(url), s = new URL(serverURL);
    return ["localhost", "127.0.0.1"].includes(u.hostname) && u.port === s.port;
  } catch { return false; }
}

// window.open / target=_blank: the app's own デンモク page → app window, anything else → default browser
// will-navigate: the main frame stays on the local server; anything else opens in the browser
function guardNavigation(w) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (serverURL && isAppURL(url)) {
      const p = new URL(url).pathname;
      if (p === "/denmoku.html") openDenmoku();
      else if (win) win.show();
    } else {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    const u = new URL(url);
    if (!["localhost", "127.0.0.1"].includes(u.hostname) && !url.startsWith("data:")) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
  // keep the app's own page title out of the window title bar
  w.on("page-title-updated", (e) => { e.preventDefault(); });
}

const WEB_PREFS = {
  contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  preload: path.join(__dirname, "preload.js"),
};

function openDenmoku() {
  if (!serverURL) return;
  if (denmoku && !denmoku.isDestroyed()) {
    if (denmoku.isMinimized()) denmoku.restore();
    denmoku.show(); denmoku.focus();
    return;
  }
  let b = onScreen(saved.denmoku);
  if (!b) {  // first time: next to the left edge of the main window's display
    const a = screen.getDisplayMatching(win ? win.getBounds() : screen.getPrimaryDisplay().bounds).workArea;
    const height = Math.min(900, a.height - 40);
    b = { x: a.x + 20, y: a.y + Math.round((a.height - height) / 2), width: 540, height };
  }
  const w = denmoku = new BrowserWindow({
    ...b,
    minWidth: 420,
    minHeight: 560,
    title: "デンモク — 2MIX STAGE",
    backgroundColor: "#0b0a12",
    show: false,
    webPreferences: { ...WEB_PREFS },
  });
  guardNavigation(w);
  w.once("ready-to-show", () => w.show());
  // closing デンモク alone just closes it; the mode stays (表示 › デンモクを開く reopens it)
  w.on("close", saveState);
  w.on("closed", () => { if (denmoku === w) denmoku = null; });
  w.loadURL(`${serverURL}denmoku.html`);
}

function setMode(m) {
  if (m !== "karaoke") m = "normal";
  const changed = m !== mode;
  mode = m;
  if (serverURL && changed && win) win.loadURL(mainURL());
  if (mode === "karaoke") openDenmoku();
  else if (denmoku && !denmoku.isDestroyed()) denmoku.close();
  saveState();
  buildMenu();
}

function createWindow() {
  const b = onScreen(saved.main) || { width: 1320, height: 860 };
  win = new BrowserWindow({
    ...b,
    minWidth: 1000,
    minHeight: 640,
    title: "2MIX STAGE",
    backgroundColor: "#0b0a12",
    show: false,
    webPreferences: { ...WEB_PREFS },
  });
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(
    '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0a12;color:#8e88a8;font:15px -apple-system">♪ 2MIX STAGE を起動中…</body>')}`);
  win.once("ready-to-show", () => win.show());
  win.on("close", saveState);  // also records デンモク's bounds while it is still open
  // closing the main (player / 歌う画面) window quits the app, even if デンモク is open
  win.on("closed", () => { win = null; app.quit(); });
  guardNavigation(win);
}

// ---- key change inside the niconico embed (cross-origin frame: only the main process can reach it)
// The player's <video> is routed  video → [shifter] → speakers  inside its own frame.
// engine "hq" = Signalsmith Stretch (WASM), "lite" = built-in phase vocoder worklet.
// ±0 bypasses the shifter. Returns {latency} so the page can keep lyrics in sync with what is heard.
const NICO_PITCH = (semis, engine) => `(async (semis, engine) => {
  const v = document.querySelector("video");
  if (!v) return { error: "no-video" };
  let k = window.__k2stage;
  if (!k && !semis) return { latency: 0 };
  if (!k || k.v !== v) {
    const ctx = (k && k.ctx) || new AudioContext();
    k = window.__k2stage = { ctx, v, src: ctx.createMediaElementSource(v), nodes: {}, lat: {} };
    k.src.connect(ctx.destination);
  }
  const ctx = k.ctx;
  if (semis && !k.nodes[engine]) {
    if (engine === "hq") {
      const n = await SignalsmithStretch(ctx); n.start();
      k.nodes.hq = n; k.lat.hq = await n.latency();
    } else {
      const url = URL.createObjectURL(new Blob([window.__k2liteSrc], { type: "application/javascript" }));
      await ctx.audioWorklet.addModule(url);
      k.nodes.lite = new AudioWorkletNode(ctx, "pitch-shifter", { outputChannelCount: [2] });
      k.lat.lite = 1536 / ctx.sampleRate;
    }
  }
  k.src.disconnect();
  for (const n of Object.values(k.nodes)) { try { n.disconnect(); } catch (e) {} }
  let latency = 0;
  if (semis) {
    const n = k.nodes[engine];
    if (n.schedule) n.schedule({ semitones: semis }); else n.parameters.get("semitones").value = semis;
    k.src.connect(n); n.connect(ctx.destination); latency = k.lat[engine];
  } else {
    k.src.connect(ctx.destination);
  }
  await ctx.resume();
  return { latency };
})(${JSON.stringify(semis)}, ${JSON.stringify(engine)})`;

const libCache = {};
function staticText(rel) {
  if (!(rel in libCache)) libCache[rel] = fs.readFileSync(path.join(SERVER_DIR, "static", rel), "utf8");
  return libCache[rel];
}
ipcMain.handle("nico-pitch", async (_e, semis, engine) => {
  if (!win) return { error: "no-window" };
  const frame = win.webContents.mainFrame.framesInSubtree.find((f) => f.url.startsWith("https://embed.nicovideo.jp/"));
  if (!frame) return { error: "no-frame" };
  try {
    if (semis) {
      // load the engine's code into the player frame once
      const has = await frame.executeJavaScript(engine === "hq" ? "typeof SignalsmithStretch === 'function'" : "!!window.__k2liteSrc");
      if (!has) {
        if (engine === "hq") await frame.executeJavaScript(staticText("vendor/SignalsmithStretch.js") + "\n;0");
        else await frame.executeJavaScript(`window.__k2liteSrc = ${JSON.stringify(staticText("pitch-worklet.js"))}; 0`);
      }
    }
    return await frame.executeJavaScript(NICO_PITCH(semis, engine), true);
  } catch (e) { return { error: e.message }; }
});

ipcMain.on("open-denmoku", () => openDenmoku());

// page functions always run in the main (player / 歌う画面) window
function js(code) { if (win) win.webContents.executeJavaScript(code).catch(() => {}); }
// QR code + LAN switch for phones / tablets (docs/mobile-remote.md) — a dialog in the main window
function openRemotePairing() {
  if (!win || !serverURL) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  js("typeof openRemotePairing === 'function' && openRemotePairing()");
}
const denmokuFocused = () => denmoku && !denmoku.isDestroyed() && BrowserWindow.getFocusedWindow() === denmoku;

function buildMenu() {
  const t = [
    {
      label: app.name,
      submenu: [
        { role: "about", label: "2MIX STAGE について" },
        { type: "separator" },
        { role: "hide", label: "2MIX STAGE を隠す" },
        { role: "hideOthers", label: "ほかを隠す" },
        { type: "separator" },
        { role: "quit", label: "2MIX STAGE を終了" },
      ],
    },
    {
      label: "編集",
      submenu: [
        { role: "undo", label: "取り消す" }, { role: "redo", label: "やり直す" }, { type: "separator" },
        { role: "cut", label: "カット" }, { role: "copy", label: "コピー" }, { role: "paste", label: "ペースト" },
        { role: "selectAll", label: "すべてを選択" },
      ],
    },
    {
      label: "コントロール",
      submenu: [
        { label: "再生 / 一時停止", accelerator: "CmdOrCtrl+P", click: () => js("togglePlay()") },
        { label: "次の曲", accelerator: "CmdOrCtrl+Right", click: () => js("next(false)") },
        { label: "前の曲", accelerator: "CmdOrCtrl+Left", click: () => js("prev()") },
        { type: "separator" },
        { label: "歌詞を表示", accelerator: "CmdOrCtrl+L", click: () => js("toggleKaraoke()") },
        { label: "原曲を聴く", accelerator: "CmdOrCtrl+O", click: () => js("toggleOriginals()") },
        { type: "separator" },
        { label: "新着を集める", accelerator: "CmdOrCtrl+R", click: () => js("document.getElementById('collectBtn').click()") },
        { label: "検索", accelerator: "CmdOrCtrl+F", click: () => {
          if (denmokuFocused()) denmoku.webContents.executeJavaScript("document.getElementById('q').focus()").catch(() => {});
          else js("document.getElementById('q').focus()");
        } },
        { type: "separator" },
        { label: "ライブラリのフォルダを開く", click: () => shell.openPath(path.join(os.homedir(), ".karaoke2mix")) },
      ],
    },
    {
      label: "表示",
      submenu: [
        { label: "カラオケモード（デンモク＋歌う画面）", type: "radio", checked: mode === "karaoke", accelerator: "CmdOrCtrl+K", click: () => setMode("karaoke") },
        { label: "通常モード", type: "radio", checked: mode === "normal", accelerator: "CmdOrCtrl+Shift+K", click: () => setMode("normal") },
        { label: "デンモクを開く", accelerator: "CmdOrCtrl+Shift+D", click: () => openDenmoku() },
        { label: "スマホ・タブレットでデンモク…", click: openRemotePairing },
        { type: "separator" },
        { label: "再読み込み", accelerator: "CmdOrCtrl+Shift+R", click: () => {
          if (!serverURL) return;
          if (denmokuFocused()) denmoku.webContents.reload();
          else if (win) win.loadURL(mainURL());
        } },
        { role: "toggleDevTools", label: "開発者ツール" },
        { type: "separator" },
        { role: "resetZoom", label: "実際のサイズ" }, { role: "zoomIn", label: "拡大" }, { role: "zoomOut", label: "縮小" },
        { type: "separator" },
        { role: "togglefullscreen", label: "フルスクリーン" },
      ],
    },
    { role: "windowMenu", label: "ウインドウ" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(t));
}

app.whenReady().then(() => {
  loadState();
  buildMenu();
  createWindow();
  startServer();
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => { if (server && !server.killed) server.kill(); });
