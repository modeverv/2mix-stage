/* 2MIX STAGE デンモク — connect screen of the native shell (Capacitor, no bundler).
 * Flow: QR scan / manual entry -> GET http://<ip>:<port>/api/remote/ping (token header, native HTTP, short timeout)
 *       -> remember the server -> window.location.href = http://<ip>:<port>/denmoku.html?k=<token>
 * Getting back here: iOS left-edge swipe (WKWebView back gesture, enabled natively), Android back button/gesture
 * (@capacitor/app goes back in WebView history). Coming back never auto-connects again. See docs/mobile-remote.md §5. */
(() => {
  'use strict';
  const DEFAULT_PORT = 8766;
  const PING_TIMEOUT = 4000;
  const AUTO_SECONDS = 3;
  const K_LAST = 'k2.lastServer', K_AUTO = 'k2.autoConnect', K_LEFT = 'k2.leftForDenmoku';

  const cap = window.capacitorExports || null;
  const Capacitor = window.Capacitor || (cap && cap.Capacitor) || { isNativePlatform: () => false, getPlatform: () => 'web' };
  const native = Capacitor.isNativePlatform && Capacitor.isNativePlatform();
  const platform = Capacitor.getPlatform ? Capacitor.getPlatform() : 'web';
  const reg = (name) => (cap && cap.registerPlugin ? cap.registerPlugin(name) : null);
  const Preferences = native ? reg('Preferences') : null;
  const Scanner = native ? reg('CapacitorBarcodeScanner') : null;
  const Http = native && cap ? cap.CapacitorHttp : null;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- storage (Preferences on device, localStorage in a browser) ----------
  const store = {
    async get(k) {
      try { if (Preferences) return (await Preferences.get({ key: k })).value; } catch (e) { /* fall through */ }
      try { return localStorage.getItem(k); } catch (e) { return null; }
    },
    async set(k, v) {
      try { if (Preferences) { await Preferences.set({ key: k, value: v }); return; } } catch (e) { /* fall through */ }
      try { localStorage.setItem(k, v); } catch (e) { /* ignore */ }
    },
  };
  const ses = {
    get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    del(k) { try { sessionStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  // ---------- parsing ----------
  /** "192.168.1.23", "192.168.1.23:8766", "http://192.168.1.23:8766/denmoku.html?k=..." -> {host, port, token?} */
  function parseAddress(text) {
    let s = String(text || '').trim();
    if (!s) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
    let u;
    try { u = new URL(s); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (!host || /\s/.test(host)) return null;
    // URL drops a default port (":80"), so read an explicit port from the text itself
    const pm = s.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(?:\[[^\]]*\]|[^/?#:]*):(\d+)/i);
    const port = pm ? Number(pm[1]) : DEFAULT_PORT;
    if (!(port > 0 && port < 65536)) return null;
    const token = u.searchParams.get('k') || '';
    return { host, port, token };
  }
  const hostPort = (srv) => (srv.host.includes(':') ? `[${srv.host}]` : srv.host) + ':' + srv.port;
  const baseUrl = (srv) => 'http://' + hostPort(srv);
  const denmokuUrl = (srv) => baseUrl(srv) + '/denmoku.html?k=' + encodeURIComponent(srv.token);

  // ---------- ping ----------
  class PingError extends Error { constructor(kind, detail) { super(kind); this.kind = kind; this.detail = detail || ''; } }

  async function ping(srv, signal) {
    const url = baseUrl(srv) + '/api/remote/ping';
    const headers = { 'X-K2-Token': srv.token, Accept: 'application/json' };
    let status, data;
    try {
      if (Http) {
        // native HTTP: no CORS, honours ATS / network-security-config; run against a JS-side timeout too
        const req = Http.get({ url, headers, connectTimeout: PING_TIMEOUT, readTimeout: PING_TIMEOUT, responseType: 'text' });
        const res = await Promise.race([req, new Promise((_, rej) => setTimeout(() => rej(new PingError('timeout')), PING_TIMEOUT + 500))]);
        status = res.status; data = res.data;
      } else {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), PING_TIMEOUT);
        signal && signal.addEventListener('abort', () => ctl.abort());
        try {
          const res = await fetch(url, { headers, signal: ctl.signal, cache: 'no-store' });
          status = res.status; data = await res.text();
        } finally { clearTimeout(t); }
      }
    } catch (e) {
      if (e instanceof PingError) throw e;
      throw new PingError(e && e.name === 'AbortError' ? 'timeout' : 'network', e && (e.message || e.errorMessage));
    }
    if (signal && signal.aborted) throw new PingError('cancelled');
    if (status === 401 || status === 403) throw new PingError('token');
    if (status === 404) throw new PingError('old');
    if (status < 200 || status >= 300) throw new PingError('http', 'HTTP ' + status);
    let j = data;
    if (typeof j === 'string') { try { j = JSON.parse(j); } catch (e) { j = null; } }
    if (!j || j.ok !== true) throw new PingError('notk2');
    return j;
  }

  // ---------- UI ----------
  let lastServer = null;
  let current = null;      // server being connected
  let attempt = 0;         // bumps to cancel an in-flight connect
  let autoTimer = null;

  function showSheet(which) {
    $('sheet').hidden = !which;
    $('busy').hidden = which !== 'busy';
    $('err').hidden = which !== 'err';
  }

  const HINTS = {
    lan: ['スマホ・タブレットとパソコンが<b>同じ Wi-Fi</b> につながっていますか？<small>ゲスト用 Wi-Fi やモバイル通信では接続できません</small>'],
    on: ['デスクトップの 2MIX STAGE で「<b>スマホ・タブレットで操作</b>」が <b>ON</b> になっていますか？'],
    addr: ['アドレスとポート番号（ふつうは <b>8766</b>）を確かめてください<small>パソコンの IP アドレスが変わったときは QR コードを読み取り直してください</small>'],
    ios: ['iPhone / iPad の「設定 › プライバシーとセキュリティ › <b>ローカルネットワーク</b>」でこのアプリを許可してください'],
    fw: ['パソコンのファイアウォールが 2MIX STAGE の通信をブロックしていないか確認してください'],
    rescan: ['デスクトップに表示されている <b>QR コードをもう一度読み取って</b>ください<small>接続コードを再発行すると、前のコードは使えなくなります</small>'],
    update: ['デスクトップの 2MIX STAGE を<b>最新版に更新</b>してください'],
  };

  function showError(err, srv) {
    const where = srv ? hostPort(srv) : '';
    let title, msg, hints;
    switch (err.kind) {
      case 'token':
        title = '接続コードが違います';
        msg = `${where} の 2MIX STAGE に接続を断られました。`;
        hints = [...HINTS.rescan];
        break;
      case 'old':
        title = 'デスクトップのアプリが古いようです';
        msg = `${where} は応答しましたが、スマホ接続に対応していません。`;
        hints = [...HINTS.update, ...HINTS.addr];
        break;
      case 'notk2':
      case 'http':
        title = '2MIX STAGE ではないようです';
        msg = `${where} から想定外の応答がありました。${err.detail ? '（' + err.detail + '）' : ''}`;
        hints = [...HINTS.addr, ...HINTS.on];
        break;
      default:
        title = '2MIX STAGE が見つかりません';
        msg = `${where} に接続できませんでした。`;
        hints = [...HINTS.lan, ...HINTS.on, ...HINTS.addr, ...(platform === 'ios' ? HINTS.ios : []), ...HINTS.fw];
    }
    $('errTitle').textContent = title;
    $('errMsg').textContent = msg;
    $('errHints').innerHTML = hints.map((h) => '<li>' + h + '</li>').join('');
    showSheet('err');
  }

  async function connect(srv) {
    stopAuto();
    current = srv;
    const my = ++attempt;
    $('busyHost').textContent = hostPort(srv);
    showSheet('busy');
    try {
      await ping(srv);
      if (my !== attempt) return;
      lastServer = { host: srv.host, port: srv.port, token: srv.token, at: Date.now() };
      await store.set(K_LAST, JSON.stringify(lastServer));
      ses.set(K_LEFT, '1');
      window.location.href = denmokuUrl(srv);
      // keep the spinner up while the WebView loads the remote page
    } catch (e) {
      if (my !== attempt) return;
      showError(e instanceof PingError ? e : new PingError('network', String(e)), srv);
    }
  }

  function renderResume() {
    $('resume').hidden = !lastServer;
    if (lastServer) $('resumeHost').textContent = hostPort(lastServer);
  }

  function startAuto() {
    let left = AUTO_SECONDS;
    const fg = $('ringFg');
    const full = 2 * Math.PI * 17;
    $('auto').hidden = false;
    $('autoSec').textContent = left;
    fg.style.transition = 'none';
    fg.style.strokeDashoffset = '0';
    requestAnimationFrame(() => { fg.style.transition = ''; fg.style.strokeDashoffset = String(full / AUTO_SECONDS); });
    autoTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) { stopAuto(); connect(lastServer); return; }
      $('autoSec').textContent = left;
      fg.style.strokeDashoffset = String((full * (AUTO_SECONDS - left + 1)) / AUTO_SECONDS);
    }, 1000);
  }
  function stopAuto() {
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = null;
    $('auto').hidden = true;
  }

  function formError(msg) {
    $('fErr').textContent = msg;
    $('fErr').hidden = !msg;
  }

  async function scan() {
    stopAuto();
    formError('');
    if (!Scanner) { formError('QR コードの読み取りはアプリ版でのみ使えます。下の欄に入力してください。'); return; }
    let text;
    try {
      const r = await Scanner.scanBarcode({
        hint: 0, // QR_CODE
        scanInstructions: 'デスクトップの 2MIX STAGE に表示された QR コードを枠に合わせてください',
        scanButton: false,
        cameraDirection: 1,
        scanOrientation: 3, // adaptive
        cancelButtonAccessibilityLabel: 'キャンセル',
      });
      text = r && r.ScanResult;
    } catch (e) {
      const m = String((e && (e.message || e.code)) || e);
      if (/cancel/i.test(m)) return; // user closed the scanner
      if (/permission|denied|authori[sz]/i.test(m)) {
        formError('カメラの使用が許可されていません。設定アプリでこのアプリのカメラを許可するか、下の欄に入力してください。');
      } else {
        formError('QR コードを読み取れませんでした。もう一度試すか、下の欄に入力してください。');
      }
      return;
    }
    if (!text) return;
    const srv = parseAddress(text);
    if (!srv || !srv.token) { formError('2MIX STAGE の QR コードではないようです。デスクトップに表示された QR コードを読み取ってください。'); return; }
    $('fHost').value = hostPort(srv);
    $('fToken').value = srv.token;
    connect(srv);
  }

  function submitManual(ev) {
    ev.preventDefault();
    stopAuto();
    const srv = parseAddress($('fHost').value);
    if (!srv) { formError('アドレスを確かめてください（例：192.168.1.23:8766）'); $('fHost').focus(); return; }
    const token = $('fToken').value.trim() || srv.token;
    if (!token) { formError('接続コードを入力してください'); $('fToken').focus(); return; }
    formError('');
    document.activeElement && document.activeElement.blur();
    connect({ host: srv.host, port: srv.port, token });
  }

  function changeTarget() {
    attempt++;
    showSheet(null);
    const f = $('fHost');
    if (current) { f.value = hostPort(current); $('fToken').value = current.token; }
    $('form').scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => f.focus(), 350);
  }

  async function init() {
    $('howBack').innerHTML = 'デンモク画面からこの画面へ戻るには：' + (
      platform === 'ios' ? '<b>画面の左端から右へスワイプ</b>' :
      platform === 'android' ? '<b>戻るボタン（戻るジェスチャー）</b>' :
      '<b>ブラウザの「戻る」</b>');

    $('bScan').addEventListener('click', scan);
    $('form').addEventListener('submit', submitManual);
    $('bResume').addEventListener('click', () => lastServer && connect(lastServer));
    $('autoCancel').addEventListener('click', stopAuto);
    $('busyCancel').addEventListener('click', () => { attempt++; try { window.stop(); } catch (e) { /* */ } showSheet(null); });
    $('errRetry').addEventListener('click', () => current && connect(current));
    $('errChange').addEventListener('click', changeTarget);
    ['fHost', 'fToken'].forEach((id) => $(id).addEventListener('input', () => formError('')));
    // any interaction cancels the auto-connect countdown
    ['fHost', 'fToken', 'optAuto'].forEach((id) => $(id).addEventListener('focus', stopAuto));

    const autoPref = await store.get(K_AUTO);
    const autoOn = autoPref !== '0';
    $('optAuto').checked = autoOn;
    $('optAuto').addEventListener('change', (e) => { stopAuto(); store.set(K_AUTO, e.target.checked ? '1' : '0'); });

    try { lastServer = JSON.parse((await store.get(K_LAST)) || 'null'); } catch (e) { lastServer = null; }
    if (lastServer && !(lastServer.host && lastServer.port && lastServer.token)) lastServer = null;
    renderResume();
    if (lastServer) { $('fHost').value = hostPort(lastServer); $('fToken').value = lastServer.token; }

    // Returning from the デンモク (back gesture / back button) -> stay here. Cold launch -> optional auto-connect.
    const navType = (performance.getEntriesByType && performance.getEntriesByType('navigation')[0] || {}).type;
    const returned = ses.get(K_LEFT) === '1' || navType === 'back_forward';
    ses.del(K_LEFT);
    if (lastServer && autoOn && !returned) startAuto();
  }

  // the page can come back from the bfcache after a back gesture: just reset the overlay
  window.addEventListener('pageshow', (e) => { if (e.persisted) { attempt++; stopAuto(); showSheet(null); } });

  init();
})();
