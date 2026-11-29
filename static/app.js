"use strict";
const $ = (s) => document.querySelector(s);
const api = (p, opt) => fetch(p, opt).then((r) => r.json());
const post = (p, body) => api(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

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
      <button class="heart ${t.favorite ? "on" : ""}" title="お気に入り">${t.favorite ? "♥" : "♡"}</button>`;
    frag.appendChild(row);
  });
  list.replaceChildren(frag);
}

$("#list").addEventListener("click", (e) => {
  const row = e.target.closest(".row"); if (!row) return;
  const idx = S.tracks.findIndex((t) => t.id === row.dataset.id);
  if (e.target.closest(".heart")) return toggleFav(S.tracks[idx]);
  playFromList(idx);
});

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
let qT; $("#q").addEventListener("input", (e) => { clearTimeout(qT); qT = setTimeout(() => { S.q = e.target.value.trim(); syncRemote(); loadTracks(); }, 200); });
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
function renderQueue() {
  const ol = $("#queue");
  const next = S.queue.slice(S.qi + 1, S.qi + 41);
  ol.innerHTML = next.map((t, k) => `<li data-k="${S.qi + 1 + k}"><span>${esc(t.title)}</span></li>`).join("") || `<li style="pointer-events:none"><span>—</span></li>`;
}
$("#queue").addEventListener("click", (e) => { const li = e.target.closest("li[data-k]"); if (li) playAt(+li.dataset.k); });
$("#clearQueue").addEventListener("click", () => { S.queue = S.cur ? [S.cur] : []; S.qi = S.cur ? 0 : -1; renderQueue(); });

function next(auto = false) {
  if (!S.queue.length) return;
  if (auto && S.repeat === "one") return playAt(S.qi);
  let i = S.qi + 1;
  if (i >= S.queue.length) { if (S.repeat === "all" || !auto) i = 0; else { setPlaying(false); return; } }
  playAt(i);
}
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
function ensureAudioGraph() {
  if (actx) return;
  actx = new (window.AudioContext || window.webkitAudioContext)();
  const src = actx.createMediaElementSource(audio);
  analyser = actx.createAnalyser(); analyser.fftSize = 512; analyser.smoothingTimeConstant = 0.82;
  src.connect(analyser); analyser.connect(actx.destination);
  freq = new Uint8Array(analyser.frequencyBinCount);
}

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

function playAt(i) {
  if (i < 0 || i >= S.queue.length) return;
  S.qi = i; S.cur = S.queue[i]; setPos(0); S.dur = S.cur.duration || 0; 
  const t = S.cur;
  // tear down previous
  audio.pause(); audio.removeAttribute("src"); audio.load();
  const wrap = $("#nicoWrap");
  if (nicoFrame) { nicoFrame.remove(); nicoFrame = null; }
  nicoHint(false);
  wrap.hidden = true;

  if (t.source === "piapro") {
    ensureAudioGraph(); actx.resume();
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
  renderNow(); renderQueue(); markPlayingRow(); updateTime();
  if (K.open) loadLyrics(t);
  if (!$("#orig").hidden) toggleOriginals(true);
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || t.source, album: "2MIX STAGE", artwork: t.thumb ? [{ src: t.thumb }] : [] });
  }
}

function togglePlay() {
  if (!S.cur) { if (S.tracks.length) playFromList(0); return; }
  if (S.cur.source === "piapro") { if (audio.paused) { actx && actx.resume(); audio.play(); } else audio.pause(); }
  else nicoSend(S.playing ? "pause" : "play");
}
function seekTo(sec) {
  if (!S.cur) return;
  if (S.cur.source === "piapro") audio.currentTime = sec;
  else nicoSend("seek", { time: sec * 1000 });
  setPos(sec); updateTime();
}
function setVol(v) {
  S.vol = v; audio.volume = v; nicoSend("volumeChange", { volume: v });
  const el = $("#vol"); el.value = Math.round(v * 100); setRange(el, v); savePrefs();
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
  $("#playBtn").textContent = p ? "❚❚" : "▶";
  $("#stageArt").classList.toggle("spinning", p && S.cur && S.cur.source === "piapro");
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
  if (e.target.matches("input:not([type=range]), select")) return;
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
  else if (k === "l") toggleKaraoke();
  else if (k === "o" && !e.metaKey) toggleOriginals();
  else if (k === "[") shiftOffset(0.5);
  else if (k === "]") shiftOffset(-0.5);
  else if (k === "escape" && K.open) toggleKaraoke(false);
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
function draw() {
  requestAnimationFrame(draw);
  karaokeTick();
  const dpr = devicePixelRatio || 1, w = cv.clientWidth * dpr, h = cv.clientHeight * dpr;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  cx.clearRect(0, 0, w, h);
  const N = 96, cxp = w / 2, cyp = h / 2, R = Math.min(w, h) * 0.26;
  let vals = new Array(N).fill(0);
  if (analyser && S.cur && S.cur.source === "piapro" && !audio.paused) {
    analyser.getByteFrequencyData(freq);
    for (let i = 0; i < N; i++) { const idx = Math.floor(Math.pow(i / N, 1.6) * (freq.length * 0.75)); vals[i] = freq[idx] / 255; }
  } else {
    phase += S.playing ? 0.05 : 0.012;
    for (let i = 0; i < N; i++) vals[i] = (S.playing ? 0.35 : 0.12) * (0.5 + 0.5 * Math.sin(phase + i * 0.35) * Math.sin(phase * 0.7 + i * 0.13));
  }
  // glow ring
  const g = cx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, "#39e5d0"); g.addColorStop(0.55, "#8b7bff"); g.addColorStop(1, "#ff4fa3");
  cx.lineCap = "round"; cx.strokeStyle = g; cx.shadowColor = "#8b7bffaa"; cx.shadowBlur = 18 * dpr;
  cx.lineWidth = Math.max(2, (w / N) * 0.9 * 0.55);
  for (let i = 0; i < N; i++) {
    const v = vals[i], a = (i / N) * Math.PI * 2 - Math.PI / 2, len = R * 0.08 + v * R * 0.95;
    const x1 = cxp + Math.cos(a) * (R + 6 * dpr), y1 = cyp + Math.sin(a) * (R + 6 * dpr);
    cx.globalAlpha = 0.35 + v * 0.65;
    cx.beginPath(); cx.moveTo(x1, y1); cx.lineTo(x1 + Math.cos(a) * len, y1 + Math.sin(a) * len); cx.stroke();
  }
  cx.globalAlpha = 1; cx.shadowBlur = 0;
  // bar VU meter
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
const K = { open: false, data: null, lines: [], idx: -2, forId: null };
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
  K.open = force === undefined ? !K.open : force;
  $("#karaoke").hidden = !K.open;
  $("#lyrBtn").classList.toggle("on", K.open);
  if (K.open && S.cur && K.forId !== S.cur.id) loadLyrics(S.cur);
  if (K.open && !S.cur) renderLyrics();
}
$("#lyrBtn").onclick = () => toggleKaraoke();
$("#kClose").onclick = () => toggleKaraoke(false);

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
  $("#kSrc").textContent = t ? `LYRICS ・ ${t.title}` : "LYRICS";
  $("#kMatch").textContent =
    d.status === "loading" ? "歌詞を探しています…" :
    d.provider === "lrclib" ? `LRCLIB: ${d.match_title} / ${d.match_artist}${K.lines.length ? "（時間同期）" : "（同期なし）"}` :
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
  if (!K.open || !K.lines.length) return;
  const t = curTime() + ((K.data && K.data.offset_sec) || 0);
  let i = -1;
  for (let k = 0; k < K.lines.length; k++) { if (K.lines[k].t <= t) i = k; else break; }
  const box = $("#kLines"); if (!box) return;
  if (i !== K.idx) {
    K.idx = i;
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
  $("#kEditor").hidden = true; $("#kPanel").hidden = false;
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
$("#kPanelClose").onclick = () => ($("#kPanel").hidden = true);
$("#kCands").addEventListener("click", async (e) => {
  const li = e.target.closest("li[data-id]"); if (!li || !S.cur) return;
  const d = await post(`/api/lyrics/${encodeURIComponent(S.cur.id)}`, { lrclib_id: +li.dataset.id });
  if (d.error) return toast("取得に失敗しました");
  $("#kPanel").hidden = true; setLyrics(d); toast("歌詞を切り替えました");
});
function openEditor() {
  if (!S.cur) return;
  $("#kPanel").hidden = true; $("#kEditor").hidden = false;
  $("#kText").value = (K.data && (K.data.synced || K.data.plain)) || "";
}
$("#kEdit").onclick = openEditor;
$("#kEditorClose").onclick = () => ($("#kEditor").hidden = true);
$("#kText").addEventListener("keydown", (e) => e.stopPropagation());
$("#kSave").onclick = async () => {
  const d = await post(`/api/lyrics/${encodeURIComponent(S.cur.id)}`, { text: $("#kText").value });
  $("#kEditor").hidden = true; setLyrics(d); toast("歌詞を保存しました");
};

/* ======================= settings ======================= */
async function openSettings() {
  const s = await api("/api/settings");
  $("#ytKey").value = ""; $("#ytKey").placeholder = s.youtube_key_set ? `設定済み (${s.youtube_key_hint}) — 変更する場合のみ入力` : "未設定";
  $("#ytInfo").textContent = `有名曲 ${s.songs} 曲 ・ YouTube 再生数取得済み ${s.songs_with_youtube} 曲`;
  $("#settings").hidden = false;
}
$("#settingsBtn").onclick = openSettings;
$("#settingsCancel").onclick = () => ($("#settings").hidden = true);
$("#ytKey").addEventListener("keydown", (e) => e.stopPropagation());
$("#settingsSave").onclick = async () => {
  const v = $("#ytKey").value.trim();
  if (v) await post("/api/settings", { youtube_api_key: v });
  $("#settings").hidden = true;
  toast(v ? "保存しました。次の収集から YouTube 再生数を取得します" : "変更はありません");
};

/* ======================= boot ======================= */
setVol(S.vol); syncModeButtons(); draw();
loadStats(); loadTracks(); pollStatus();
