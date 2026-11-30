"use strict";
// デンモク — search / reserve / remote-control the 歌う画面.
// Contract with the player: docs/two-window-protocol.md (BroadcastChannel "2mix-stage" + /api/queue).
const $ = (s) => document.querySelector(s);
const api = (p, opt) => fetch(p, opt).then((r) => r.json().then((j) => {
  if (!r.ok) throw new Error(j && j.error ? j.error : `HTTP ${r.status}`);
  return j;
}));
const post = (p, body) => api(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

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
  volDragging: false,
};
try { Object.assign(D, JSON.parse(localStorage.getItem("2mix.denmoku") || "{}"), { tracks: [], shown: PAGE }); } catch {}
const savePrefs = () => { try { localStorage.setItem("2mix.denmoku", JSON.stringify({ view: D.view, sort: D.sort })); } catch {} };

let toastT;
function toast(msg) { const el = $("#toast"); el.textContent = msg; el.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove("show"), 2000); }

/* ======================= channel ======================= */
const ch = "BroadcastChannel" in window ? new BroadcastChannel("2mix-stage") : null;
const send = (msg) => { if (ch) ch.postMessage(msg); };
const cmd = (name, value) => send(value === undefined ? { type: "cmd", cmd: name } : { type: "cmd", cmd: name, value });
if (ch) ch.onmessage = (e) => {
  const m = e.data || {};
  if (m.type === "state") onState(m);
  else if (m.type === "queue-changed") loadQueue();
};

// connection: ask for a state every few seconds; no answer within 2 s → no player window
let helloAt = 0;
function hello() {
  helloAt = Date.now();
  send({ type: "hello" });
  setTimeout(() => setConnected(D.stAt >= helloAt), 2000);
}
function setConnected(on) {
  if (D.connected === on) return;
  D.connected = on;
  $("#conn").classList.toggle("on", on); $("#conn").classList.toggle("off", !on);
  $("#connText").textContent = on ? "歌う画面と接続中" : "未接続";
  $("#offline").hidden = on;
  $("#remote").classList.toggle("dim", !on);
  if (!on) { D.st = null; renderState(); }
}

/* ======================= player state ======================= */
function onState(m) {
  D.st = m; D.stAt = Date.now();
  if (D.connected !== true) setConnected(true);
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
  $("#npLine").textContent = line || "♪"; $("#npLine").classList.toggle("empty", !line);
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
vol.addEventListener("input", () => { D.volDragging = true; setVol(Number(vol.value)); cmd("vol", Number(vol.value)); });
vol.addEventListener("change", () => { D.volDragging = false; });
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
    send({ type: "queue-changed" });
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
    send({ type: "queue-changed" });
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
syncChips();
$("#qClear").hidden = !q.value;
setVol(0.8);
loadTracks();
loadQueue();
hello();
setInterval(hello, 3000);
setInterval(loadQueue, 5000);  // fallback when a message was missed
