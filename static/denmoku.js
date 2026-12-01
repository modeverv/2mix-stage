"use strict";
// デンモク — search / reserve / remote-control the 歌う画面.
// Same page for the desktop window, a phone / tablet browser and the mobile app shell.
// Contract: docs/mobile-remote.md (the desktop server is the hub: POST /api/remote/cmd, SSE /api/remote/events).
const $ = (s) => document.querySelector(s);
const CLIENT = Math.random().toString(36).slice(2, 10);   // lets us skip the echo of our own queue changes
const api = (p, opt) => fetch(p, { credentials: "same-origin", ...opt }).then((r) => {
  if (r.status === 401) { unpaired(); throw new Error("コードが無効です"); }
  return r.json().then((j) => {
    if (!r.ok) throw new Error(j && j.error ? j.error : `HTTP ${r.status}`);
    return j;
  });
});
const post = (p, body) => api(p, { method: "POST", headers: { "Content-Type": "application/json", "X-K2-Client": CLIENT }, body: JSON.stringify(body || {}) });

const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const thumb = (t) => (t && t.thumb) || "icon.svg";
const fameStr = (n) => (n >= 1e8 ? `${(n / 1e8).toFixed(1)}億` : n >= 1e4 ? `${Math.round(n / 1e4).toLocaleString()}万` : String(n));
const KARAOKE_RE = /off\s*_?vocal|オフボ|カラオケ|ニコカラ|2\s*mix|inst|インスト|karaoke|伴奏|instrumental/i;
const PAGE = 200;

const D = {
  view: "famous", sort: "fame", q: "",
  tracks: [], shown: PAGE, seq: 0,
  queue: { items: [], now: null },
  st: null,                  // last player state
  stAt: 0,                   // when it arrived
  connected: null,           // null = unknown yet
  server: true,              // the desktop server answers
  volDragging: false,
  more: false,               // phone dock expanded
};
try { Object.assign(D, JSON.parse(localStorage.getItem("2mix.denmoku") || "{}"), { tracks: [], shown: PAGE }); } catch {}
const savePrefs = () => { try { localStorage.setItem("2mix.denmoku", JSON.stringify({ view: D.view, sort: D.sort, more: D.more })); } catch {} };

let toastT;
function toast(msg) { const el = $("#toast"); el.textContent = msg; el.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove("show"), 2000); }

/* ======================= hub (docs/mobile-remote.md §3) ======================= */
const cmd = (name, value) => post("/api/remote/cmd", value === undefined ? { cmd: name } : { cmd: name, value })
  .then((r) => { serverOk(true); if (r && r.players === 0) setConnected(false); })
  .catch((e) => { if (!/コード/.test(e.message)) serverOk(false); });

const HUB = { es: null, errors: 0, poll: null, retry: null };
function onHub(m) {
  if (!m || !m.type) return;
  serverOk(true);
  if (m.type === "state") onState(m);
  else if (m.type === "queue-changed") { if (m.src !== CLIENT) loadQueue(); }
  else if (m.type === "player-gone") setConnected(false);
}
function connectHub() {
  clearTimeout(HUB.retry);
  if (HUB.es) { try { HUB.es.close(); } catch {} HUB.es = null; }
  if (!("EventSource" in window)) return startPolling();
  const es = HUB.es = new EventSource("/api/remote/events?role=remote");
  es.onopen = () => { HUB.errors = 0; serverOk(true); stopPolling(); cmd("hello"); };
  es.onmessage = (e) => { HUB.errors = 0; let m; try { m = JSON.parse(e.data); } catch { return; } onHub(m); };
  es.onerror = () => {
    // the browser retries by itself; after a few failures fall back to polling and try SSE again later
    if (++HUB.errors >= 3 || es.readyState === 2) {
      es.close(); if (HUB.es === es) HUB.es = null;
      startPolling();
      HUB.retry = setTimeout(connectHub, 20000);
    }
  };
}
function startPolling() {
  if (HUB.poll) return;
  const tick = async () => {
    try {
      const st = await api("/api/remote/state");
      serverOk(true);
      if (st && st.age != null && st.age < 5) onState(st);
    } catch (e) { if (!/コード/.test(e.message)) serverOk(false); }
  };
  tick(); HUB.poll = setInterval(tick, 2000);
}
function stopPolling() { clearInterval(HUB.poll); HUB.poll = null; }

// connection light: connected while a fresh player state (age < 5 s) arrived recently
function checkConnected() { setConnected(!!D.stAt && Date.now() - D.stAt < 5000); }
function serverOk(on) {
  if (D.server === on) return;
  D.server = on;
  if (!on) setConnected(false, true); else renderConn();
}
function setConnected(on, force) {
  if (D.connected === on && !force) return;
  D.connected = on;
  if (!on) { D.st = null; D.stAt = 0; renderState(); }
  renderConn();
}
function renderConn() {
  const on = !!D.connected;
  $("#conn").classList.toggle("on", on); $("#conn").classList.toggle("off", !on);
  $("#connText").textContent = on ? "歌う画面と接続中" : D.server ? "歌う画面なし" : "接続できません";
  $("#offline").hidden = on;
  if (!D.server) {
    $("#offTitle").textContent = "デスクトップの 2MIX STAGE に接続できません";
    $("#offSub").textContent = "2MIX STAGE が起動しているか、同じ Wi-Fi に接続しているか確認してください。";
  } else {
    $("#offTitle").textContent = "歌う画面が開いていません";
    $("#offSub").textContent = "デスクトップの 2MIX STAGE で 表示 › カラオケモード（⌘K）を選ぶと開きます。予約はできます。";
  }
  $("#remote").classList.toggle("dim", !on);
}
let unpairedShown = false;
function unpaired() {
  if (unpairedShown) return; unpairedShown = true;
  D.server = false; setConnected(false, true);
  $("#offTitle").textContent = "接続コードが変わりました";
  $("#offSub").textContent = "デスクトップの 2MIX STAGE（表示 › スマホ・タブレットでデンモク…）に表示された QR コードを読み取り直してください。";
  stopPolling(); if (HUB.es) { HUB.es.close(); HUB.es = null; }
  clearTimeout(HUB.retry);
}

/* ======================= player state ======================= */
function onState(m) {
  D.st = m; D.stAt = Date.now() - Math.max(0, Number(m.age) || 0) * 1000;
  checkConnected();
  renderState();
}
function renderState() {
  const s = D.st, t = s && s.cur;
  document.body.classList.toggle("playing", !!(s && s.playing));
  $("#npState").textContent = !s ? "待機中" : !t ? "待機中" : s.playing ? "♪ 演奏中" : "一時停止中";
  $("#npEq").hidden = !(s && s.playing);
  $("#npTitle").textContent = t ? t.title : "予約して歌おう ♪";
  $("#npArtist").textContent = t ? (t.artist || (t.source === "piapro" ? "piapro" : "niconico")) : "デンモクで曲を探して「予約」を押してください";
  const img = $("#npThumb"); const src = thumb(t);
  if (img.getAttribute("src") !== src) img.src = src;
  const dur = (s && s.dur) || (t && t.duration) || 0, pos = (s && s.pos) || 0;
  $("#progFill").style.width = dur ? `${Math.min(100, (pos / dur) * 100).toFixed(2)}%` : "0";
  $("#tPos").textContent = fmt(pos); $("#tDur").textContent = fmt(dur);
  const line = s && s.line;
  $("#npLine").textContent = line || "♪"; $("#npLine").classList.toggle("quiet", !line);
  $("#toggleIcon").textContent = s && s.playing ? "❚❚" : "▶";
  $("#bToggle small").textContent = s && s.playing ? "一時停止" : "再生";
  const key = (s && Number(s.key)) || 0;
  $("#kVal").textContent = key > 0 ? `♯${key}` : key < 0 ? `♭${-key}` : "±0";
  $("#kVal").classList.toggle("shifted", !!key);
  if (s && typeof s.vol === "number" && !D.volDragging) setVol(s.vol);
  if (D.queue) renderQueueNow();
}
function setVol(v) {
  const el = $("#vol"); el.value = v;
  el.style.setProperty("--p", `${(v * 100).toFixed(1)}%`);
  $("#volVal").textContent = Math.round(v * 100);
}

/* ======================= remote ======================= */
$("#bToggle").onclick = () => cmd("toggle");
$("#bRestart").onclick = () => cmd("restart");
$("#bSkip").onclick = () => { cmd("skip"); toast("演奏中止"); };
const curKey = () => (D.st && Number(D.st.key)) || 0;
const setKey = (k) => { k = Math.max(-12, Math.min(12, k)); cmd("key", k); if (D.st) { D.st.key = k; renderState(); } };
$("#kDown").onclick = () => setKey(curKey() - 1);
$("#kUp").onclick = () => setKey(curKey() + 1);
$("#kReset").onclick = () => setKey(0);
$("#lEarly").onclick = () => { cmd("lyrics-offset", 0.5); toast("歌詞を 0.5 秒早く"); };
$("#lLate").onclick = () => { cmd("lyrics-offset", -0.5); toast("歌詞を 0.5 秒遅く"); };
const vol = $("#vol");
let volT = null, volLast = 0;
function sendVol() {   // at most ~8 commands/s while dragging, always the final value
  clearTimeout(volT);
  const wait = 120 - (Date.now() - volLast);
  if (wait > 0) { volT = setTimeout(sendVol, wait); return; }
  volLast = Date.now(); cmd("vol", Number(vol.value));
}
vol.addEventListener("input", () => { D.volDragging = true; setVol(Number(vol.value)); sendVol(); });
vol.addEventListener("change", () => { D.volDragging = false; sendVol(); });
function setMore(on) {
  D.more = !!on;
  $("#dock").classList.toggle("open", D.more);
  $("#bMore").setAttribute("aria-expanded", String(D.more));
  $("#bMore small").textContent = D.more ? "閉じる" : "もっと";
}
$("#bMore").onclick = () => { setMore(!D.more); savePrefs(); };
$("#prog").addEventListener("click", (e) => {
  const s = D.st; const dur = (s && s.dur) || 0; if (!dur) return;
  const r = $("#prog .prog-bar").getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  cmd("seek", x * dur);
});

/* ======================= search ======================= */
async function loadTracks() {
  const seq = ++D.seq;
  $("#resSub").textContent = "読み込み中…";
  const p = new URLSearchParams({ view: D.view, q: D.q, sort: D.sort });
  let rows;
  try { rows = await api(`/api/tracks?${p}`); } catch (e) { if (seq === D.seq) $("#resSub").textContent = `読み込めませんでした: ${e.message}`; return; }
  if (seq !== D.seq) return;  // a newer search is in flight
  D.tracks = rows; D.shown = PAGE;
  $("#results").scrollTop = 0; $("#pSearch").scrollTop = 0;
  renderResults();
}
const queuedIds = () => new Set(D.queue.items.map((i) => i.track.id));
function resultRow(t, queued) {
  const kind = (t.title.match(KARAOKE_RE) || [""])[0];
  return `<div class="res${queued.has(t.id) ? " queued" : ""}" data-id="${esc(t.id)}">
    <img loading="lazy" src="${esc(thumb(t))}" onerror="this.src='icon.svg'" alt="">
    <div class="ti"><b title="${esc(t.title)}">${esc(t.title)}</b>
      <small><span class="badge ${t.source === "piapro" ? "piapro" : "niconico"}">${t.source === "piapro" ? "piapro" : "niconico"}</span>${t.fame ? `<i class="fame">★${fameStr(t.fame)}</i>` : ""}${queued.has(t.id) ? '<span class="tag">予約済</span>' : kind ? `<span class="tag">${esc(kind.toUpperCase())}</span>` : ""}<span class="len">${t.duration ? fmt(t.duration) : "—"}</span><span class="art">${esc(t.artist || "")}</span></small></div>
    <div class="acts"><button class="rsv" data-act="add">予約</button><button class="cut" data-act="top" title="次に歌う（割り込み）">割込</button></div>
  </div>`;
}
function renderResults() {
  const n = D.tracks.length, shown = Math.min(n, D.shown), queued = queuedIds();
  $("#results").innerHTML = D.tracks.slice(0, shown).map((t) => resultRow(t, queued)).join("");
  $("#resSub").textContent = n ? `${n >= 2000 ? "2000+" : n} 曲${shown < n ? `（${shown} 曲を表示）` : ""}` : "";
  $("#resEmpty").hidden = n > 0;
  $("#more").hidden = shown >= n;
  $("#more").textContent = `もっと見る（あと ${n - shown} 曲）`;
}
$("#more").onclick = () => {
  const queued = queuedIds(), from = D.shown;
  D.shown += PAGE;
  $("#results").insertAdjacentHTML("beforeend", D.tracks.slice(from, D.shown).map((t) => resultRow(t, queued)).join(""));
  const n = D.tracks.length, shown = Math.min(n, D.shown);
  $("#resSub").textContent = `${n >= 2000 ? "2000+" : n} 曲${shown < n ? `（${shown} 曲を表示）` : ""}`;
  $("#more").hidden = shown >= n;
  $("#more").textContent = `もっと見る（あと ${n - shown} 曲）`;
};
$("#results").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const id = b.closest(".res").dataset.id;
  const top = b.dataset.act === "top";
  b.disabled = true;
  try {
    D.queue = await post("/api/queue", { track_id: id, top });
    renderQueue();
    toast(top ? "割り込み予約しました" : "予約しました");
  } catch (err) { toast(`予約できませんでした: ${err.message}`); }
  b.disabled = false;
});

let qT;
const q = $("#q");
q.value = D.q;
q.addEventListener("input", () => {
  $("#qClear").hidden = !q.value;
  clearTimeout(qT); qT = setTimeout(() => { D.q = q.value.trim(); loadTracks(); }, 220);
});
q.addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(qT); D.q = q.value.trim(); loadTracks(); q.blur(); } });
function clearSearch() { q.value = ""; $("#qClear").hidden = true; if (D.q) { D.q = ""; loadTracks(); } }
$("#qClear").onclick = () => { clearSearch(); q.focus(); };

function syncChips() {
  for (const b of document.querySelectorAll("#chips button[data-view]")) b.classList.toggle("on", b.dataset.view === D.view);
  $("#sort").value = D.sort;
  $("#sort").disabled = D.view === "recent";  // recent is always by last played
}
$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-view]"); if (!b) return;
  D.view = b.dataset.view; syncChips(); savePrefs(); loadTracks();
});
$("#sort").addEventListener("change", () => { D.sort = $("#sort").value; savePrefs(); loadTracks(); });

/* ======================= queue ======================= */
async function loadQueue() {
  try { D.queue = await api("/api/queue"); } catch { return; }
  renderQueue();
}
async function mutate(path, body) {
  try {
    D.queue = await post(path, body);
  } catch (err) { toast(`操作できませんでした: ${err.message}`); await loadQueue(); return; }
  renderQueue();
}
function trackInfo(t) {
  return `<b title="${esc(t.title)}">${esc(t.title)}</b><small><span class="badge ${t.source === "piapro" ? "piapro" : "niconico"}">${t.source === "piapro" ? "piapro" : "niconico"}</span><span class="len">${t.duration ? fmt(t.duration) : "—"}</span><span class="art">${esc(t.artist || "")}</span></small>`;
}
function renderQueueNow() {
  const now = D.queue.now, s = D.st;
  // what is on stage: the reservation the server marked playing, or whatever the player reports
  const t = (now && now.track) || (s && s.cur);
  const el = $("#qNow");
  el.hidden = !t;
  if (!t) return;
  const html = `<img src="${esc(thumb(t))}" onerror="this.src='icon.svg'" alt=""><div class="ti">${trackInfo(t).replace("<small>", `<small><b>${s && s.playing ? "♪ 演奏中" : "演奏中の曲"}</b>`)}</div>`;
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
}
function renderQueue() {
  const items = D.queue.items || [];
  const c = $("#qCount"); c.textContent = items.length; c.classList.toggle("zero", !items.length);
  const total = items.reduce((a, i) => a + (i.track.duration || 0), 0);
  $("#qSub").textContent = items.length ? `${items.length} 曲${total ? ` ・ 約 ${Math.round(total / 60)} 分` : ""}` : "予約はありません";
  $("#qEmpty").hidden = items.length > 0;
  $("#qClearAll").disabled = !items.length;
  $("#qList").innerHTML = items.map((it, i) => `<li class="qi" data-rid="${it.rid}" data-i="${i}">
      <span class="no">${i + 1}</span>
      <img loading="lazy" src="${esc(thumb(it.track))}" onerror="this.src='icon.svg'" alt="">
      <div class="ti">${trackInfo(it.track)}</div>
      <div class="qacts"><button data-q="up" title="上へ"${i === 0 ? " disabled" : ""}>↑</button><button data-q="down" title="下へ"${i === items.length - 1 ? " disabled" : ""}>↓</button><button data-q="del" class="del" title="予約を取り消す">✕</button></div>
    </li>`).join("");
  renderQueueNow();
  // mark reserved rows in the search results without re-rendering the whole list
  const ids = queuedIds();
  for (const r of document.querySelectorAll("#results .res")) {
    const on = ids.has(r.dataset.id);
    if (r.classList.contains("queued") !== on) {
      r.classList.toggle("queued", on);
      const small = r.querySelector(".ti small"), tag = small.querySelector(".tag");
      if (on) { if (tag) tag.textContent = "予約済"; else small.querySelector(".len").insertAdjacentHTML("beforebegin", '<span class="tag">予約済</span>'); }
      else if (tag) tag.remove();
    }
  }
}
$("#qList").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-q]"); if (!b) return;
  const li = b.closest(".qi"), rid = li.dataset.rid, i = Number(li.dataset.i);
  if (b.dataset.q === "del") mutate(`/api/queue/${rid}/remove`);
  else mutate(`/api/queue/${rid}/move`, { to: b.dataset.q === "up" ? i - 1 : i + 1 });
});
$("#qClearAll").onclick = () => {
  if (!(D.queue.items || []).length) return;
  if (confirm(`予約 ${D.queue.items.length} 曲をすべて取り消しますか？`)) mutate("/api/queue/clear");
};

/* ======================= tabs / keys ======================= */
function showTab(name) {
  for (const b of document.querySelectorAll("#tabs button")) b.classList.toggle("on", b.dataset.tab === name);
  for (const p of document.querySelectorAll(".pane")) p.classList.toggle("on", p.dataset.pane === name);
}
$("#tabs").addEventListener("click", (e) => { const b = e.target.closest("button[data-tab]"); if (b) showTab(b.dataset.tab); });

document.addEventListener("keydown", (e) => {
  const typing = e.target instanceof Element && e.target.matches("input[type=search], input[type=text], textarea, select");
  if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
    e.preventDefault(); showTab("search"); q.focus(); q.select();
  } else if (e.key === "Escape") {
    clearSearch(); q.blur();
  }
});

/* ======================= start ======================= */
if (matchMedia("(pointer:coarse)").matches) q.placeholder = "曲名・アーティストで検索";   // no "/" key on phones
syncChips();
setMore(D.more);
$("#qClear").hidden = !q.value;
setVol(0.8);
loadTracks();
loadQueue();
connectHub();
setInterval(checkConnected, 1000);
setInterval(() => { if (!document.hidden && !unpairedShown) loadQueue(); }, 10000);  // fallback when an event was missed
// phones suspend pages in the background: catch up (and reopen the stream if it died) when we come back
document.addEventListener("visibilitychange", () => {
  if (document.hidden || unpairedShown) return;
  loadQueue();
  if (!HUB.es || HUB.es.readyState === 2) connectHub(); else cmd("hello");
});
// PWA: lets phones "add to home screen" as an app (service workers need https or localhost)
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("sw.js", { scope: "/denmoku" }).catch(() => {});
}

// browser on a phone / tablet: suggest "ホーム画面に追加" (this URL keeps the pairing code, so the icon just works)
(() => {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const touch = matchMedia("(pointer:coarse)").matches;
  let dismissed = false;
  try { dismissed = localStorage.getItem("k2-a2hs-dismissed") === "1"; } catch {}
  if (standalone || !touch || dismissed || location.hostname === "localhost") return;
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  $("#a2hsText").innerHTML = ios
    ? "Safari の <b>共有ボタン</b> › <b>ホーム画面に追加</b> で、次からアプリのように開けます"
    : "ブラウザの <b>⋮ メニュー</b> › <b>ホーム画面に追加</b> で、次からアプリのように開けます";
  $("#a2hs").hidden = false;
  $("#a2hsClose").addEventListener("click", () => {
    $("#a2hs").hidden = true;
    try { localStorage.setItem("k2-a2hs-dismissed", "1"); } catch {}
  });
})();

// iOS home-screen app (black-translucent status bar): the page starts under the status bar, but the viewport
// height leaves out the status bar, so a strip at the bottom stays empty. Fill the whole screen instead.
(() => {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (!standalone) return;
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top)";
  document.body.appendChild(probe);
  const fit = () => {
    const top = probe.getBoundingClientRect().height;
    const land = innerWidth > innerHeight;
    const screenH = land ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    // the short-by-the-status-bar case → the full screen; otherwise (Android, split / resized windows) innerHeight
    const h = top > 0 && Math.abs(innerHeight + top - screenH) <= 2 ? screenH : innerHeight;
    document.documentElement.style.setProperty("--app-h", h + "px");
  };
  fit();
  addEventListener("resize", fit);
  addEventListener("orientationchange", () => setTimeout(fit, 300));
})();
