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

const SERVER_DIR = app.isPackaged
  ? path.join(process.resourcesPath, "app", "server")
  : path.resolve(__dirname, "..", "..");
const STATE_FILE = path.join(os.homedir(), ".karaoke2mix", "window.json");

let win = null;
let server = null;
let serverURL = null;
let output = "";

function startServer() {
  // Login shell so Homebrew / mise / pyenv python3 on the user's PATH is found.
  server = spawn("/bin/zsh", ["-lc", "exec python3 -u app.py --port 0 --no-open --exit-with-parent"], {
    cwd: SERVER_DIR,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const onData = (buf) => {
    output = (output + buf.toString()).slice(-20000);
    const m = !serverURL && output.match(/READY (http:\/\/\S+)/);
    if (m) {
      serverURL = m[1];
      win.loadURL(serverURL);
    }
  };
  server.stdout.on("data", onData);
  server.stderr.on("data", onData);
  server.on("exit", (code) => {
    if (!serverURL) {
      dialog.showErrorBox("2MIX STAGE を起動できませんでした",
        `サーバーが起動できませんでした (exit ${code})\n${output.slice(-800)}\n\npython3 (3.9 以上) がインストールされているか確認してください。`);
      app.quit();
    }
  });
}

function loadBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
    });
    return visible ? b : null;
  } catch { return null; }
}

function saveBounds() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(win.getBounds()));
  } catch {}
}

function createWindow() {
  const b = loadBounds() || { width: 1320, height: 860 };
  win = new BrowserWindow({
    ...b,
    minWidth: 1000,
    minHeight: 640,
    title: "2MIX STAGE",
    backgroundColor: "#0b0a12",
    show: false,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      preload: path.join(__dirname, "preload.js"),
    },
  });
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(
    '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0a12;color:#8e88a8;font:15px -apple-system">♪ 2MIX STAGE を起動中…</body>')}`);
  win.once("ready-to-show", () => win.show());
  win.on("close", saveBounds);
  // keep the app's own page title out of the window title bar
  win.on("page-title-updated", (e) => { e.preventDefault(); });

  // target=_blank (元ページ / 原曲) → default browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  // the main frame stays on the local server; anything else opens in the browser
  win.webContents.on("will-navigate", (e, url) => {
    const u = new URL(url);
    if (!["localhost", "127.0.0.1"].includes(u.hostname) && !url.startsWith("data:")) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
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

function js(code) { if (win) win.webContents.executeJavaScript(code).catch(() => {}); }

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
        { label: "検索", accelerator: "CmdOrCtrl+F", click: () => js("document.getElementById('q').focus()") },
        { type: "separator" },
        { label: "ライブラリのフォルダを開く", click: () => shell.openPath(path.join(os.homedir(), ".karaoke2mix")) },
      ],
    },
    {
      label: "表示",
      submenu: [
        { label: "再読み込み", accelerator: "CmdOrCtrl+Shift+R", click: () => serverURL && win.loadURL(serverURL) },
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
  buildMenu();
  createWindow();
  startServer();
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => { if (server && !server.killed) server.kill(); });
