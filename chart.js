/*
 * The Groovy Gufo: Gufo Lab's demo trade chart (GG-23; Sam, DECISIONS 2026-12-03 17:28 EST). ONE real trade tonight:
 * Run 1's LSCC short on Thu Dec 3, in a full-screen "page within a page" over Performance, with Back.
 *
 * Sam's chart design, part 1 (DECISIONS 2026-12-03 21:18 EST): only the trade's own lines, nothing more of the
 * strategy; the candles cascade in from the 9:30 open; the stop, entry and target appear together
 * when price reaches the entry; the trade's outcome (win, loss, scratch) then picks how the rest is drawn. A win
 * shades the area between the entry and the target. Loss and scratch renderings are Sam's next designs.
 *
 * Two ways in (GG-23):
 *   Gufo Lab: window.GufoChart.card() (the LSCC demo card) and openDemo() (Lab's sample trade rows) open the LSCC demo
 *     from POST /api/demo/trade-chart, with Lab's dev tools (Replay, the candle-size toggle, the v4/v6 toggle, the
 *     Demo tag). In Gufo (stable) both do nothing.
 *   Gufo (stable): openTrade({inviteCode, date, id, tail, symbol}) opens one of Sam's REAL Run 2 trades from POST
 *     /api/charts/trade (tail: which of Sam's accounts, as the server listed it; GG-26 phase B: two of his accounts can
 *     share a trade id) (bot-builder's bars, served by the Gufo's server to Sam's own invite code ONLY), with none of
 *     Lab's dev tools. app.js offers it only on a trade the server listed (/api/charts/list). If the server says no
 *     (403) or has no such chart (404), the chart closes again quietly and app.js drops that trade's chart link.
 *     Gufo Beta (GG-26) is Gufo here: Sam's own code gets his charts; any other code gets no chart link at all.
 *
 * The chart's data is market data on Sam's own plan, for his personal use: it is NEVER in app/ or anything published.
 * It comes from the Gufo's own server (api-server, invite-gated, no-store), is kept in memory only while the chart is
 * open, and is dropped on Back. Every value goes on screen as text or into the chart. No pivots or levels: only the
 * trade's own entry, stop and target (labelled Entry, Risk, Profit).
 */
(function () {
  'use strict';

  var CONFIG = window.GUFO_CONFIG || {};
  var LAB = CONFIG.channel === 'lab';

  // TradingView Lightweight Charts v4.2.3 (Apache-2.0; vendor/lightweight-charts.LICENSE.txt and .NOTICE.txt beside
  // it), the standalone production build, byte for byte the file in npm's lightweight-charts-4.2.3.tgz (integrity
  // sha512-5kS/2hY3wNYNzhnS8Gb+GAS07DX8GPF2YVDnd2NMC85gJVQ6RLU6YrXNgNJ6eg0AnWPwCnvaGtYmGky3HiLQEw==), identical on
  // cdn.jsdelivr.net and unpkg.com; fetched and checked 2026-12-03:
  //   sha256 c7dda807d662a95b3d257119ed315cec669e3bdf5aaece75c480a39307f23540
  // Loaded only when the chart opens (sw.js precaches it for Gufo Lab as an EXTRA, never in CORE). The licence asks
  // for the NOTICE text and a link to tradingview.com: the chart keeps TradingView's logo link (attributionLogo) and
  // the footnote carries the notice.
  var LIB_SRC = 'vendor/lightweight-charts.standalone.production.js';

  // The one demo trade (no prices here: those come from the server).
  var DEMO = { id: 'lscc-2026-12-03', symbol: 'LSCC', day: '12/03/2026', side: 'Short' };
  // Replay, the candle-size toggle, the v4/v6 toggle and the Demo tag are dev tools: Gufo Lab only (Sam, 12-03).
  var LAB_CH = (window.GUFO_CONFIG || {}).channel === 'lab';
  // Lab's dev toggle (Sam, part 4; GG-24): the same day in 1-, 2-, 3- or 5-minute bars. Remembered on this phone.
  var TF_IDS = { 1: 'lscc-2026-12-03-1m', 2: 'lscc-2026-12-03-2m', 3: 'lscc-2026-12-03-3m', 5: 'lscc-2026-12-03' };
  var TF_KEY = 'gufo.lab.chartTf';
  var tf = 2; // Sam's pick: 2-minute candles (DECISIONS 2026-12-08 20:42; 3 from 12-03 until then)
  // Gufo Lab's own key, read and written only by Gufo Lab (GG-26: the three apps share one origin, never their state).
  if (LAB_CH) {
    try {
      // Build 24: a phone that remembered 3 (the old default) starts on 2, once; a pick made after that is kept.
      if (!window.localStorage.getItem(TF_KEY + '.2m')) {
        if (window.localStorage.getItem(TF_KEY) === '3') window.localStorage.removeItem(TF_KEY);
        window.localStorage.setItem(TF_KEY + '.2m', '1');
      }
      var saved = Number(window.localStorage.getItem(TF_KEY));
      if (TF_IDS[saved]) tf = saved;
    } catch (e) { /* storage blocked: the default, 2 */ }
  }
  DEMO.id = TF_IDS[tf];

  /* ONE explicit exception to "Gufo Lab calls no server" (config.js, app.js): Lab's demo chart asks the Gufo's own
     server (config.js gufoApiBase) for /api/demo/trade-chart, with the invite code saved at Welcome. Gufo Lab still
     ignores every other API setting and route. Gufo (stable) asks the same server for /api/charts/trade, and only
     when Sam taps a trade that has a chart (never the demo). */
  var API_BASE = (function () {
    var raw = typeof CONFIG.gufoApiBase === 'string' ? CONFIG.gufoApiBase.trim().replace(/\/+$/, '') : '';
    try {
      var u = new URL(raw);
      if (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1')) return raw;
    } catch (e) { /* not an address */ }
    return '';
  })();
  var TIMEOUT = 20000;

  // The build (ATJ's cascade, as Sam asked): a fixed 2.5 s whatever the bar count, linear, bars appearing one by one
  // left to right with no fade. Under 10 bars, or with Reduce Motion on, the chart shows its final state at once.
  var BUILD_MS = 2500;
  var BUILD_DELAY = 220; // after the view's 0.3 s slide-in has mostly settled
  var LINES_FADE_MS = 360;
  var BAND_FADE_MS = 520;
  // Sam's design, part 2: hold "for like a beat or two" when price reaches the entry and again at the exit.
  var BEAT_MS = 600;
  var HOLD_MS = 2 * BEAT_MS;
  // Sam's design, part 3: a "much, much slower" build; at the entry a pause, then a slow zoom-and-scroll that
  // centres the trade (both ways), then the stop, entry and target draw in from the left to the right edge, and
  // only then do their price labels appear on the axis. Then the build carries on, in the zoomed view, to the exit.
  var BAR_MS = 160; // per bar, each candle growing over its slot (Sam, part 4: "speed it up maybe a smidge")
  var ZOOM_MS = 1800;
  var SWEEP_MS = 1500;

  // Gufo colours (styles.css :root), for the canvas.
  var C = {
    up: '#4FC3B3', down: '#EE7A43', entry: '#E9A23B', stop: '#F2667A', target: '#4FC3B3',
    text: 'rgba(255, 243, 220, 0.66)', grid: 'rgba(255, 243, 220, 0.055)', border: 'rgba(255, 243, 220, 0.12)',
    label: '#3A2A5E', cross: 'rgba(255, 243, 220, 0.4)', clear: 'rgba(0, 0, 0, 0)',
    volUp: 'rgba(79, 195, 179, 0.22)', volDown: 'rgba(238, 122, 67, 0.22)',
    win: [96, 214, 140], // the win band: a Gufo green, translucent
    loss: [242, 102, 122], // the loss band: the stop's red, translucent
    be: '#FFF3DC' // the break-even line: Gufo cream
  };
  var FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

  /* ---------- small helpers ---------- */

  function el(tag, className, text) {
    var e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'i');
    svg.setAttribute('aria-hidden', 'true');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + name);
    svg.appendChild(use);
    return svg;
  }

  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function px(n) { return n.toFixed(2); }
  function usd(n) { return (n < 0 ? '−' : n > 0 ? '+' : '') + '$' + Math.abs(n).toFixed(2); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function rgba(hex, a) {
    var v = parseInt(hex.slice(1), 16);
    return 'rgba(' + (v >> 16) + ', ' + ((v >> 8) & 255) + ', ' + (v & 255) + ', ' + a + ')';
  }
  function stillMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }

  // Exchange time: each bar's UTC time shifted to New York wall-clock time, so the chart (which labels times as
  // UTC) shows ET. Intl does the daylight-saving arithmetic.
  function etFormatter(tz) {
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: tz || 'America/New_York', hourCycle: 'h23', year: 'numeric',
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) { return null; }
  }
  function etSeconds(ms, fmt) {
    if (!fmt) return Math.floor(ms / 1000) - 5 * 3600; // no Intl time zones: Eastern Standard Time (December)
    var p = {};
    fmt.formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) / 1000;
  }
  function hhmm(sec) { var d = new Date(sec * 1000); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
  function clock(sec) {
    var d = new Date(sec * 1000);
    var h = d.getUTCHours();
    return ((h + 11) % 12 + 1) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) + (h < 12 ? ' AM' : ' PM');
  }
  function dayLabel(ymd) { // Sam: "month, day, year with slashes"
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '');
    return m ? m[2] + '/' + m[3] + '/' + m[1] : current.day;
  }

  /* ---------- which chart: Lab's demo, or one of Sam's real trades (stable) ---------- */

  var invite = '';
  // {kind: 'demo'} or {kind: 'real', date, id, symbol, day, onMissing}: what the open chart shows.
  var current = { kind: 'demo', symbol: DEMO.symbol, day: DEMO.day };

  function useDemo(opts) {
    invite = opts && typeof opts.inviteCode === 'string' ? opts.inviteCode.trim() : '';
    current = { kind: 'demo', symbol: DEMO.symbol, day: DEMO.day };
  }

  // Gufo Lab: a sample trade row opens the LSCC demo (app.js).
  function openDemo(opts) {
    if (!LAB) return;
    useDemo(opts);
    open(opts && opts.from);
  }

  // Gufo (stable): one of Sam's real trades, by the date and id the server listed it under.
  var REAL_ID = /^[A-Za-z0-9._:-]{1,128}$/;
  function openTrade(opts) {
    if (LAB || !opts || typeof opts.id !== 'string' || !REAL_ID.test(opts.id)) return false;
    if (typeof opts.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) return false;
    invite = typeof opts.inviteCode === 'string' ? opts.inviteCode.trim() : '';
    current = {
      kind: 'real', date: opts.date, id: opts.id,
      tail: typeof opts.tail === 'string' && /^[A-Za-z0-9]{4}$/.test(opts.tail) ? opts.tail : '',
      symbol: typeof opts.symbol === 'string' ? opts.symbol.slice(0, 12) : '',
      day: '', onMissing: typeof opts.onMissing === 'function' ? opts.onMissing : null
    };
    current.day = dayLabel(opts.date);
    open(opts.from);
    return true;
  }

  /* ---------- the card on Gufo Lab's Performance (app.js puts it in place) ---------- */

  function card(opts) {
    if (!LAB) return null;
    invite = opts && typeof opts.inviteCode === 'string' ? opts.inviteCode.trim() : '';
    var box = el('div', 'card perf-list tc-card');
    var head = el('div', 'perf-list-head');
    head.appendChild(el('h3', 'perf-list-title', 'Real trade (demo chart)'));
    box.appendChild(head);
    var row = el('button', 'tc-open');
    row.type = 'button';
    row.setAttribute('aria-label', DEMO.symbol + ' ' + DEMO.side.toLowerCase() + ', ' + DEMO.day + ': view the chart');
    var main = el('span', 'perf-row-main', DEMO.symbol);
    main.appendChild(el('span', 'perf-pill', DEMO.side));
    row.appendChild(main);
    var view = el('span', 'tc-open-view', 'View chart');
    view.appendChild(icon('i-chev'));
    row.appendChild(view);
    row.appendChild(el('span', 'perf-row-sub tc-open-sub', DEMO.day + ' · Run 1 paper trade · the day replayed'));
    row.addEventListener('click', function () { useDemo(opts); open(row); });
    box.appendChild(row);
    box.appendChild(el('p', 'perf-list-foot', 'Not part of the sample numbers on this screen.'));
    return box;
  }

  /* ---------- the full-screen chart view ---------- */

  var view = null; // {root, title, result, resultSub, seg: {v4, v6}, note, legend, status, host, replay}
  var chart = null;
  var series = null; // the candles
  var vol = null; // the volume
  var lines = null; // the trade's price lines: {entry, stop, target}
  var band = null; // the win band (a series primitive)
  var sweep = null; // the stop/entry/target drawing in from the left (a series primitive)
  var priceView = null; // {lo, hi}: the price axis while zoomed (null = the whole day)
  var data = null; // the server's answer, in memory only while open
  var mode = 'v4';
  var request = 0;
  var opener = null;
  var libPromise = null;

  function buildView() {
    var root = el('div', 'tc');
    root.id = 'trade-chart';
    root.hidden = true;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'tc-title');

    var top = el('div', 'tc-top');
    var topIn = el('div', 'tc-top-inner');
    var back = el('button', 'back tc-back');
    back.type = 'button';
    back.appendChild(icon('i-back'));
    back.appendChild(el('span', '', 'Back'));
    back.addEventListener('click', close);
    topIn.appendChild(back);
    if (LAB_CH) topIn.appendChild(el('span', 'tag tag--demo tc-tag', 'Demo chart'));
    top.appendChild(topIn);
    root.appendChild(top);

    var body = el('div', 'tc-body');
    var inner = el('div', 'tc-inner');
    var head = el('div', 'tc-head');
    var title = el('h2', 'tc-title', DEMO.symbol + ' · ' + DEMO.day);
    title.id = 'tc-title';
    title.tabIndex = -1;
    head.appendChild(title);
    var resultRow = el('div', 'tc-result-row');
    var result = el('p', 'tc-result', ' ');
    var resultSub = el('p', 'tc-result-sub', '');
    resultRow.appendChild(result);
    resultRow.appendChild(resultSub);
    head.appendChild(resultRow);

    var seg = el('div', 'tc-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Which rules to show');
    var mk = function (key, main, sub) {
      var b = el('button', 'tc-seg-btn');
      b.type = 'button';
      b.setAttribute('aria-pressed', key === mode ? 'true' : 'false');
      b.setAttribute('aria-label', main + ' (' + sub + ')');
      b.appendChild(el('span', 'tc-seg-main', main));
      b.appendChild(el('span', 'tc-seg-sub', '(' + sub + ')'));
      b.addEventListener('click', function () { setMode(key); });
      seg.appendChild(b);
      return b;
    };
    var segs = { v4: mk('v4', 'Rules v4', 'actual'), v6: mk('v6', 'Rules v6', 'what if') };
    head.appendChild(seg);
    inner.appendChild(head);

    var wrap = el('div', 'tc-chart-wrap');
    var host = el('div', 'tc-chart');
    host.setAttribute('role', 'img');
    wrap.appendChild(host);
    var replay = el('button', 'tc-replay');
    replay.type = 'button';
    replay.hidden = true;
    replay.setAttribute('aria-label', 'Replay the day');
    replay.appendChild(icon('i-replay'));
    replay.appendChild(el('span', '', 'Replay'));
    replay.addEventListener('click', function () { if (chart && data) build(); });
    wrap.appendChild(replay);
    // Lab's dev toggle: 1-, 2-, 3- or 5-minute candles (Sam, GG-24).
    var tfs = el('div', 'tc-tfs');
    tfs.setAttribute('role', 'group');
    tfs.setAttribute('aria-label', 'Candle size (Lab only)');
    var tfButtons = {};
    [1, 2, 3, 5].forEach(function (m) {
      var b = el('button', 'tc-tf-btn', m + 'm');
      b.type = 'button';
      b.setAttribute('aria-label', m + '-minute candles');
      b.setAttribute('aria-pressed', m === tf ? 'true' : 'false');
      b.addEventListener('click', function () {
        if (m === tf) return;
        tf = m;
        DEMO.id = TF_IDS[tf];
        try { window.localStorage.setItem(TF_KEY, String(tf)); } catch (e) { /* fine */ }
        Object.keys(tfButtons).forEach(function (k) { tfButtons[k].setAttribute('aria-pressed', Number(k) === tf ? 'true' : 'false'); });
        load();
      });
      tfButtons[m] = b;
      tfs.appendChild(b);
    });
    if (LAB_CH) wrap.appendChild(tfs);
    var status = el('div', 'tc-status');
    wrap.appendChild(status);
    inner.appendChild(wrap);

    var legend = el('div', 'tc-legend');
    inner.appendChild(legend);
    var note = el('p', 'tc-note', '');
    note.setAttribute('aria-live', 'polite');
    inner.appendChild(note);
    var attrib = el('p', 'tc-attrib', 'Chart: TradingView Lightweight Charts™, Copyright (c) 2024 TradingView, Inc. ');
    var link = el('a', '', 'tradingview.com');
    link.href = 'https://www.tradingview.com/';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    attrib.appendChild(link);
    inner.appendChild(attrib);
    body.appendChild(inner);
    root.appendChild(body);
    document.body.appendChild(root);

    root.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    return { root: root, title: title, resultRow: resultRow, result: result, resultSub: resultSub, segGroup: seg, seg: segs,
      note: note, legend: legend, status: status, host: host, replay: replay };
  }

  function setStatus(kind, text) {
    var s = view.status;
    s.textContent = '';
    s.hidden = !kind;
    if (!kind) return;
    s.className = 'tc-status tc-status--' + kind;
    if (kind === 'loading') {
      var spin = el('span', 'spinner');
      spin.setAttribute('aria-hidden', 'true');
      s.appendChild(spin);
    } else {
      s.appendChild(icon(kind === 'error' ? 'i-alert' : 'i-info'));
    }
    s.appendChild(el('p', '', text));
    if (kind === 'error') {
      var retry = el('button', 'btn btn--secondary btn--compact', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', load);
      s.appendChild(retry);
    }
  }

  function open(from) {
    if (LAB ? current.kind !== 'demo' : current.kind !== 'real') return; // Lab: the demo only; stable: real trades only
    if (!view) view = buildView();
    opener = from || null;
    mode = 'v4';
    paintHeader();
    view.root.hidden = false;
    view.root.classList.remove('is-open');
    void view.root.offsetWidth; // restart the slide-in
    view.root.classList.add('is-open');
    var shell = document.getElementById('shell');
    if (shell) { shell.setAttribute('inert', ''); shell.setAttribute('aria-hidden', 'true'); }
    try { view.title.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    load(); // a fresh chart, so coming back to it replays the build
  }

  function dropChart() {
    stopBuild();
    if (chart) { try { chart.remove(); } catch (e) { /* ignore */ } }
    chart = null; series = null; vol = null; lines = null; band = null;
    if (view) view.replay.hidden = true;
  }

  function close() {
    if (!view || view.root.hidden) return;
    request++; // drop any answer still on its way
    dropChart();
    data = null; // market data: memory only, and only while the chart is open
    view.root.hidden = true;
    view.root.classList.remove('is-open');
    var shell = document.getElementById('shell');
    if (shell) { shell.removeAttribute('inert'); shell.removeAttribute('aria-hidden'); }
    // The card may have been repainted while the chart was open: focus whichever one is on screen now.
    var target = opener && document.body.contains(opener) ? opener : current.kind === 'real' ? rowFor(current.id) : document.querySelector('.tc-open');
    if (target) { try { target.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  // The trade row on Performance that opens this chart (app.js marks it data-chart-id).
  function rowFor(id) {
    var rows = document.querySelectorAll('[data-chart-id]');
    for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('data-chart-id') === id) return rows[i];
    return null;
  }

  function loadLib() {
    if (window.LightweightCharts) return Promise.resolve(window.LightweightCharts);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = LIB_SRC;
      s.async = true;
      s.onload = function () { if (window.LightweightCharts) resolve(window.LightweightCharts); else reject(new Error('lib')); };
      s.onerror = function () { reject(new Error('lib')); };
      document.head.appendChild(s);
    });
    libPromise.catch(function () { libPromise = null; }); // a failed load can be tried again
    return libPromise;
  }

  function fetchChart() {
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? window.setTimeout(function () { controller.abort(); }, TIMEOUT) : 0;
    var done = function (r) { window.clearTimeout(timer); return r; };
    var real = current.kind === 'real';
    var req;
    try {
      req = window.fetch(API_BASE + (real ? '/api/charts/trade' : '/api/demo/trade-chart'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(real
          ? (current.tail ? { inviteCode: invite, date: current.date, id: current.id, tail: current.tail } : { inviteCode: invite, date: current.date, id: current.id })
          : { inviteCode: invite, id: DEMO.id }),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller ? controller.signal : undefined
      });
    } catch (e) {
      return Promise.resolve(done({ status: 0, body: {} }));
    }
    return req.then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        return done({ status: res.status, body: body && typeof body === 'object' ? body : {} });
      });
    }, function () { return done({ status: 0, body: {} }); });
  }

  function load() {
    var mine = ++request;
    dropChart();
    data = null;
    paintHeader();
    var real = current.kind === 'real';
    if (!API_BASE || typeof window.fetch !== 'function') {
      if (real) { missing(); return; }
      setStatus('info', 'The chart needs the Gufo’s server, and this copy of the app has none set up.');
      return;
    }
    if (!invite) {
      if (real) { missing(); return; }
      setStatus('info', 'The chart needs your invite code. Replay the intro (About) and enter it at Welcome.');
      return;
    }
    setStatus('loading', 'Loading the chart…');
    Promise.all([loadLib().then(null, function () { return null; }), fetchChart()]).then(function (got) {
      if (mine !== request) return;
      var lib = got[0];
      var r = got[1];
      var clean = r.status === 200 ? cleanData(r.body) : null;
      // A real trade the server won't show (403: not the owner's code) or doesn't have (404), or data that can't be
      // drawn: no chart, no error message. The view closes again and app.js drops that trade's chart link.
      if (real && (r.status === 403 || r.status === 404 || (r.status === 200 && !clean))) { missing(); return; }
      if (r.status === 403 && r.body.error === 'invite') {
        setStatus('info', 'That invite code can’t open the chart. Check the code you were given (About, Replay the intro).');
        return;
      }
      if (!clean || !lib) {
        setStatus('error', r.status === 404 ? 'This demo chart isn’t on the Gufo’s server (yet).'
          : 'The Gufo couldn’t load the chart just now.');
        return;
      }
      data = clean;
      paintHeader();
      try {
        draw(lib);
        setStatus(null);
        build();
      } catch (e) {
        dropChart();
        setStatus('error', 'The chart couldn’t be drawn on this device.');
      }
    });
  }

  // Stable: this real trade has no chart for us after all. Close quietly and tell app.js (it drops the link).
  function missing() {
    var gone = current;
    close();
    if (gone.kind === 'real' && gone.onMissing) { try { gone.onMissing(gone.id); } catch (e) { /* best effort */ } }
  }

  /* ---------- the data: only what the chart uses, checked ---------- */

  // Bars sorted by time, one per time, the regular session only (9:30 to 16:00 ET): the chart starts at the open.
  function cleanData(b) {
    if (!b || !Array.isArray(b.bars)) return null;
    var fmt = etFormatter(typeof b.tz === 'string' ? b.tz : '');
    var seen = {};
    var bars = [];
    b.bars.forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      var ms = Date.parse(x.t);
      var o = num(x.o), h = num(x.h), l = num(x.l), c = num(x.c);
      if (!isFinite(ms) || o === null || h === null || l === null || c === null) return;
      var time = etSeconds(ms, fmt);
      var m = hhmm(time);
      if (seen[time] || m < '09:30' || m >= '16:00') return;
      seen[time] = true;
      bars.push({ time: time, open: o, high: h, low: l, close: c, volume: num(x.v) || 0 });
    });
    if (bars.length < 2) return null;
    bars.sort(function (p, q) { return p.time - q.time; });
    // The bar size, from the bars themselves (the smallest step between two of them), for the title.
    var step = Infinity;
    for (var i = 1; i < bars.length; i++) step = Math.min(step, bars[i].time - bars[i - 1].time);
    var minutes = Math.round(step / 60);

    var t = b.trade && typeof b.trade === 'object' ? b.trade : {};
    var v6 = b.rules_v6_illustration && typeof b.rules_v6_illustration === 'object' ? b.rules_v6_illustration : {};
    var fill = function (f) {
      if (!f || typeof f !== 'object' || num(f.price) === null || !isFinite(Date.parse(f.t))) return null;
      return { time: etSeconds(Date.parse(f.t), fmt), price: f.price };
    };
    var levels = function (e, s, g) { return num(e) !== null && num(s) !== null && num(g) !== null ? { entry: e, stop: s, target: g } : null; };
    var d = {
      symbol: typeof b.symbol === 'string' ? b.symbol.slice(0, 12) : current.symbol,
      day: dayLabel(b.date),
      timeframe: minutes >= 1 && minutes <= 240 ? minutes + '-min' : '',
      minutes: minutes >= 1 && minutes <= 240 ? minutes : 5,
      feed: typeof b.feed === 'string' ? b.feed.toUpperCase().slice(0, 12) : '',
      bars: bars,
      short: t.side !== 'buy',
      qty: num(t.qty),
      entryFill: fill(t.entry_fill),
      exitFill: fill(t.exit_fill),
      exitWhy: t.exit_fill && t.exit_fill.why === 'stop' ? 'stop' : '',
      pnl: num(t.pnl),
      high: Math.max.apply(null, bars.map(function (x) { return x.high; })),
      low: Math.min.apply(null, bars.map(function (x) { return x.low; }))
    };
    d.v4 = actualView(d, levels(t.entry, t.stop, t.target), t.outcome);
    d.v6 = whatIfView(d, levels(v6.entry, v6.stop, v6.target));
    return d;
  }

  // The bar a moment falls in.
  function barAt(d, time) {
    var at = -1;
    d.bars.forEach(function (b, i) { if (b.time <= time) at = i; });
    return at;
  }

  var OUTCOME_WORDS = { win: 'win', loss: 'loss', scratch: 'scratch' };

  // The actual trade: the entry is its entry fill's bar; the outcome is the trade's own, at its exit fill's bar.
  function actualView(d, lv, outcome) {
    if (!lv) return null;
    var entryAt = d.entryFill ? barAt(d, d.entryFill.time) : -1;
    var exitAt = d.exitFill ? barAt(d, d.exitFill.time) : -1;
    var out = OUTCOME_WORDS[outcome] || (d.pnl === null ? '' : d.pnl < 0 ? 'loss' : d.pnl > 0 ? 'win' : 'scratch');
    // The fills as arrows over their bars, no text: two labels on neighbouring 5-minute bars would sit on top of each
    // other, so the note under the chart says what each arrow is, in the same colours.
    var marks = [];
    if (d.entryFill && entryAt !== -1) {
      marks.push({ at: entryAt, marker: { time: d.bars[entryAt].time, position: 'aboveBar', color: C.entry, shape: d.short ? 'arrowDown' : 'arrowUp' } });
    }
    if (d.exitFill && exitAt !== -1) {
      marks.push({ at: exitAt, marker: { time: d.bars[exitAt].time, position: 'aboveBar', color: C.stop, shape: d.short ? 'arrowUp' : 'arrowDown' } });
    }
    return { levels: lv, entryAt: entryAt, outcome: out, outcomeAt: exitAt, marks: marks };
  }

  // Rules v6, never traded: the entry is the first bar that reaches its entry price; then the first bar after it
  // that touches the target (a win) or the stop (a loss; both in one bar counts as the stop). Display only: no P&L.
  function whatIfView(d, lv) {
    if (!lv) return null;
    var short = d.short;
    var reaches = function (b, p, up) { return up ? b.high >= p : b.low <= p; };
    var entryAt = -1;
    for (var i = 0; i < d.bars.length && entryAt === -1; i++) if (reaches(d.bars[i], lv.entry, short)) entryAt = i;
    var out = '';
    var outAt = -1;
    for (var j = entryAt === -1 ? d.bars.length : entryAt + 1; j < d.bars.length && !out; j++) {
      if (reaches(d.bars[j], lv.stop, short)) { out = 'loss'; outAt = j; }
      else if (reaches(d.bars[j], lv.target, !short)) { out = 'win'; outAt = j; }
    }
    return { levels: lv, entryAt: entryAt, outcome: out, outcomeAt: outAt, marks: [] };
  }

  /* ---------- the header, legend and note ---------- */

  // The P&L for the view on show: v4 is the real trade's; v6 (Lab's what-if) is worked out from its levels and the same
  // share count, for the illustration only (Sam, 12-03: "shows the profit, whatever that number is, in green").
  function pnlFor(m) {
    var d = data;
    if (!d) return null;
    if (m !== 'v6') return d.pnl;
    var v = d.v6;
    if (!v || !d.qty) return null;
    var sign = d.short ? 1 : -1;
    if (v.outcome === 'win') return Math.round(sign * (v.levels.entry - v.levels.target) * d.qty * 100) / 100;
    if (v.outcome === 'loss') return Math.round(sign * (v.levels.entry - v.levels.stop) * d.qty * 100) / 100;
    return v.outcome === 'scratch' ? 0 : null;
  }

  function showResult() { if (view) view.result.classList.remove('is-pending'); }

  function paintHeader() {
    if (!view) return;
    var d = data;
    // Sam, 12-03: just the ticker and the date; the P&L pops in at the end of the animation (green or red).
    view.title.textContent = (d ? d.symbol + ' ' + d.day : (current.symbol + ' ' + current.day).trim());
    var pnl = pnlFor(mode);
    view.result.textContent = pnl !== null ? usd(pnl) : ' ';
    view.result.className = 'tc-result is-pending' + (pnl !== null ? (pnl < 0 ? ' is-down' : pnl > 0 ? ' is-up' : '') : '');
    view.resultSub.textContent = '';
    // Until the data is in (loading, or a note), no result and no toggle: just the title and the chart's box.
    view.resultRow.hidden = !d;
    view.segGroup.hidden = !(LAB_CH && d && d.v4 && d.v6);
    view.seg.v4.setAttribute('aria-pressed', mode === 'v4' ? 'true' : 'false');
    view.seg.v6.setAttribute('aria-pressed', mode === 'v6' ? 'true' : 'false');
    paintLegend();
  }

  function legendItem(cls, label, value) {
    var item = el('span', 'tc-key');
    item.appendChild(el('span', 'tc-swatch ' + cls));
    item.appendChild(el('span', 'tc-key-label', label));
    if (value) item.appendChild(el('span', 'tc-key-value', value));
    return item;
  }

  // Sam, part 4: no key, levels or story under the chart (the chart says it); one line on how exits fill.
  function paintLegend() {
    view.legend.textContent = '';
    view.note.textContent = 'Trades that get stopped for a break-even or full-risk exit execute at the market price, so the fills can be worse than the prices denoted here.';
  }

  /* ---------- the chart (TradingView Lightweight Charts v4) ---------- */

  function draw(LWC) {
    var d = data;
    chart = LWC.createChart(view.host, {
      autoSize: true,
      layout: {
        background: { type: LWC.ColorType.Solid, color: 'rgba(0, 0, 0, 0)' },
        textColor: C.text, fontFamily: FONT, fontSize: 11, attributionLogo: true
      },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      // Room at the top for the fill arrows over the day's high, and at the foot for the volume.
      rightPriceScale: { borderColor: C.border, scaleMargins: { top: 0.16, bottom: 0.2 }, entireTextOnly: true },
      timeScale: {
        borderColor: C.border, timeVisible: true, secondsVisible: false, fixLeftEdge: true, fixRightEdge: true,
        rightOffset: 0, minBarSpacing: 2,
        tickMarkFormatter: function (time, type) { return type < 3 ? d.day.replace(/^\w+ /, '') : hhmm(time); }
      },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: { color: C.cross, labelBackgroundColor: C.label },
        horzLine: { color: C.cross, labelBackgroundColor: C.label }
      },
      localization: {
        locale: 'en-US',
        timeFormatter: function (time) { return hhmm(time) + ' ET'; },
        priceFormatter: function (p) { return px(p); }
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      kineticScroll: { touch: true, mouse: false }
    });

    vol = chart.addHistogramSeries({
      priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false
    });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    series = chart.addCandlestickSeries({
      upColor: C.up, downColor: C.down, borderVisible: false, wickUpColor: C.up, wickDownColor: C.down,
      priceLineVisible: false, lastValueVisible: false,
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      // Keep the trade's lines in view when they sit just outside the candles (v6's stop is above the day's high),
      // from the first frame, so the price axis never moves while the day builds or when the lines appear.
      autoscaleInfoProvider: function (original) {
        if (priceView) return { priceRange: { minValue: priceView.lo, maxValue: priceView.hi } };
        var r = original();
        var v = data && data[mode];
        if (!r || !r.priceRange || !v) return r;
        var lo = r.priceRange.minValue;
        var hi = r.priceRange.maxValue;
        var reach = (hi - lo) * 0.25;
        [v.levels.entry, v.levels.stop, v.levels.target].forEach(function (p) {
          if (p > hi && p - hi <= reach) hi = p;
          if (p < lo && lo - p <= reach) lo = p;
        });
        // No margins of the library's own: the fill arrows would add some as they appear and move the axis; the
        // price scale's top margin (0.16) holds them instead.
        return { priceRange: { minValue: lo, maxValue: hi } };
      }
    });
    lines = {
      entry: series.createPriceLine({ price: 0, color: C.entry, lineWidth: 2, lineStyle: LWC.LineStyle.Solid, title: 'Entry' }),
      stop: series.createPriceLine({ price: 0, color: C.stop, lineWidth: 2, lineStyle: LWC.LineStyle.Dashed, title: 'Risk' }),
      target: series.createPriceLine({ price: 0, color: C.target, lineWidth: 2, lineStyle: LWC.LineStyle.Dashed, title: 'Profit' })
    };
    band = new Band();
    series.attachPrimitive(band);
    sweep = new Sweep();
    series.attachPrimitive(sweep);
    view.host.setAttribute('aria-label', describe(d));
  }

  /* The win band: a series primitive (Lightweight Charts 4.2's attachPrimitive) whose pane view fills the rectangle
     between two prices, from one bar's left edge to the session's right edge, under the candles (zOrder 'bottom'),
     translucent so the candles, grid and background show through. Its opacity is animated in on show. */
  function Band() {
    this.on = null; // {from: price, to: price, at: bar index}
    this.alpha = 0;
    this.p = 1; // how far it has swept in from the left (Sam, part 4: the band comes in like the lines)
    this.api = null;
    var self = this;
    var renderer = {
      draw: function (target) {
        var on = self.on;
        if (!on || self.alpha <= 0 || self.p <= 0 || !self.api) return;
        var ts = self.api.chart.timeScale();
        var y1 = self.api.series.priceToCoordinate(on.from);
        var y2 = self.api.series.priceToCoordinate(on.to);
        var a = ts.timeToCoordinate(on.start);
        var b = ts.timeToCoordinate(on.end);
        var next = ts.timeToCoordinate(on.next);
        if (y1 === null || y2 === null || a === null || b === null || next === null) return;
        var half = Math.abs(next - a) / 2; // half a bar: the band starts at the entry bar's left edge
        var x1 = a - half;
        var x2 = x1 + (b + half - x1) * self.p;
        target.useBitmapCoordinateSpace(function (scope) {
          var ctx = scope.context;
          var h = scope.horizontalPixelRatio;
          var v = scope.verticalPixelRatio;
          var left = Math.max(0, Math.round(x1 * h));
          var right = Math.min(scope.bitmapSize.width, Math.round(x2 * h));
          var top = Math.round(Math.min(y1, y2) * v);
          var bottom = Math.round(Math.max(y1, y2) * v);
          if (right <= left || bottom <= top) return;
          // Lighter at the entry, deeper at the target: the move the trade caught.
          var g = ctx.createLinearGradient(0, Math.round(y1 * v), 0, Math.round(y2 * v));
          var rgb = (on.rgb || C.win).join(', ');
          g.addColorStop(0, 'rgba(' + rgb + ', ' + (0.13 * self.alpha).toFixed(3) + ')');
          g.addColorStop(1, 'rgba(' + rgb + ', ' + (0.3 * self.alpha).toFixed(3) + ')');
          ctx.fillStyle = g;
          ctx.fillRect(left, top, right - left, bottom - top);
        });
      }
    };
    var paneView = { zOrder: function () { return 'bottom'; }, renderer: function () { return renderer; } };
    this.paneViews = function () { return [paneView]; };
  }
  Band.prototype.attached = function (p) { this.api = p; };
  Band.prototype.detached = function () { this.api = null; };
  Band.prototype.updateAllViews = function () { /* drawn straight from this.on and this.alpha */ };
  Band.prototype.set = function (on, alpha, p) {
    this.on = on;
    this.alpha = alpha;
    this.p = p === undefined ? 1 : p;
    if (this.api) this.api.requestUpdate();
  };

  /* The stop, entry and target drawing in from the left edge to the right (Sam, part 3): a series primitive that
     draws the three lines up to a moving x; when they reach the right edge the real price lines (with their axis
     labels) take over and this is cleared. */
  function Sweep() {
    this.items = null; // [{price, color, dashed}]
    this.p = 0;
    this.api = null;
    var self = this;
    var renderer = {
      draw: function (target) {
        if (!self.items || self.p <= 0 || !self.api) return;
        var ys = self.items.map(function (it) {
          return { it: it, y: self.api.series.priceToCoordinate(it.price) };
        });
        target.useBitmapCoordinateSpace(function (scope) {
          var ctx = scope.context;
          var h = scope.horizontalPixelRatio;
          var v = scope.verticalPixelRatio;
          var right = Math.round(scope.bitmapSize.width * self.p);
          ys.forEach(function (o) {
            if (o.y === null) return;
            var y = Math.round(o.y * v) + 0.5;
            ctx.save();
            ctx.strokeStyle = o.it.color;
            ctx.lineWidth = Math.max(1, Math.round(2 * v));
            if (o.it.dashed) ctx.setLineDash([Math.round(6 * h), Math.round(6 * h)]);
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(right, y);
            ctx.stroke();
            ctx.restore();
          });
        });
      }
    };
    var paneView = { zOrder: function () { return 'top'; }, renderer: function () { return renderer; } };
    this.paneViews = function () { return [paneView]; };
  }
  Sweep.prototype.attached = function (p) { this.api = p; };
  Sweep.prototype.detached = function () { this.api = null; };
  Sweep.prototype.updateAllViews = function () {};
  Sweep.prototype.set = function (items, p) {
    this.items = items;
    this.p = p;
    if (this.api) this.api.requestUpdate();
  };

  /* ---------- the build: the day replayed, bar by bar ---------- */

  var anim = { raf: 0, timer: 0, fx: [] };
  var shown = -1; // bars on show
  var cue = null; // what has happened so far in this build: {lines, outcome, marks}
  var range = null; // the session, fixed, so the time axis never moves

  function stopBuild() {
    if (anim.raf) window.cancelAnimationFrame(anim.raf);
    window.clearTimeout(anim.timer);
    anim.fx.forEach(function (id) { window.cancelAnimationFrame(id); });
    anim = { raf: 0, timer: 0, fx: [] };
  }

  // A short tween (0 to 1) on its own frames; cancelled with the build.
  function tween(ms, step, ease) {
    var start = -1;
    var frame = function (now) {
      if (start < 0) start = now;
      var p = Math.min(1, (now - start) / ms);
      step(ease ? (p >= 1 ? 1 : ease(p)) : 1 - Math.pow(1 - p, 2));
      if (p < 1) anim.fx.push(window.requestAnimationFrame(frame));
    };
    anim.fx.push(window.requestAnimationFrame(frame));
  }

  // From the start (or again: Replay, the v4/v6 toggle). All bars are set at once, those not reached yet fully
  // transparent, so the time and price axes are fixed from the first frame; each frame recolours the bars the
  // progress has reached and re-applies the session's range.
  function build() {
    stopBuild();
    if (!chart || !data) return;
    var v = data[mode];
    cue = { lines: false, outcome: false, marks: 0 };
    shown = -1;
    ['entry', 'stop', 'target'].forEach(function (k) {
      lines[k].applyOptions({ price: v ? v.levels[k] : 0, color: C[k], lineVisible: false, axisLabelVisible: false,
        title: k === 'entry' ? 'Entry' : k === 'stop' ? 'Risk' : 'Profit' });
    });
    band.set(null, 0);
    sweep.set(null, 0);
    series.setMarkers([]);
    var n = data.bars.length;
    var full = { from: -0.5, to: n - 0.5 }; // the whole session: where every build starts (Sam, part 2)
    range = full;
    setPriceView(null);
    view.replay.hidden = !LAB_CH;
    view.result.classList.add('is-pending');
    // The day replays only up to the trade's exit (Sam, part 2: nothing after the exit is drawn).
    var last = v && v.outcomeAt !== -1 ? v.outcomeAt + 1 : n; // bars to show, the exit bar included
    var entryK = v && v.entryAt !== -1 && v.entryAt + 1 <= last ? v.entryAt + 1 : -1; // bars on show at the entry
    var zoom = entryK !== -1 ? zoomFor(v, last) : null;
    if (n < 10 || stillMotion()) {
      if (zoom) { range = zoom.range; setPriceView(zoom.price); }
      reveal(last, true);
      if (v && v.entryAt !== -1) showLines(v, true);
      showResult();
      return;
    }
    if (entryK !== -1) cue.lines = true; // the timeline below shows the lines, not reveal()
    reveal(0, false);
    var whole = dayPrice(v);
    var steps = [];
    // 1. The day builds, slowly, in the whole session's view, up to the bar that reaches the entry.
    steps.push(function (next) { cascade(0, entryK !== -1 ? entryK : last, next); });
    if (entryK !== -1) {
      // 2. A beat's pause on the entry bar.
      steps.push(function (next) { anim.timer = window.setTimeout(next, BEAT_MS); });
      // 3. A slow zoom and scroll that centres the trade, across and up-and-down.
      steps.push(function (next) {
        tween(ZOOM_MS, function (t) {
          range = { from: mix(full.from, zoom.range.from, t), to: mix(full.to, zoom.range.to, t) };
          setPriceView({ lo: mix(whole.lo, zoom.price.lo, t), hi: mix(whole.hi, zoom.price.hi, t) });
          chart.timeScale().setVisibleLogicalRange(range);
          if (t >= 1) next();
        }, easeInOut);
      });
      // 4. The stop, entry and target draw in from the left to the right edge; then their labels appear.
      steps.push(function (next) {
        tween(SWEEP_MS, function (t) {
          sweep.set([
            { price: v.levels.stop, color: C.stop, dashed: true },
            { price: v.levels.entry, color: C.entry, dashed: false },
            { price: v.levels.target, color: C.target, dashed: true }
          ], t);
          if (t >= 1) { sweep.set(null, 0); showLines(v, true); next(); }
        }, easeInOut);
      });
      // 5. Another beat, then the build carries on, in the zoomed view, to the exit.
      steps.push(function (next) { anim.timer = window.setTimeout(next, BEAT_MS); });
      steps.push(function (next) { cascade(entryK, last, next); });
    }
    var run = function (i) { if (i < steps.length) steps[i](function () { run(i + 1); }); };
    anim.timer = window.setTimeout(function () { run(0); }, BUILD_DELAY);
  }

  // Bars from..to (count on show), one every BAR_MS, each GROWING over its slot (Sam, part 4): a green candle
  // builds from its low up, a red one from its high down. Then next().
  function cascade(from, to, next) {
    var start = -1;
    var frame = function (now) {
      if (start < 0) start = now;
      var t = (now - start) / BAR_MS; // the same pace per candle at every bar size (Sam)
      var k = Math.min(to, from + Math.floor(t));
      if (k < to) { reveal(k, false, t - Math.floor(t)); anim.raf = window.requestAnimationFrame(frame); }
      else { reveal(to, false); anim.raf = 0; if (next) next(); }
    };
    if (from >= to) { if (next) next(); return; }
    anim.raf = window.requestAnimationFrame(frame);
  }

  function mix(a, b, t) { return a + (b - a) * t; }
  function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

  function setPriceView(pv) {
    priceView = pv;
    if (series) series.applyOptions({ autoscaleInfoProvider: series.options().autoscaleInfoProvider });
    if (chart) chart.priceScale('right').applyOptions({ autoScale: true });
  }

  // The whole day's price range, as the axis shows it before the zoom (the same rule as the autoscale provider).
  function dayPrice(v) {
    var lo = Infinity, hi = -Infinity;
    data.bars.forEach(function (b) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; });
    if (v) {
      var reach = (hi - lo) * 0.25;
      [v.levels.entry, v.levels.stop, v.levels.target].forEach(function (p) {
        if (p > hi && p - hi <= reach) hi = p;
        if (p < lo && lo - p <= reach) lo = p;
      });
    }
    return { lo: lo, hi: hi };
  }

  // Where the zoom lands: the trade in the middle, across (entry to exit, with room either side) and up-and-down
  // (the candles in that window and the three levels).
  function zoomFor(v, last) {
    var n = data.bars.length;
    var e = v.entryAt;
    var x = Math.max(e, last - 1);
    var span = Math.max(16, (x - e) + 14);
    var c = (e + x) / 2;
    var from = c - span / 2;
    var to = c + span / 2;
    if (from < -0.5) { to += -0.5 - from; from = -0.5; }
    if (to > n - 0.5) { from -= to - (n - 0.5); to = n - 0.5; }
    var lo = Math.min(v.levels.entry, v.levels.stop, v.levels.target);
    var hi = Math.max(v.levels.entry, v.levels.stop, v.levels.target);
    for (var i = Math.max(0, Math.floor(from)); i <= Math.min(last - 1, Math.ceil(to)); i++) {
      if (data.bars[i].low < lo) lo = data.bars[i].low;
      if (data.bars[i].high > hi) hi = data.bars[i].high;
    }
    var mid = (lo + hi) / 2;
    var half = ((hi - lo) / 2) * 1.12;
    return { range: { from: from, to: to }, price: { lo: mid - half, hi: mid + half } };
  }

  function reveal(k, instant, grow) {
    if (!series || (k === shown && !grow)) return;
    shown = k;
    var g = grow > 0 ? Math.max(0.04, grow) : 0; // bar k, part-built
    var d = data;
    var all = k >= d.bars.length;
    series.setData(d.bars.map(function (b, i) {
      var bar = { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
      if (g && i === k) {
        if (b.close >= b.open) { // green: from the low up
          var top = b.low + (b.high - b.low) * g;
          bar = { time: b.time, low: b.low, high: top, open: Math.min(b.open, top), close: Math.min(b.close, top) };
        } else { // red: from the high down
          var bottom = b.high - (b.high - b.low) * g;
          bar = { time: b.time, high: b.high, low: bottom, open: Math.max(b.open, bottom), close: Math.max(b.close, bottom) };
        }
      } else if (!all && i >= k) { bar.color = C.clear; bar.borderColor = C.clear; bar.wickColor = C.clear; }
      return bar;
    }));
    vol.setData(d.bars.map(function (b, i) {
      if (g && i === k) return { time: b.time, value: b.volume * g, color: b.close >= b.open ? C.volUp : C.volDown };
      return { time: b.time, value: b.volume, color: !all && i >= k ? C.clear : b.close >= b.open ? C.volUp : C.volDown };
    }));
    var v = d[mode];
    if (v) {
      // The stop, entry and target appear together when price reaches the entry.
      if (!cue.lines && v.entryAt !== -1 && k > v.entryAt) { cue.lines = true; showLines(v, instant); }
      // The fills, each as its bar arrives (v4 only; v6 was never traded).
      var due = v.marks.filter(function (m) { return k > m.at; });
      if (due.length !== cue.marks) {
        cue.marks = due.length;
        series.setMarkers(due.map(function (m) { return m.marker; }));
      }
      // The outcome, at its bar, by its renderer.
      if (!cue.outcome && v.outcomeAt !== -1 && k > v.outcomeAt) {
        cue.outcome = true;
        var render = RENDER[v.outcome];
        if (render) render(v, instant);
      }
    }
    chart.timeScale().setVisibleLogicalRange(range);
  }

  function showLines(v, instant) {
    var paint = function (a) {
      ['entry', 'stop', 'target'].forEach(function (k) {
        lines[k].applyOptions({ color: rgba(C[k], a), lineVisible: true, axisLabelVisible: true });
      });
    };
    if (instant) paint(1);
    else tween(LINES_FADE_MS, paint);
  }

  /* The outcome picks the rendering (Sam: "three kind of separate animations/renderings for each of those
     scenarios"). Each runs once, when the build reaches the outcome's bar. */
  var RENDER = {
    // Hits the target: the area between the entry and the target sweeps in from the entry's bar, left to right,
    // at the lines' pace, a translucent green (Sam, parts 1 and 4).
    win: function (v, instant) { sweepBand(v, v.levels.target, C.win, instant); },
    // Hits the stop: the same, in red, between the entry and the stop (Sam, part 4).
    loss: function (v, instant) { sweepBand(v, v.levels.stop, C.loss, instant); },
    // Hits the break-even trigger and is stopped out at the entry (Sam, part 4): the entry line draws in again,
    // left to right at the same pace, in cream; when it reaches the edge its label reads "Break-even".
    scratch: function (v, instant) {
      var done = function () {
        sweep.set(null, 0);
        lines.entry.applyOptions({ color: C.be, title: 'Break-even', lineVisible: true, axisLabelVisible: true });
        showResult();
      };
      if (instant) { done(); return; }
      lines.entry.applyOptions({ lineVisible: false, axisLabelVisible: false });
      tween(SWEEP_MS, function (t) {
        sweep.set([{ price: v.levels.entry, color: C.be, dashed: false }], t);
        if (t >= 1) done();
      }, easeInOut);
    }
  };

  function sweepBand(v, to, rgb, instant) {
    var bars = data.bars;
    var at = Math.min(v.entryAt, bars.length - 2);
    var on = { from: v.levels.entry, to: to, rgb: rgb, start: bars[at].time, next: bars[at + 1].time, end: bars[bars.length - 1].time };
    if (instant) { band.set(on, 1, 1); showResult(); }
    else tween(SWEEP_MS, function (t) { band.set(on, 1, t); if (t >= 1) showResult(); }, easeInOut);
  }

  function setMode(next) {
    if (next === mode || !data || !data[next]) return;
    mode = next;
    paintHeader();
    build(); // the toggle replays the day for that view
  }

  function describe(d) {
    var s = d.symbol + ' ' + (d.timeframe || '') + ' candles, ' + d.day + ', from the 9:30 open, times ET. Day range ' + px(d.low) + ' to ' + px(d.high) + '.';
    if (d.entryFill) s += (d.short ? ' Sold at ' : ' Bought at ') + px(d.entryFill.price) + ' at ' + clock(d.entryFill.time) + '.';
    if (d.exitFill) s += (d.short ? ' Bought back at ' : ' Sold at ') + px(d.exitFill.price) + ' at ' + clock(d.exitFill.time) + '.';
    return s;
  }

  window.GufoChart = { card: card, openDemo: openDemo, openTrade: openTrade };
})();
