"use strict";
const $ = (s) => document.querySelector(s);
const api = (p, opt) => fetch(p, opt).then((r) => r.json());
const CLIENT = Math.random().toString(36).slice(2, 10);   // the hub tags queue-changed with it, so we skip our own echo
const post = (p, body) => api(p, { method: "POST", headers: { "Content-Type": "application/json", "X-K2-Client": CLIENT }, body: JSON.stringify(body || {}) });

const VIEW_TITLES = { all: "すべて", famous: "有名曲", fresh: "新着", favorites: "お気に入り", recent: "最近再生", niconico: "ニコニコ", piapro: "ピアプロ" };
const KARAOKE_RE = /off\s*_?vocal|オフボ|カラオケ|ニコカラ|2\s*mix|inst|インスト|karaoke|伴奏|instrumental/i;

const S = {
  view: "all", q: "", sort: "new",
  tracks: [],           // currently displayed list
  queue: [], qi: -1,    // playback queue (independent of the list, so refreshes never interrupt)
  cur: null, playing: false,
  shuffle: false, repeat: "off",   // off | all | one
  vol: 0.8, pos: 0, dur: 0,
};
try { Object.assign(S, JSON.parse(localStorage.getItem("2mix.prefs") || "{}"), { tracks: [], queue: [], qi: -1, cur: null, playing: false }); } catch {}
const savePrefs = () => { try { localStorage.setItem("2mix.prefs", JSON.stringify({ shuffle: S.shuffle, repeat: S.repeat, vol: S.vol, sort: S.sort })); } catch {} };

/* ======================= util ======================= */
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const date = (iso) => (iso ? iso.slice(0, 10).replaceAll("-", "/") : "—");
const thumb = (t) => t.thumb || "icon.svg";
const fameStr = (n) => (n >= 1e8 ? `${(n / 1e8).toFixed(1)}億` : n >= 1e4 ? `${Math.round(n / 1e4).toLocaleString()}万` : String(n));
let toastT;
function toast(msg) { const el = $("#toast"); el.textContent = msg; el.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove("show"), 2600); }
function setRange(el, ratio) { el.style.setProperty("--p", `${(ratio * 100).toFixed(2)}%`); }

/* ======================= library ======================= */
async function loadTracks() {
  const p = new URLSearchParams({ view: S.view, q: S.q, sort: S.sort });
  S.tracks = await api(`/api/tracks?${p}`);
  renderList();
}
async function loadStats() {
  const s = await api("/api/stats");
  $("#c-total").textContent = s.total; $("#c-fav").textContent = s.favorites;
  $("#c-nico").textContent = s.niconico; $("#c-pia").textContent = s.piapro;
  $("#c-famous").textContent = s.famous || 0;
  const f = $("#c-fresh"); f.textContent = s.fresh; f.classList.toggle("zero", !s.fresh);
  if (s.last_run && s.last_run.finished_at) $("#collectLast").textContent = `前回: ${s.last_run.finished_at.slice(0, 16).replace("T", " ")}（+${s.last_run.new_count}）`;
}

function renderList() {
  const list = $("#list");
  $("#viewTitle").textContent = VIEW_TITLES[S.view];
  const total = S.tracks.reduce((a, t) => a + (t.duration || 0), 0);
  $("#viewSub").textContent = `${S.tracks.length} 曲${total ? ` ・ 約 ${Math.round(total / 60)} 分` : ""}`;
  $("#empty").hidden = S.tracks.length > 0;
  const frag = document.createDocumentFragment();
  S.tracks.forEach((t, i) => {
    const row = document.createElement("div");
    row.className = "row" + (S.cur && S.cur.id === t.id ? " playing" : "");
    row.dataset.id = t.id;
    row.setAttribute("role", "button"); row.tabIndex = -1; row.setAttribute("aria-label", t.title);
    const kind = (t.title.match(KARAOKE_RE) || [""])[0];
    row.innerHTML = `
      <div class="n"><span>${i + 1}</span></div>
      <img loading="lazy" src="${esc(thumb(t))}" onerror="this.src='icon.svg'">
      <div class="t"><b title="${esc(t.title)}">${esc(t.title)}</b><small>${t.fame ? `<i class="fame" title="有名度（推定再生数）">★ ${fameStr(t.fame)}</i>` : ""}${kind ? `<em>${esc(kind.toUpperCase())}</em>` : ""}${esc(t.artist || "")}</small></div>
      <span class="badge ${t.source}">${t.source === "niconico" ? "niconico" : "piapro"}</span>
      <span class="d">${date(t.published_at)}</span>
      <span class="len">${t.duration ? fmt(t.duration) : "—"}</span>
      <button class="rsv" title="予約 (Q) ・ Shift+クリックで割り込み">予約</button>
      <button class="heart ${t.favorite ? "on" : ""}" title="お気に入り">${t.favorite ? "♥" : "♡"}</button>`;
    frag.appendChild(row);
  });
  list.replaceChildren(frag);
}

$("#list").addEventListener("click", (e) => {
  const row = e.target.closest(".row"); if (!row) return;
  const idx = S.tracks.findIndex((t) => t.id === row.dataset.id);
  if (e.target.closest(".heart")) return toggleFav(S.tracks[idx]);
  if (e.target.closest(".rsv")) return reserveTrack(S.tracks[idx], e.shiftKey);
  playFromList(idx);
});
let hoverId = null;   // row under the mouse (target of the Q key)
$("#list").addEventListener("mouseover", (e) => { const r = e.target.closest(".row"); hoverId = r ? r.dataset.id : null; });
$("#list").addEventListener("mouseleave", () => { hoverId = null; });

async function toggleFav(t) {
  if (!t) return;
  t.favorite = t.favorite ? 0 : 1;
  await post(`/api/tracks/${encodeURIComponent(t.id)}/favorite`, { value: t.favorite });
  for (const x of [...S.tracks, ...S.queue]) if (x.id === t.id) x.favorite = t.favorite;
  if (S.cur && S.cur.id === t.id) S.cur.favorite = t.favorite;
  toast(t.favorite ? "♥ お気に入りに追加" : "お気に入りから外しました");
  renderList(); renderNow(); loadStats();
}

/* nav / search / sort */
$("#nav").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-view]"); if (!b) return;
  document.querySelectorAll("#nav button").forEach((x) => x.classList.toggle("active", x === b));
  S.view = b.dataset.view; loadTracks();
});
let qT; $("#q").addEventListener("input", (e) => {
  $("#qClear").hidden = !e.target.value;
  clearTimeout(qT); qT = setTimeout(() => { S.q = e.target.value.trim(); syncRemote(); loadTracks(); }, 200);
});
function clearSearch() {
  const q = $("#q"); clearTimeout(qT);
  q.value = ""; $("#qClear").hidden = true;
  if (S.q) { S.q = ""; syncRemote(); loadTracks(); }
  q.focus();
}
$("#qClear").addEventListener("click", (e) => { e.preventDefault(); clearSearch(); });
$("#q").addEventListener("keydown", (e) => { if (e.key === "Escape" && e.target.value) { e.preventDefault(); clearSearch(); } });
$("#sort").value = S.sort;
$("#sort").addEventListener("change", (e) => { S.sort = e.target.value; savePrefs(); loadTracks(); });
$("#playAll").addEventListener("click", () => S.tracks.length && playFromList(S.shuffle ? Math.floor(Math.random() * S.tracks.length) : 0));

/* ======================= queue ======================= */
function playFromList(idx) {
  let q = S.tracks.slice();
  if (S.shuffle) {
    const first = q.splice(idx, 1)[0];
    for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j], q[i]]; }
    q.unshift(first); idx = 0;
  }
  S.queue = q; playAt(idx);
}
function renderQueue() {}   // queue is internal only (no UP NEXT UI)

// Reservations win: song end / skip / N first asks the server for the next reservation.
async function next(auto = false) {
  if (next.busy) return; next.busy = true;
  try {
    const r = await post("/api/queue/next").catch(() => null);
    const ok = r && !r.error && Array.isArray(r.items);
    if (ok) applyQueue(r);
    if (ok && r.now && r.now.track) return playTrack(r.now.track, r.now.rid);
    if (isSing()) {   // karaoke box: nothing reserved → idle screen
      if (ok) post("/api/queue/stop").then(applyQueue).catch(() => {});
      return stopPlayback();
    }
    if (auto && S.repeat === "one" && S.queue[S.qi]) return playAt(S.qi);
    listNext(auto);
  } finally { next.busy = false; }
}
// the old list-queue behaviour (normal mode, no reservation)
function listNext(auto) {
  if (S.queue[S.qi] && S.queue[S.qi]._res) { S.queue.splice(S.qi, 1); S.qi--; }   // reservations don't stay in the list queue
  if (!S.queue.length) return markEnded();
  let i = S.qi + 1;
  if (i >= S.queue.length) { if (S.repeat === "all" || !auto) i = 0; else return markEnded(); }
  playAt(i);
}
// play one track (reservation / play-now) right after the current list position, keeping the list queue
function playTrack(t, rid = null) {
  if (!t) return;
  const q = S.queue.slice();
  if (q[S.qi] && q[S.qi]._res) { q.splice(S.qi, 1); S.qi--; }
  const at = Math.max(0, S.qi + 1);
  q.splice(at, 0, { ...t, _res: true });
  S.queue = q; playAt(at, rid);
}
function markEnded() { S.ended = true; setPlaying(false); renderSing(); }
function prev() {
  if (S.pos > 3) return seekTo(0);
  if (!S.queue.length) return;
  playAt((S.qi - 1 + S.queue.length) % S.queue.length);
}

/* ======================= engines ======================= */
function setPos(v) { S.pos = v; S.posAt = performance.now(); }
function curTime() { return S.pos + (S.playing ? Math.min(1.5, (performance.now() - (S.posAt || 0)) / 1000) : 0); }
function nicoHint(show) {
  const h = $("#nicoHint"); if (!h) return;
  if (show && h.hidden) toast("ニコニコの動画は、右の映像を1回クリックすると再生されます（⌘O の Chrome 版なら自動）");
  h.hidden = !show;
}
const audio = $("#audio");
let actx, analyser, freq;
let mediaSrc = null;
// Key change engines: "hq" = Signalsmith Stretch (WASM, high quality), "lite" = built-in phase vocoder.
const PITCH = { engine: "hq", node: null, latency: 0, building: null };
try { PITCH.engine = localStorage.getItem("2mix.pitchEngine") || "hq"; } catch {}

function ensureAudioGraph() {
  if (actx) return;
  actx = new (window.AudioContext || window.webkitAudioContext)();
  mediaSrc = actx.createMediaElementSource(audio);
  analyser = actx.createAnalyser(); analyser.fftSize = 512; analyser.smoothingTimeConstant = 0.82;
  mediaSrc.connect(analyser); analyser.connect(actx.destination);
  freq = new Uint8Array(analyser.frequencyBinCount);
}

async function buildPitch() {
  if (PITCH.node) return PITCH.node;
  if (PITCH.building) return PITCH.building;
  ensureAudioGraph();
  PITCH.building = (async () => {
    let node;
    if (PITCH.engine === "hq" && window.SignalsmithStretch) {
      node = await SignalsmithStretch(actx);
      node.start(); node.__running = true;
      PITCH.latency = await node.latency();
    } else {
      await actx.audioWorklet.addModule("pitch-worklet.js");
      node = new AudioWorkletNode(actx, "pitch-shifter", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      PITCH.latency = 1536 / actx.sampleRate;
    }
    PITCH.node = node; PITCH.building = null;
    return node;
  })();
  return PITCH.building;
}

function pitchSet(node, semis) {
  if (node.schedule) node.schedule({ semitones: semis });
  else node.parameters.get("semitones").value = semis;
}

// piapro: route through the shifter only while a key change is active (±0 = untouched original)
async function routePiapro() {
  ensureAudioGraph();
  const want = S.cur && S.cur.source === "piapro" && S.key !== 0;
  const node = want ? await buildPitch() : PITCH.node;
  mediaSrc.disconnect();
  if (node) { try { node.disconnect(); } catch {} }
  if (want) {
    if (node.start && !node.__running) { node.start(); node.__running = true; }
    pitchSet(node, S.key); mediaSrc.connect(node); node.connect(analyser);
  } else {
    mediaSrc.connect(analyser);
    if (node && node.stop && node.__running) { node.stop(); node.__running = false; }   // idle shifter costs CPU
  }
  S.audioLatency = want ? PITCH.latency : 0;
}

async function setPitchEngine(engine) {
  PITCH.engine = engine;
  try { localStorage.setItem("2mix.pitchEngine", engine); } catch {}
  if (PITCH.node) { try { PITCH.node.disconnect(); } catch {} PITCH.node = null; }
  if (actx) await routePiapro();
  if (S.cur && S.cur.source === "niconico" && nativeApp) applyKey();
}

/* ---------- key (pitch) ---------- */
const nativeApp = window.native && window.native.isApp;
function renderKey() {
  const txt = `KEY ${S.key > 0 ? "+" : S.key < 0 ? "−" : "±"}${Math.abs(S.key)}`;
  $("#keyVal").textContent = $("#sKeyVal").textContent = $("#npKey").textContent = txt;
  document.querySelectorAll(".key, #npKey").forEach((el) => el.classList.toggle("on", S.key !== 0));
  sendState();
}
function applyKey() {
  const t = S.cur; if (!t) return;
  if (t.source === "piapro") routePiapro();
  else if (nativeApp) window.native.setNicoPitch(S.key, PITCH.engine)
    .then((r) => { S.audioLatency = r && typeof r.latency === "number" ? r.latency : 0; }).catch(() => {});
}
function setKey(n, save = true) {
  n = Math.max(-12, Math.min(12, n | 0));
  if (S.cur && S.cur.source === "niconico" && !nativeApp && n !== 0) {
    toast("ニコニコの曲のキー変更はアプリ版のみです"); return;
  }
  S.key = n; renderKey(); applyKey();
  if (save && S.cur) {
    S.cur.key_shift = n;
    for (const x of S.tracks) if (x.id === S.cur.id) x.key_shift = n;
    post(`/api/tracks/${encodeURIComponent(S.cur.id)}/key`, { value: n });
  }
}
$("#keyDown").onclick = () => setKey(S.key - 1);
$("#keyUp").onclick = () => setKey(S.key + 1);
$("#keyVal").ondblclick = () => setKey(0);

// --- niconico embed player (postMessage API) ---
const NICO_ORIGIN = "https://embed.nicovideo.jp";
let nicoFrame = null;
function nicoSend(eventName, data) {
  if (!nicoFrame) return;
  nicoFrame.contentWindow.postMessage({ eventName, data, sourceConnectorType: 1, playerId: "1" }, NICO_ORIGIN);
}
window.addEventListener("message", (e) => {
  if (e.origin !== NICO_ORIGIN || !S.cur || S.cur.source !== "niconico") return;
  const m = e.data || {};
  if (m.eventName === "loadComplete") {
    nicoSend("volumeChange", { volume: S.vol });
    if (nativeApp && S.key) setTimeout(() => applyKey(), 300);
    nicoSend("play");
    const forId = S.cur.id;
    // WebKit (macOS app) refuses scripted play in a cross-origin frame: ask for one click on the video.
    setTimeout(() => { if (S.cur && S.cur.id === forId && !S.playing) nicoHint(true); }, 2000);
    const len = m.data?.videoInfo?.lengthInSeconds; if (len) S.dur = len;
  } else if (m.eventName === "playerStatusChange") {
    const st = m.data?.playerStatus;
    if (st === 2) { setPlaying(true); nicoHint(false); }
    else if (st === 3) setPlaying(false);
    else if (st === 4) next(true);
  } else if (String(m.eventName).startsWith("player-error") && /play/.test(JSON.stringify(m.data || ""))) {
    nicoHint(true);
  } else if (m.eventName === "error") {
    toast("ニコニコ側で再生できませんでした。次の曲へ");
    setTimeout(() => next(true), 2500);
  } else if (m.eventName === "playerMetadataChange") {
    const d = m.data || {};
    if (d.currentTime != null) setPos(d.currentTime / 1000);
    if (d.duration) S.dur = d.duration / 1000;
    updateTime();
  }
});

function teardown() {
  audio.pause(); audio.removeAttribute("src"); audio.load();
  if (nicoFrame) { nicoFrame.remove(); nicoFrame = null; }
  nicoHint(false);
  $("#nicoWrap").hidden = true;
}
function playAt(i, rid = null) {
  if (i < 0 || i >= S.queue.length) return;
  S.qi = i; S.cur = S.queue[i]; S.rid = rid; S.ended = false; setPos(0); S.dur = S.cur.duration || 0;
  S.key = S.cur.key_shift || 0; S.audioLatency = 0; renderKey();
  const t = S.cur;
  teardown();
  const wrap = $("#nicoWrap");

  if (t.source === "piapro") {
    ensureAudioGraph(); actx.resume(); routePiapro();
    audio.src = `/stream/${encodeURIComponent(t.id)}`;
    audio.volume = S.vol;
    audio.play().catch((err) => toast("再生できませんでした: " + err.message));
  } else {
    nicoFrame = document.createElement("iframe");
    nicoFrame.allow = "autoplay; fullscreen";
    nicoFrame.src = `${NICO_ORIGIN}/watch/${encodeURIComponent(t.media_ref)}?jsapi=1&playerId=1`;
    wrap.appendChild(nicoFrame); wrap.hidden = false;
    setPlaying(false);   // shown as playing only once the player reports it
  }
  post(`/api/tracks/${encodeURIComponent(t.id)}/played`);
  t.play_count = (t.play_count || 0) + 1;
  renderNow(); renderQueue(); markPlayingRow(); updateTime(); renderSing(); sendState();
  loadLyrics(t);
  if (!$("#orig").hidden) toggleOriginals(true);
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || t.source, album: "2MIX STAGE", artwork: t.thumb ? [{ src: t.thumb }] : [] });
  }
}

function togglePlay() {
  if (!S.cur) {
    if (RQ.items.length) return next(false);
    if (isSing()) return toast("デンモクから曲を予約してください");
    if (S.tracks.length) playFromList(0);
    return;
  }
  if (S.cur.source === "piapro") { if (audio.paused) { actx && actx.resume(); audio.play(); } else audio.pause(); }
  else nicoSend(S.playing ? "pause" : "play");
}
function seekTo(sec) {
  if (!S.cur) return;
  if (S.cur.source === "piapro") audio.currentTime = sec;
  else nicoSend("seek", { time: sec * 1000 });
  setPos(sec); updateTime(); sendState();
}
function setVol(v) {
  S.vol = v; audio.volume = v; nicoSend("volumeChange", { volume: v });
  const el = $("#vol"); el.value = Math.round(v * 100); setRange(el, v); savePrefs(); sendState();
}

audio.addEventListener("play", () => setPlaying(true));
audio.addEventListener("pause", () => setPlaying(false));
audio.addEventListener("ended", () => next(true));
audio.addEventListener("timeupdate", () => { setPos(audio.currentTime); updateTime(); });
audio.addEventListener("loadedmetadata", () => {
  S.dur = audio.duration;
  if (S.cur && !S.cur.duration && isFinite(audio.duration)) {
    S.cur.duration = Math.round(audio.duration);
    post(`/api/tracks/${encodeURIComponent(S.cur.id)}/duration`, { seconds: S.cur.duration });
  }
  updateTime();
});
audio.addEventListener("error", () => { if (audio.getAttribute("src")) { toast("音源を取得できませんでした。次の曲へ"); setTimeout(() => next(true), 1200); } });

/* ======================= now playing UI ======================= */
function setPlaying(p) {
  S.playing = p;
  $("#playBtn").textContent = $("#sPlay").textContent = p ? "❚❚" : "▶";
  $("#stageArt").classList.toggle("spinning", p && S.cur && S.cur.source === "piapro");
  sendState();
}
function renderNow() {
  const t = S.cur; if (!t) return;
  $("#npSrc").textContent = t.source === "niconico" ? `NICONICO ・ ${t.media_ref}` : "PIAPRO ・ AUDIO";
  $("#npTitle").textContent = t.title;
  $("#npArtist").textContent = t.artist || "—";
  $("#npLink").href = t.page_url;
  const fav = $("#npFav"); fav.textContent = t.favorite ? "♥ お気に入り" : "♡ お気に入り"; fav.classList.toggle("on", !!t.favorite);
  const img = $("#artImg"); img.src = thumb(t); img.classList.toggle("show", t.source === "piapro");
  $("#barArt").src = thumb(t); $("#barTitle").textContent = t.title; $("#barArtist").textContent = t.artist || t.source;
  document.title = `♪ ${t.title} — 2MIX STAGE`;
}
function markPlayingRow() {
  document.querySelectorAll(".row.playing").forEach((r) => r.classList.remove("playing"));
  if (!S.cur) return;
  const r = document.querySelector(`.row[data-id="${CSS.escape(S.cur.id)}"]`);
  if (r) { r.classList.add("playing"); r.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
}
let seeking = false;
function updateTime() {
  $("#tCur").textContent = fmt(S.pos); $("#tDur").textContent = fmt(S.dur);
  if (!seeking) { const r = S.dur ? S.pos / S.dur : 0; $("#seek").value = r * 1000; setRange($("#seek"), r); }
}
$("#seek").addEventListener("input", (e) => { seeking = true; const r = e.target.value / 1000; setRange(e.target, r); $("#tCur").textContent = fmt(r * S.dur); });
$("#seek").addEventListener("change", (e) => { seeking = false; seekTo((e.target.value / 1000) * S.dur); });
$("#vol").addEventListener("input", (e) => setVol(e.target.value / 100));
$("#playBtn").onclick = togglePlay;
$("#nextBtn").onclick = () => next(false);
$("#prevBtn").onclick = prev;
$("#npFav").onclick = () => S.cur && toggleFav(S.cur);
$("#npOrig").onclick = () => toggleOriginals();
async function toggleOriginals(force) {
  const box = $("#orig");
  const show = force === undefined ? box.hidden : force;
  box.hidden = !show;
  if (!show || !S.cur) return;
  const t = S.cur;
  box.innerHTML = `<div class="more">原曲を探しています…</div>`;
  const o = await api(`/api/original/${encodeURIComponent(t.id)}`).catch(() => null);
  if (!o || !S.cur || S.cur.id !== t.id) return;
  const item = (x, cls, mark) => `<a href="${esc(x.url)}" target="_blank" rel="noopener"><b class="${cls}">${mark}</b><span title="${esc(x.title)}">${esc(x.title)}</span><small>${x.views ? fameStr(x.views) + "回" : ""}</small></a>`;
  box.innerHTML = `
    <h4>YOUTUBE</h4>${o.youtube.map((x) => item(x, "yt", "▶")).join("")}
    <a class="more" href="${esc(o.youtube_search)}" target="_blank" rel="noopener"><b class="yt">⌕</b><span>YouTube で「${esc(o.song)}」を検索</span></a>
    <h4>NICONICO</h4>${o.niconico.map((x) => item(x, "nn", "▶")).join("")}
    <a class="more" href="${esc(o.niconico_search)}" target="_blank" rel="noopener"><b class="nn">⌕</b><span>ニコニコで「${esc(o.song)}」を検索（再生数順）</span></a>`;
}
function syncModeButtons() {
  $("#shuffleBtn").classList.toggle("on", S.shuffle);
  const r = $("#repeatBtn"); r.classList.toggle("on", S.repeat !== "off"); r.textContent = S.repeat === "one" ? "↻¹" : "↻";
}
$("#shuffleBtn").onclick = () => { S.shuffle = !S.shuffle; syncModeButtons(); savePrefs(); toast(S.shuffle ? "シャッフル ON" : "シャッフル OFF"); };
$("#repeatBtn").onclick = () => { S.repeat = { off: "all", all: "one", one: "off" }[S.repeat]; syncModeButtons(); savePrefs(); toast({ off: "リピート OFF", all: "全曲リピート", one: "1曲リピート" }[S.repeat]); };

document.addEventListener("keydown", (e) => {
  if (e.target.matches("input:not([type=range]), select, textarea")) return;
  if (e.metaKey || e.ctrlKey) return;   // leave ⌘/Ctrl shortcuts (menu, zoom, quit) alone
  const k = e.key.toLowerCase();
  if (k === " ") { e.preventDefault(); togglePlay(); }
  else if (k === "n") next(false);
  else if (k === "p") prev();
  else if (k === "s") $("#shuffleBtn").click();
  else if (k === "r") $("#repeatBtn").click();
  else if (k === "f" && S.cur) toggleFav(S.cur);
  else if (k === "arrowright") seekTo(Math.min(S.dur, S.pos + 5));
  else if (k === "arrowleft") seekTo(Math.max(0, S.pos - 5));
  else if (k === "/") { e.preventDefault(); $("#q").focus(); }
  else if (k === "l" && !isSing()) toggleKaraoke();
  else if (k === "-" || k === "_") setKey(S.key - 1);
  else if (k === "=" || k === "+" || k === ";") setKey(S.key + 1);
  else if (k === "0") setKey(0);
  else if (k === "o" && !e.metaKey) toggleOriginals();
  else if (k === "[") shiftOffset(0.5);
  else if (k === "]") shiftOffset(-0.5);
  else if (k === "k") { if (SING.locked) singHint(); else toggleSingMode(); }
  else if (k === "q") reserveHovered(e.shiftKey);
  else if (k === "escape" && isSing()) { if (SING.locked) singHint(); else toggleSingMode(false); }
  else if (k === "escape" && K.expanded) toggleKaraoke(false);
});
if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("play", togglePlay);
  navigator.mediaSession.setActionHandler("pause", togglePlay);
  navigator.mediaSession.setActionHandler("nexttrack", () => next(false));
  navigator.mediaSession.setActionHandler("previoustrack", prev);
}

/* ======================= visualizer ======================= */
const cv = $("#viz"), cx = cv.getContext("2d");
const vuBars = [...document.querySelectorAll("#vu i")];
let phase = 0;
let lastDraw = 0;
function draw(now = 0) {
  requestAnimationFrame(draw);
  karaokeTick();                                   // lyrics stay at full frame rate
  // visualizer: 30 fps while playing, 8 fps idle, nothing while hidden or covered by the niconico video
  if (document.hidden || !$("#nicoWrap").hidden) return;
  if (now - lastDraw < (S.playing ? 33 : 125)) return;
  lastDraw = now;
  const dpr = Math.min(devicePixelRatio || 1, 1.5), w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (!w || !h) return;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  cx.clearRect(0, 0, w, h);
  const N = 96, cxp = w / 2, cyp = h / 2, R = Math.min(w, h) * 0.3;
  const vals = new Array(N).fill(0);
  if (analyser && S.cur && S.cur.source === "piapro" && !audio.paused) {
    analyser.getByteFrequencyData(freq);
    for (let i = 0; i < N; i++) { const idx = Math.floor(Math.pow(i / N, 1.6) * (freq.length * 0.75)); vals[i] = freq[idx] / 255; }
  } else {
    phase += S.playing ? 0.1 : 0.05;
    for (let i = 0; i < N; i++) vals[i] = (S.playing ? 0.35 : 0.12) * (0.5 + 0.5 * Math.sin(phase + i * 0.35) * Math.sin(phase * 0.7 + i * 0.13));
  }
  if (!draw.grad || draw.gw !== w) {
    draw.grad = cx.createLinearGradient(0, 0, w, h); draw.gw = w;
    draw.grad.addColorStop(0, "#39e5d0"); draw.grad.addColorStop(0.55, "#8b7bff"); draw.grad.addColorStop(1, "#ff4fa3");
  }
  cx.lineCap = "round"; cx.strokeStyle = draw.grad;
  const lw = Math.max(2, ((Math.PI * 2 * R) / N) * 0.5);
  // two passes instead of shadowBlur (which was the main CPU cost): soft wide glow, then the crisp bar
  for (const [width, alpha] of [[lw * 2.6, 0.18], [lw, 1]]) {
    cx.lineWidth = width;
    for (let i = 0; i < N; i++) {
      const v = vals[i], a = (i / N) * Math.PI * 2 - Math.PI / 2, len = R * 0.08 + v * R * 0.85;
      const x1 = cxp + Math.cos(a) * (R + 4 * dpr), y1 = cyp + Math.sin(a) * (R + 4 * dpr);
      cx.globalAlpha = alpha * (0.35 + v * 0.65);
      cx.beginPath(); cx.moveTo(x1, y1); cx.lineTo(x1 + Math.cos(a) * len, y1 + Math.sin(a) * len); cx.stroke();
    }
  }
  cx.globalAlpha = 1;
  const level = vals.slice(4, 40).reduce((a, b) => a + b, 0) / 36;
  vuBars.forEach((b, i) => { b.style.height = `${Math.min(100, 15 + (vals[i * 7 + 3] || level) * 95)}%`; });
}

/* ======================= collector ======================= */
let pollT = null, wasRunning = false;
async function pollStatus() {
  const st = await api("/api/status").catch(() => null);
  if (!st) return;
  const btn = $("#collectBtn");
  btn.classList.toggle("busy", st.running);
  btn.querySelector(".lbl").textContent = st.running ? `収集中… +${st.new}` : "新着を集める";
  $("#collectMsg").textContent = st.message || "—";
  $("#collectLog").textContent = (st.log || []).slice().reverse().join("\n");
  if (st.running) {
    if (st.new && st.new !== pollStatus.lastNew) { pollStatus.lastNew = st.new; loadStats(); if (S.view === "fresh" || S.view === "all") loadTracks(); }
  }
  if (wasRunning && !st.running) { await loadStats(); await loadTracks(); toast(st.new ? `✦ 新着 ${st.new} 曲を追加しました` : "新着はありませんでした"); }
  wasRunning = st.running;
  clearTimeout(pollT); pollT = setTimeout(pollStatus, st.running ? 1500 : 8000);
}
$("#collectBtn").addEventListener("click", async () => {
  const r = await post("/api/collect");
  toast(r.started ? "バックグラウンドで収集を開始しました" : "すでに収集中です");
  pollStatus();
});

/* ======================= remote search ======================= */
function syncRemote() {
  $("#remote").hidden = !S.q;
  $("#remoteQ").textContent = S.q;
}
$("#remoteBtn").addEventListener("click", async () => {
  const b = $("#remoteBtn"); if (!S.q) return;
  b.disabled = true; const q = S.q;
  try {
    const r = await post("/api/search_remote", { q });
    if (r.error) throw new Error(r.error);
    toast(r.found ? `「${q}」のオケ ${r.found} 本（新しく ${r.new} 本追加）` : `「${q}」のオケは見つかりませんでした`);
    if (S.view !== "all" && S.view !== "niconico") document.querySelector('#nav button[data-view="all"]').click();
    await loadStats(); await loadTracks();
  } catch (e) { toast("検索に失敗しました: " + e.message); }
  b.disabled = false;
});

/* ======================= karaoke / lyrics ======================= */
const K = { expanded: false, data: null, lines: [], idx: -2, forId: null };
function parseLRC(txt) {
  const out = [];
  for (const raw of txt.split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    if (!tags.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of tags) out.push({ t: +m[1] * 60 + parseFloat(m[2].replace(":", ".")), text });
  }
  return out.sort((a, b) => a.t - b.t);
}
function toggleKaraoke(force) {
  // lyrics always show in the right panel; this moves them over the list, bigger
  K.expanded = force === undefined ? !K.expanded : force;
  if (isSing()) K.expanded = false;   // sing mode keeps the lyrics docked in .stage
  const el = $("#karaoke");
  if (K.expanded) $(".main").appendChild(el); else $(".stage").appendChild(el);
  el.classList.toggle("expanded", K.expanded);
  $("#lyrBtn").classList.toggle("on", K.expanded);
  $("#lyrBtn").textContent = K.expanded ? "🎤 歌詞を戻す" : "🎤 歌詞を大きく";
  $("#kExpand").textContent = K.expanded ? "✕" : "⤢";
  K.idx = -2;
}
$("#lyrBtn").onclick = () => toggleKaraoke();
$("#kExpand").onclick = () => toggleKaraoke();

async function loadLyrics(t, refresh) {
  K.forId = t.id; K.data = { status: "loading" }; K.lines = []; renderLyrics();
  const d = await api(`/api/lyrics/${encodeURIComponent(t.id)}${refresh ? "?refresh=1" : ""}`).catch(() => ({ status: "error" }));
  if (!S.cur || S.cur.id !== t.id) return;
  setLyrics(d);
}
function setLyrics(d) {
  K.data = d; K.lines = d.synced ? parseLRC(d.synced) : []; K.idx = -2; renderLyrics();
}
function renderLyrics() {
  const d = K.data || {}, t = S.cur, body = $("#kBody");
  $("#kSrc").textContent = K.expanded && t ? `LYRICS ・ ${t.title}` : "LYRICS";
  $("#kMatch").textContent =
    d.status === "loading" ? "歌詞を探しています…" :
    (d.provider || "").startsWith("lrclib") ? `LRCLIB: ${d.match_title} / ${d.match_artist}${K.lines.length ? "（時間同期）" : "（同期なし）"}` :
    d.provider === "manual" ? "手入力の歌詞" : t ? `「${(d.guess || {}).track || t.title}」の歌詞は見つかりませんでした` : "曲を再生すると歌詞が出ます";
  $("#kOff").textContent = `${(d.offset_sec || 0) >= 0 ? "+" : ""}${(d.offset_sec || 0).toFixed(1)}s`;
  if (K.lines.length) {
    body.innerHTML = `<div class="k-lines" id="kLines">${K.lines.map((l, i) =>
      `<div class="k-line ${l.text ? "" : "gap"}" data-i="${i}"><span class="fill">${esc(l.text || "♪")}</span></div>`).join("")}</div>`;
  } else if (d.plain) {
    body.innerHTML = `<div class="k-plain">${esc(d.plain)}</div>`;
  } else {
    const nico = t && t.source === "niconico" && /ニコカラ|字幕/.test(t.title);
    body.innerHTML = `<div class="k-empty"><div class="big">🎤</div>${
      d.status === "loading" ? "歌詞を探しています…" :
      `<div>${t ? "この曲の歌詞はまだありません。" : ""}${nico ? "<br>ニコカラ動画は右の映像に歌詞が入っています。" : ""}</div>
       ${t ? `<div><button class="ghost" onclick="openPicker()">別の歌詞を探す</button> <button class="ghost" onclick="openEditor()">歌詞を貼り付け</button></div>` : ""}`}</div>`;
  }
}
function karaokeTick() {
  if (!K.lines.length) return;
  const t = curTime() - (S.audioLatency || 0) + ((K.data && K.data.offset_sec) || 0);
  let i = -1;
  for (let k = 0; k < K.lines.length; k++) { if (K.lines[k].t <= t) i = k; else break; }
  const box = $("#kLines"); if (!box) return;
  if (i !== K.idx) {
    K.idx = i;
    if (i >= 0) sendState();
    box.querySelectorAll(".k-line").forEach((el, k) => { el.className = "k-line" + (K.lines[k].text ? "" : " gap") + (k < i ? " past" : k === i ? " now" : k === i + 1 ? " next" : ""); });
    const el = box.children[Math.max(0, i)];
    if (el) box.style.transform = `translateY(${$("#kBody").clientHeight / 2 - el.offsetTop - el.offsetHeight / 2}px)`;
  }
  if (i >= 0) {
    const cur = K.lines[i], nxt = K.lines[i + 1];
    const span = nxt ? Math.max(0.5, Math.min(nxt.t - cur.t, 12)) : 5;
    const p = Math.max(0, Math.min(1, (t - cur.t) / (span * 0.92)));
    const f = box.children[i] && box.children[i].firstChild; if (f) f.style.setProperty("--k", `${(p * 100).toFixed(1)}%`);
  }
}
async function shiftOffset(dv) {
  if (!S.cur || !K.data || !K.data.status || K.data.status === "missing") return;
  const off = Math.round(((K.data.offset_sec || 0) + dv) * 10) / 10;
  K.data.offset_sec = off; K.idx = -2; renderLyrics();
  post(`/api/lyrics/${encodeURIComponent(S.cur.id)}`, { offset: off });
  toast(`歌詞のタイミング ${off >= 0 ? "+" : ""}${off.toFixed(1)}s`);
}
$("#kEarlier").onclick = () => shiftOffset(0.5);   // show lines earlier
$("#kLater").onclick = () => shiftOffset(-0.5);
async function openPicker() {
  if (!S.cur) return;
  $("#kEditor").hidden = true; $("#kPanel").hidden = false; $("#kModal").hidden = false;
  const g = (K.data && K.data.guess) || {};
  if (!$("#kQuery").value || K.pickFor !== S.cur.id) $("#kQuery").value = `${g.track || ""} ${g.artist || ""}`.trim();
  K.pickFor = S.cur.id; searchCands();
}
async function searchCands() {
  const ul = $("#kCands"); ul.innerHTML = `<li>検索中…</li>`;
  const cs = await api(`/api/lyrics/${encodeURIComponent(S.cur.id)}/candidates?q=${encodeURIComponent($("#kQuery").value)}`).catch(() => []);
  if (!Array.isArray(cs) || !cs.length) { ul.innerHTML = `<li>見つかりませんでした。曲名だけで試してみてください。</li>`; return; }
  ul.innerHTML = cs.map((c) => `<li data-id="${c.id}"><span>${esc(c.track)} <span style="color:var(--mute)">/ ${esc(c.artist)}</span></span>
    <span class="tag ${c.synced ? "s" : ""}">${c.synced ? "同期" : c.instrumental ? "インスト" : "テキスト"}</span><small>${fmt(c.duration)}</small></li>`).join("");
}
$("#kPick").onclick = openPicker;
$("#kSearch").onclick = searchCands;
$("#kQuery").addEventListener("keydown", (e) => { if (e.key === "Enter") searchCands(); e.stopPropagation(); });
function closeKModal() { $("#kModal").hidden = true; $("#kPanel").hidden = true; $("#kEditor").hidden = true; }
$("#kPanelClose").onclick = closeKModal;
$("#kModal").addEventListener("click", (e) => { if (e.target.id === "kModal") closeKModal(); });
$("#kCands").addEventListener("click", async (e) => {
  const li = e.target.closest("li[data-id]"); if (!li || !S.cur) return;
  const d = await post(`/api/lyrics/${encodeURIComponent(S.cur.id)}`, { lrclib_id: +li.dataset.id });
  if (d.error) return toast("取得に失敗しました");
  closeKModal(); setLyrics(d); toast("歌詞を切り替えました");
});
function openEditor() {
  if (!S.cur) return;
  $("#kPanel").hidden = true; $("#kEditor").hidden = false; $("#kModal").hidden = false;
  $("#kText").value = (K.data && (K.data.synced || K.data.plain)) || "";
}
$("#kEdit").onclick = openEditor;
$("#kEditorClose").onclick = closeKModal;
$("#kText").addEventListener("keydown", (e) => e.stopPropagation());
$("#kSave").onclick = async () => {
  const d = await post(`/api/lyrics/${encodeURIComponent(S.cur.id)}`, { text: $("#kText").value });
  closeKModal(); setLyrics(d); toast("歌詞を保存しました");
};

/* ======================= settings ======================= */
async function openSettings() {
  const s = await api("/api/settings");
  $("#ytKey").value = ""; $("#ytKey").placeholder = s.youtube_key_set ? `設定済み (${s.youtube_key_hint}) — 変更する場合のみ入力` : "未設定";
  $("#ytInfo").textContent = `有名曲 ${s.songs} 曲 ・ YouTube 再生数取得済み ${s.songs_with_youtube} 曲`;
  $("#settings").hidden = false;
}
$("#settingsBtn").onclick = openSettings;
$("#pitchEngine").value = PITCH.engine;
$("#pitchEngine").addEventListener("change", (e) => { setPitchEngine(e.target.value); toast(e.target.value === "hq" ? "キー変更: 高音質モード" : "キー変更: 軽量モード"); });
$("#settingsCancel").onclick = () => ($("#settings").hidden = true);
$("#ytKey").addEventListener("keydown", (e) => e.stopPropagation());
$("#settingsSave").onclick = async () => {
  const v = $("#ytKey").value.trim();
  if (v) await post("/api/settings", { youtube_api_key: v });
  $("#settings").hidden = true;
  toast(v ? "保存しました。次の収集から YouTube 再生数を取得します" : "変更はありません");
};

/* ======================= reservations (server queue) ======================= */
// see docs/two-window-protocol.md — the queue lives on the server; /api/queue may be missing (404) on old servers
const RQ = { items: [], now: null };
function applyQueue(r) {
  if (!r || r.error || !Array.isArray(r.items)) return;
  RQ.items = r.items.filter((x) => x && x.track); RQ.now = r.now || null;
  renderReservations();
}
async function refreshQueue() { applyQueue(await api("/api/queue").catch(() => null)); }
const isIdle = () => !S.cur || !!S.ended;
function maybeAutoStart() { if (isIdle() && RQ.items.length && !next.busy) next(false); }
function renderReservations() {
  const n = RQ.items.length, c = $("#denCount");
  c.hidden = !n; c.textContent = n;
  const li = (x, i) => `<li><i>${i + 1}</i><span>${esc(x.track.title)}</span><small>${esc(x.track.artist || "")}</small></li>`;
  $("#singIdleList").innerHTML = RQ.items.slice(0, 5).map(li).join("");
  $("#singNext").innerHTML = `<b>次の予約</b>` + RQ.items.slice(0, 3).map((x, i) =>
    `<span><i>${i + 1}</i>${esc(x.track.title)}${x.track.artist ? `<small>${esc(x.track.artist)}</small>` : ""}</span>`).join("");
  renderSing();
}
async function reserveTrack(t, top = false) {
  if (!t) return;
  const r = await post("/api/queue", { track_id: t.id, top: !!top }).catch(() => null);
  if (!r || r.error || !Array.isArray(r.items)) return toast("予約できませんでした（サーバが予約に未対応です）");
  applyQueue(r);   // the server tells everyone else (queue-changed)
  toast(`${top ? "割り込み予約" : "予約"}しました（${RQ.items.length}曲待ち）`);
  maybeAutoStart();
}
function reserveHovered(top) {
  const t = hoverId && S.tracks.find((x) => x.id === hoverId);
  if (t) reserveTrack(t, top); else toast("予約したい曲の行にマウスを乗せて Q（Shift+Q で割り込み）");
}
// "play-now" from デンモク: play immediately without touching the reservation list
async function playNow(id) {
  let t = [...S.tracks, ...S.queue].find((x) => x.id === id);
  if (!t) { const all = await api("/api/tracks?view=all&sort=new").catch(() => []); t = Array.isArray(all) && all.find((x) => x.id === id); }
  if (t) playTrack(t, null); else toast("曲が見つかりませんでした");
}
// stop and go back to the idle screen (sing mode, nothing reserved)
function stopPlayback() {
  teardown();
  S.cur = null; S.rid = null; S.ended = false; setPos(0); S.dur = 0; S.key = 0; S.audioLatency = 0;
  setPlaying(false); renderKey(); updateTime(); markPlayingRow();
  $("#npSrc").textContent = "STANDBY"; $("#npTitle").textContent = "曲を選んでください"; $("#npArtist").textContent = "—";
  $("#artImg").classList.remove("show"); $("#barArt").removeAttribute("src"); $("#barTitle").textContent = "—"; $("#barArtist").textContent = "";
  document.title = "2MIX STAGE";
  K.forId = null; K.data = null; K.lines = []; K.idx = -2; renderLyrics();
  renderSing(); sendState();
}

/* ======================= remote control: hub (docs/mobile-remote.md) ======================= */
// The server is the hub: デンモク windows / phones / tablets POST commands, we get them over SSE,
// and we POST our state so every デンモク can show it.
const HUBP = { last: 0, t: null, es: null, retry: null, opened: false };
function sendState() {
  if (!document.body) return;
  const wait = 250 - (Date.now() - HUBP.last);   // at most 4 per second
  if (wait > 0) { if (!HUBP.t) HUBP.t = setTimeout(() => { HUBP.t = null; sendState(); }, wait); return; }
  HUBP.last = Date.now();
  const c = S.cur ? { ...S.cur } : null; if (c) delete c._res;
  const line = K.lines.length && K.idx >= 0 && K.lines[K.idx] ? K.lines[K.idx].text || "" : "";
  const st = { type: "state", cur: c, rid: S.rid ?? null, playing: !!S.playing, pos: curTime(), dur: S.dur || 0,
    key: S.key || 0, vol: S.vol, line, mode: isSing() ? "sing" : "normal" };
  fetch("/api/remote/state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(st) }).catch(() => {});
}
function onStageMessage(m) {
  if (!m) return;
  if (m.type === "hello" || (m.type === "cmd" && m.cmd === "hello")) return sendState();
  if (m.type === "queue-changed") { if (m.src === CLIENT) return; return refreshQueue().then(maybeAutoStart); }
  if (m.type !== "cmd") return;
  const v = Number(m.value);
  switch (m.cmd) {
    case "toggle": return togglePlay();
    case "skip": return next(false);
    case "restart": return seekTo(0);
    case "seek": if (isFinite(v)) seekTo(Math.max(0, v)); return;
    case "key": if (isFinite(v)) setKey(Math.max(-12, Math.min(12, Math.round(v)))); return;
    case "vol": if (isFinite(v)) setVol(Math.max(0, Math.min(1, v))); return;
    case "lyrics-offset": if (isFinite(v) && v) shiftOffset(Math.max(-5, Math.min(5, v))); return;
    case "play-now": if (m.track_id) playNow(String(m.track_id)); return;
  }
}
function connectHub() {
  clearTimeout(HUBP.retry);
  if (!("EventSource" in window)) return;
  const es = HUBP.es = new EventSource("/api/remote/events?role=player");
  es.onopen = () => {
    sendState();
    if (HUBP.opened) refreshQueue().then(maybeAutoStart);   // reconnected: catch up on anything missed
    HUBP.opened = true;
  };
  es.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } onStageMessage(m); };
  es.onerror = () => { if (es.readyState === 2) { es.close(); HUBP.retry = setTimeout(connectHub, 3000); } };
}
connectHub();
// heartbeat: every second while playing, every 2 s otherwise (デンモク shows "connected" while states are fresh)
setInterval(() => { if (S.playing || Date.now() - HUBP.last >= 2000) sendState(); }, 1000);

/* ======================= sing mode (歌うモード) ======================= */
// CSS-only re-layout (body.sing) — the niconico iframe is never moved, so the video keeps playing.
const SING = { locked: new URLSearchParams(location.search).get("mode") === "sing" };   // ?mode=sing = dedicated sing window
const isSing = () => document.body.classList.contains("sing");
function toggleSingMode(force) {
  const on = force === undefined ? !isSing() : !!force;
  if (on) toggleKaraoke(false);
  document.body.classList.toggle("sing", on);
  $("#singBtn").classList.toggle("on", on);
  K.idx = -2;   // re-centre the lyric lines for the new size
  if (on) { refreshQueue(); showSingCtl(); } else { clearTimeout(ctlT); document.body.classList.remove("ctl"); }
  renderSing(); sendState();
  return on;
}
const enterSingMode = () => toggleSingMode(true);
const leaveSingMode = () => toggleSingMode(false);
function singHint() { showSingCtl(); toast("通常モードへはメニュー「表示 › 通常モード」(⌘⇧K)"); }
function renderSing() {
  const idle = isIdle();
  $("#singIdle").hidden = !(isSing() && idle);
  $("#singNext").hidden = idle || !RQ.items.length;
}
let ctlT;
function showSingCtl() {
  if (!isSing()) return;
  document.body.classList.add("ctl"); clearTimeout(ctlT);
  ctlT = setTimeout(function hide() {
    if ($("#singCtl").matches(":hover")) { ctlT = setTimeout(hide, 1000); return; }
    document.body.classList.remove("ctl");
  }, 3000);
}
document.addEventListener("mousemove", showSingCtl);
document.addEventListener("mousedown", showSingCtl);
$("#singBtn").onclick = () => toggleSingMode(true);
$("#sExit").onclick = () => toggleSingMode(false);
$("#sPlay").onclick = togglePlay;
$("#sSkip").onclick = () => next(false);
$("#sKeyDown").onclick = () => setKey(S.key - 1);
$("#sKeyUp").onclick = () => setKey(S.key + 1);
$("#sKeyVal").ondblclick = () => setKey(0);
function openDenmoku() { window.open("/denmoku.html", "denmoku", "width=520,height=900"); }
$("#denBtn").onclick = openDenmoku;
$("#sDen").onclick = openDenmoku;

/* ======================= phone / tablet pairing (docs/mobile-remote.md §2) ======================= */
// Electron menu 表示 › スマホ・タブレットでデンモク… calls openRemotePairing().
const PAIR = { info: null, busy: false };
async function openRemotePairing() {
  $("#pairing").hidden = false;
  await loadRemoteInfo();
}
function closeRemotePairing() { $("#pairing").hidden = true; }
async function loadRemoteInfo() {
  const r = await api("/api/remote/info").catch(() => null);
  renderRemoteInfo(r);
}
async function saveRemote(body) {
  if (PAIR.busy) return; PAIR.busy = true;
  $("#pairing").classList.add("busy");
  try { renderRemoteInfo(await post("/api/remote/settings", body)); }
  catch { renderRemoteInfo(null); }
  finally { PAIR.busy = false; $("#pairing").classList.remove("busy"); }
}
function renderRemoteInfo(r) {
  PAIR.info = r;
  const err = $("#pairErr");
  if (!r || !("enabled" in r)) {
    err.hidden = false; err.textContent = (r && r.error) || "サーバーに接続できませんでした";
    return;
  }
  const on = !!r.enabled, urls = r.urls || [];
  $("#pairOn").checked = on;
  $("#pairing").classList.toggle("on", on && !!urls.length);
  if (document.activeElement !== $("#pairPort")) $("#pairPort").value = r.port || 8766;
  err.hidden = !r.error; err.textContent = r.error || "";
  const qr = $("#pairQr");
  if (on && urls.length && typeof qrcode === "function") {
    const q = qrcode(0, "M"); q.addData(urls[0]); q.make();
    qr.innerHTML = q.createSvgTag({ cellSize: 4, margin: 3, scalable: true, alt: "デンモクを開く QR コード" });
  } else {
    qr.innerHTML = `<span>${on ? (r.error ? "接続を開始できませんでした" : "このパソコンの LAN アドレスが見つかりません。Wi-Fi に接続してください") : "LAN 接続はオフです<br><small>上のスイッチを入れると QR コードが出ます</small>"}</span>`;
  }
  $("#pairUrls").innerHTML = on && urls.length
    ? `<div class="pair-urls-h">ブラウザで直接開く場合のアドレス（クリックでコピー）</div>` +
      urls.map((u, i) => `<button class="pair-url${i ? "" : " first"}" data-url="${esc(u)}" title="クリックでコピー">${esc(u)}</button>`).join("")
    : "";
  $("#pairReq").checked = !!r.require_code;
  $("#pairReq").disabled = !on;
  $("#pairRegen").hidden = !r.require_code;
  $("#pairRegen").disabled = !on;
}
$("#pairBtn").onclick = openRemotePairing;
$("#sPair").onclick = openRemotePairing;
$("#pairClose").onclick = closeRemotePairing;
$("#pairing").addEventListener("click", (e) => {
  if (e.target === $("#pairing")) return closeRemotePairing();
  const b = e.target.closest(".pair-url"); if (!b) return;
  const done = () => toast("アドレスをコピーしました");
  if (navigator.clipboard) navigator.clipboard.writeText(b.dataset.url).then(done, () => toast(b.dataset.url));
});
$("#pairOn").addEventListener("change", (e) => saveRemote({ enabled: e.target.checked }));
$("#pairReq").addEventListener("change", (e) => {
  const on = e.target.checked;
  if (on && !confirm("接続コードを必須にしますか？\nつながっているスマホ・タブレットは、新しい QR コードを読み取り直す必要があります（ホーム画面のアイコンも追加し直し）。")) { e.target.checked = false; return; }
  saveRemote({ require_code: on });
});
$("#pairRegen").onclick = () => {
  if (confirm("接続コードを作り直しますか？\n今つながっているスマホ・タブレットは、新しい QR コードを読み取り直す必要があります。")) {
    saveRemote({ regenerate: true }).then(() => toast("新しいコードを作りました"));
  }
};
$("#pairPort").addEventListener("change", (e) => {
  const p = Number(e.target.value);
  if (!(p >= 1024 && p <= 65535)) { toast("ポート番号は 1024〜65535"); e.target.value = (PAIR.info && PAIR.info.port) || 8766; return; }
  saveRemote({ port: p });
});
$("#pairPort").addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") e.target.blur(); });
document.addEventListener("keydown", (e) => {   // capture: Esc closes the dialog before other shortcuts see it
  if (e.key === "Escape" && !$("#pairing").hidden) { e.stopImmediatePropagation(); e.preventDefault(); closeRemotePairing(); }
}, true);
// the LAN address can change (Wi-Fi switch) while the dialog stays open
setInterval(() => { if (!$("#pairing").hidden && !PAIR.busy && document.activeElement !== $("#pairPort")) loadRemoteInfo(); }, 10000);

/* ======================= resizable panes ======================= */
const PANE = { side: [180, 420, 240], stage: [300, 900, 380] };   // min, max, default (px)
const MAIN_MIN = 360;
const paneW = { side: PANE.side[2], stage: PANE.stage[2] };
try { Object.assign(paneW, JSON.parse(localStorage.getItem("2mix.panes") || "{}")); } catch {}
function applyPanes(save) {
  const room = innerWidth - MAIN_MIN;
  for (const k of ["side", "stage"]) paneW[k] = Math.round(Math.max(PANE[k][0], Math.min(PANE[k][1], +paneW[k] || PANE[k][2])));
  if (paneW.side + paneW.stage > room) paneW.stage = Math.max(PANE.stage[0], room - paneW.side);
  if (paneW.side + paneW.stage > room) paneW.side = Math.max(PANE.side[0], room - paneW.stage);
  const app = $(".app");
  app.style.setProperty("--side-w", `${paneW.side}px`);
  app.style.setProperty("--stage-w", `${paneW.stage}px`);
  K.idx = -2;   // lyric lines re-centre at the new width
  if (save) try { localStorage.setItem("2mix.panes", JSON.stringify(paneW)); } catch {}
}
document.querySelectorAll(".split").forEach((h) => {
  const pane = h.dataset.pane;
  h.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); h.setPointerCapture(e.pointerId);
    const x0 = e.clientX, w0 = paneW[pane];
    h.classList.add("drag"); document.body.classList.add("resizing");
    const move = (ev) => { paneW[pane] = w0 + (pane === "side" ? ev.clientX - x0 : x0 - ev.clientX); applyPanes(false); };
    const up = () => {
      h.classList.remove("drag"); document.body.classList.remove("resizing");
      h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up);
      applyPanes(true);
    };
    h.addEventListener("pointermove", move); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
  });
  h.addEventListener("dblclick", () => { paneW[pane] = PANE[pane][2]; applyPanes(true); });
});
addEventListener("resize", () => applyPanes(false));

/* ======================= boot ======================= */
S.key = 0; renderKey(); applyPanes(false);
if (SING.locked) { document.body.classList.add("sing-locked"); toggleSingMode(true); }
setVol(S.vol); syncModeButtons(); renderLyrics(); draw();
loadStats(); loadTracks(); pollStatus();
refreshQueue().then(() => { if (SING.locked) maybeAutoStart(); });
