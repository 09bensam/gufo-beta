/*
 * The Groovy Gufo: clickable prototype. No trading, ever: there is no order path anywhere.
 * The ways out are plain links to Alpaca's own site and, switched on by config.js:
 * - gufoApiBase (wins if both are set): a READ-ONLY link of an Alpaca paper account through SnapTrade, via the
 *   Gufo's own small server (api-server/). The phone keeps its SnapTrade user id + secret in localStorage and
 *   sends them only in POST bodies to that server; the server holds the SnapTrade key.
 * - alpacaClientId: a trip to Alpaca's sign-in page (OAuth, paper only) that comes back with a one-time code
 *   the Gufo throws away unread: no token, so nothing can ever trade.
 * With a SnapTrade link, the Performance tab shows that paper account's own numbers (equity, cash, day P&L, positions,
 * recent orders) and its trade record (round trips paired from its own fills by trades.js), read through the same
 * server (/api/performance): read-only, never a backtest. Several paper accounts can be linked (one SnapTrade user,
 * one connection each); Performance shows one at a time, picked on the phone, and can stop tracking one.
 * Demo state lives in localStorage only (and the app still works if storage is blocked).
 * Gufo Lab (config.js channel 'lab', set at publish time) is the same app with a dummy link and labelled sample
 * numbers: it ignores gufoApiBase and alpacaClientId and never calls any server (see "Gufo Lab" below).
 * Gufo Beta (channel 'beta', GG-26) is Gufo's real read-only link and numbers for testers' own free Alpaca paper
 * accounts, with six setup steps around Connect (see "Gufo Beta" below; redone in Build 30, split in Build 31). It never
 * takes an API key: step 4 only LINKS to bot-builder's own secure key page.
 */
(function () {
  'use strict';

  /* ---------- Which app: Gufo (stable), Gufo Lab or Gufo Beta ----------
     All three live on one origin (09bensam.github.io/gufo/, /gufo-lab/ and /gufo-beta/) and share its storage and
     caches, so Gufo Lab and Gufo Beta keep their own storage keys ('gufo.lab.' and 'gufo.beta.' instead of 'gufo.')
     and their workers their own caches (sw.js?channel=lab, sw.js?channel=beta). Gufo (stable) keeps today's exact keys
     and worker address, so an installed phone keeps its link and progress. Gufo Beta is Gufo in everything else (the
     real API, the .stable-only parts), plus its .beta-only parts and minus its .not-beta ones. */

  var CONFIG = window.GUFO_CONFIG || {};
  var LAB = CONFIG.channel === 'lab';
  var BETA = CONFIG.channel === 'beta';
  if (LAB) document.documentElement.classList.add('is-lab'); // shows the .lab-only parts, hides the .stable-only ones
  if (BETA) document.documentElement.classList.add('is-beta'); // shows the .beta-only parts, hides the .not-beta ones
  // Gufo Trader on an Android phone (Build 61): shows the .android-only words, hides the .not-android ones (step 1's
  // Alpaca hint, step 4's key page tip, step 5's alert tips). Gufo and Gufo Lab never set it, so they read as before.
  var ANDROID = BETA && isAndroid();
  if (ANDROID) document.documentElement.classList.add('is-android');

  /* ---------- Coming back from Alpaca's sign-in page (runs first) ----------
     Alpaca sends this window back to redirectUri with ?code=...&state=... (or ?error=...). The code is a
     one-time key to the person's account. This build has no use for it, so it is never kept, logged, shown
     or sent anywhere: only "was there one" survives, and the query leaves the address bar right away. */

  var alpacaReturn = (function () {
    if (!window.location.search) return null;
    var params;
    try { params = new URLSearchParams(window.location.search); } catch (e) { return null; }
    if (!params.has('code') && !params.has('error')) return null;
    var back = {
      gotCode: !!params.get('code'), // a yes/no only; the code itself is never kept
      gotError: params.has('error'), // e.g. access_denied; the details are never shown
      state: params.get('state') || ''
    };
    params = null;
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    } catch (e) { /* ignore */ }
    return back;
  })();

  /* ---------- Coming back from SnapTrade's Connection Portal (runs first too) ----------
     SnapTrade sends this window back to https://09bensam.github.io/gufo/?linked=snaptrade and adds its own
     status=SUCCESS&connection_id=... / status=ERROR&status_code=...&error_code=... / status=ABANDONED, possibly
     after a second "?". Only the status word survives; the query leaves the address bar right away. Whether an
     account really got linked is then asked of the Gufo's server (/api/accounts), never taken from the address. */

  var snapReturn = (function () {
    if (!window.location.search) return null;
    var params;
    try { params = new URLSearchParams(window.location.search.slice(1).replace(/\?/g, '&')); } catch (e) { return null; }
    var status = (params.get('status') || '').toUpperCase();
    var fromSnapTrade = params.get('linked') === 'snaptrade' ||
      (!!status && (params.has('connection_id') || params.has('error_code') || status === 'ABANDONED'));
    if (!fromSnapTrade) return null;
    var back = { status: ['SUCCESS', 'ERROR', 'ABANDONED'].indexOf(status) !== -1 ? status : '' };
    params = null;
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    } catch (e) { /* ignore */ }
    return back;
  })();

  /* ---------- Gufo Trader: the invite code the welcome page handed over (runs first too) ----------
     Build 58 (Sam, DECISIONS 2026-12-16 14:21 and 14:29: keep the code as the hidden key, but stop making people see or
     type it). welcome.html, once her name is on the list, opens this app's address with her code in the FRAGMENT
     (./#invite=<code>, also the start address it gives "Add to Home Screen"), so the home-screen app starts with it.
     A fragment never reaches a server. It leaves the address bar here, at once; the code is kept in memory only until
     the first slide's own invite check (takeAddressInvite, below) has answered, and is sent nowhere else. Gufo and
     Gufo Lab ignore it. */

  var addressInvite = (function () {
    if (!BETA) return '';
    var m = /^#invite=([^#&]*)/.exec(window.location.hash || '');
    if (!m) return '';
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (e) { /* ignore */ }
    var code = '';
    try { code = decodeURIComponent(m[1]); } catch (e) { return ''; }
    return code.trim().slice(0, 32); // as a typed code is taken (submitInvite)
  })();

  /* ---------- Offline support and updates (service worker) ----------
     Set up first, so a new version can still take over and reload the page even if
     something further down fails while old and new files are briefly mixed. */

  var APP_BUILD = 61; // shown on the About tab; bump with VERSION in sw.js

  if ('serviceWorker' in navigator && window.isSecureContext) {
    var hadController = !!navigator.serviceWorker.controller;
    var reloaded = false;
    // Build 36: the banner was tapped. From then on a new version taking over always reloads, even on a phone whose
    // first-ever install happened in this same session (no controller at launch, so hadController is false), which
    // Build 35 and earlier left on "Updating..." for good.
    var updateTapped = false;
    var swReg = null;
    var reloadOnce = function () {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      // The new version took over (after the banner tap): reload once onto it.
      if (!hadController && !updateTapped) return; // a first install claiming this page: nothing to reload
      reloadOnce();
    });

    // A one-tap "new version is ready" banner, borrowed from Let's Cook Together. A new version installs
    // in the background and waits; this finds the waiting worker on launch, whenever the app comes back
    // to the front, and when one finishes installing while the app is open. The tap tells it to take over.
    // Build 36 (Sam, 2026-12-14: "it still says 'Updating...'"): two versions published close together (34, then 35)
    // could leave this page holding the OLDER waiting worker. The newer one had started installing before this page
    // was listening (the browser's own update check at launch), so nothing told the page; once the newer one finished,
    // the older one was thrown away, and the tap's message went to a worker that no longer existed. Now the page also
    // watches a worker that is already installing at launch and always asks the registration for the CURRENT waiting
    // worker; and after a tap with no take-over, at ~3 s it asks again and re-sends, at ~6 s it checks for an update
    // and reloads. "Updating..." never stays up for good.
    var waitingWorker = null;
    var skipWaiting = function (worker) {
      if (!worker) return;
      try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch (e) { /* a worker that went away: the retry covers it */ }
    };
    var currentWaiting = function () {
      return (swReg && swReg.waiting) || waitingWorker;
    };
    var showUpdateBanner = function (worker) {
      if (!worker || !navigator.serviceWorker.controller) return; // first install: nothing to update
      waitingWorker = worker;
      // Already tapped, and a newer version just finished installing: that one takes over instead.
      if (updateTapped) { skipWaiting(worker); return; }
      var banner = document.getElementById('update-banner');
      if (!banner) {
        banner = document.createElement('button');
        banner.type = 'button';
        banner.id = 'update-banner';
        banner.className = 'update-banner';
        banner.textContent = '\u2728 A new version is ready \u2014 tap to update';
        banner.addEventListener('click', function () {
          var tapped = currentWaiting();
          if (!tapped || banner.disabled) return;
          banner.disabled = true;
          banner.textContent = 'Updating\u2026';
          updateTapped = true;
          skipWaiting(tapped);
          window.setTimeout(function () {
            if (!reloaded) skipWaiting(currentWaiting()); // a newer worker may have replaced the one we told
          }, 3000);
          window.setTimeout(function () {
            if (reloaded) return;
            // Still nothing: look for the newest version, then reload. The page comes back on whichever version is in
            // charge, with a fresh banner if one is still waiting. The look gets 3 s at most (offline, a slow network).
            var look = swReg ? swReg.update().catch(function () { /* offline */ }) : null;
            var cap = new Promise(function (resolve) { window.setTimeout(resolve, 3000); });
            Promise.race([look, cap]).then(reloadOnce, reloadOnce);
          }, 6000);
        });
        document.body.appendChild(banner);
      }
      banner.hidden = false;
    };
    var watchInstall = function (sw) {
      if (!sw) return;
      sw.addEventListener('statechange', function () {
        if (sw.state === 'installed') showUpdateBanner(sw);
      });
    };

    window.addEventListener('load', function () {
      navigator.serviceWorker.register(LAB ? './sw.js?channel=lab' : BETA ? './sw.js?channel=beta' : './sw.js', { scope: './' }).then(function (reg) {
        swReg = reg;
        if (reg.waiting) showUpdateBanner(reg.waiting);
        watchInstall(reg.installing); // already installing before this page was listening (Build 36)
        reg.addEventListener('updatefound', function () { watchInstall(reg.installing); });
        var check = function () { reg.update().catch(function () { /* offline: try again later */ }); };
        check();
        document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
      }).catch(function () { /* offline support is optional */ });
    });
  }

  var buildLabel = document.getElementById('app-build');
  if (buildLabel) buildLabel.textContent = '\u00b7 Build ' + APP_BUILD + (LAB ? ' \u00b7 Lab' : BETA ? ' \u00b7 Beta' : '');

  // Gufo: 'gufo.prototype.v1' etc., exactly as before. Gufo Lab: 'gufo.lab.prototype.v1', Gufo Beta:
  // 'gufo.beta.prototype.v1' etc. Every key below.
  var KEY_PREFIX = LAB ? 'gufo.lab.' : BETA ? 'gufo.beta.' : 'gufo.';
  var STORAGE_KEY = KEY_PREFIX + 'prototype.v1';
  // Gufo Beta (GG-26; Build 31): six setup steps, the third being Connect itself (the read-only link), the fourth the
  // trading engine's key page (Build 30's part B of step 3) and the sixth Done ("All set").
  var BETA_STEPS = ['signup', 'margin', 'connect', 'engine', 'alerts'];
  // Step 2's subheader, under "Turn on full buying power (4x)" (Build 44, Sam 2026-12-15: reassure people the 4x isn't
  // giant trades or outsized risk). The ONE place these words live: index.html's [data-step2-risk-copy] is filled from
  // it. Change the sentence here (and bump VERSION in sw.js and APP_BUILD below).
  var STEP2_RISK_COPY = 'This allows the Gufo to size each trade appropriately \u2013 risk is always capped at 1% of your account per trade.';
  // Old setup addresses: Build 29's steps 3 and 4 ('keys', 'handoff') are the engine's key page, now step 4.
  var OLD_BETA_ROUTES = { keys: 'engine', handoff: 'engine' };
  // Gufo Beta (Build 35, Sam 2026-12-14): an Overview of the five steps (the checklist) between How and step 1. It has
  // no step number of its own; the steps still count 1 to 6.
  var BETA_OVERVIEW = 'overview';
  var ONBOARDING = BETA ? ['welcome', 'how', BETA_OVERVIEW].concat(BETA_STEPS, ['done']) : ['welcome', 'how', 'connect', 'done'];
  var TABS = ['home', 'performance', 'about'];
  // Gufo Trader (Build 54, Sam 2026-12-15: "get rid of the About tab on the nav bar altogether for Danielle's app … For
  // the dev app, we should probably keep it the same because … on the about tab we have the "Replay the intro" button"):
  // About (its tab and #/about) is for the owner's code only (state.owner); any other code, or one not known yet, gets
  // Home and Performance, and #/about lands on Home.
  // gufo-v5 and earlier had a position-size step ('risk', between Connect and Done) and saved a risk value.
  // Both are gone for now (GG-17). A saved or linked 'risk' step resumes at Done; resolve() still holds back
  // anyone who hasn't passed Connect. The old risk value is dropped from storage when the app starts.
  var OLD_RISK_STEP = 'risk';
  // Alpaca step: '' (not yet), 'opened' (tapped through to Alpaca), 'setup' (said they are set up; nothing is linked).
  var ALPACA_STEPS = ['opened', 'setup'];

  /* ---------- SnapTrade link (read-only), switched on by config.js gufoApiBase (never in Gufo Lab) ---------- */

  var GUFO_API_BASE = (function () {
    if (LAB) return ''; // Gufo Lab never calls the Gufo's server: its link is a demo
    var raw = typeof CONFIG.gufoApiBase === 'string' ? CONFIG.gufoApiBase.trim().replace(/\/+$/, '') : '';
    if (!raw) return '';
    try {
      var u = new URL(raw);
      if (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1')) return raw;
    } catch (e) { /* not an address: stays off */ }
    return '';
  })();
  // No server address (today): the Connect step stays exactly as before. Wins over alpacaClientId if both are set.
  var SNAP_ON = !!GUFO_API_BASE && typeof window.fetch === 'function';
  var SNAP_KEY = KEY_PREFIX + 'snaptrade.v1'; // { userId, userSecret }: this phone's SnapTrade user (see api-server/README.md)
  // Gufo Lab: "Link your Alpaca paper account" opens a stand-in for SnapTrade's portal and links a pretend account.
  var DEMO_ON = LAB;
  var SNAP_TIMEOUT = 20000;
  // '' (nothing to say), 'checking' (back from SnapTrade, asking the server), or a notice: 'failed', 'error',
  // 'notpaper', 'invite'. Not saved.
  var snapView = '';
  var snapBusy = false;
  // True while a person whose saved link the server can no longer see links again from the Performance tab: the
  // Connect step then offers the link button instead of the old "linked" card. Not saved; nothing is deleted.
  var relinking = false;

  /* ---------- Alpaca sign-in (OAuth), paper only, switched on by config.js alpacaClientId ---------- */

  var ALPACA_CLIENT_ID = !LAB && typeof CONFIG.alpacaClientId === 'string' ? CONFIG.alpacaClientId.trim() : '';
  var ALPACA_REDIRECT_URI = typeof CONFIG.redirectUri === 'string' ? CONFIG.redirectUri.trim() : '';
  var ALPACA_SCOPE = typeof CONFIG.alpacaScope === 'string' ? CONFIG.alpacaScope.trim() : '';
  var ALPACA_AUTHORIZE_URL = 'https://app.alpaca.markets/oauth/authorize';
  var ALPACA_ENV = 'paper'; // fixed on purpose: never live
  // No client_id (today): the Connect step stays the plain links. Nothing below runs. The SnapTrade link wins.
  var OAUTH_ON = !SNAP_ON && !!(ALPACA_CLIENT_ID && ALPACA_REDIRECT_URI);
  var OAUTH_KEY = KEY_PREFIX + 'alpaca-signin.v1'; // { state, at }: the one-time check value for the trip to Alpaca
  var OAUTH_MAX_AGE = 15 * 60 * 1000;
  var linkFailed = false; // shows "Alpaca didn't link the account" on the Connect step (not saved)

  /* ---------- Gufo Beta: the setup steps (GG-26; redone in Build 30, Sam, DECISIONS 2026-12-14 17:09; split in Build 31,
     Sam 2026-12-14: "I feel like A and B should actually be two different slides") ----------
     1 a free Alpaca account (signup), 2 full buying power, 4x (margin), 3 link it (Connect: the read-only link, as Gufo
     does it, then the 4x check from its balances; back linked, it stays on the linked view until she taps Next, Build 37,
     Sam 2026-12-14), 4 the trading engine's own secure key page (engine), 5 trade alerts (alerts), 6 All set (done, a
     checklist; Home shows the same checklist until every item is done). Steps 1 and 2 open Alpaca's own site in a new
     tab; step 4 opens bot-builder's key page, a BARE address. The phone keeps only progress, per device, in Gufo Beta's own storage (SETUP_KEY): which links were
     opened, what she said she did, and the last 4x reading (a word, with the account's last 4). Never a key, a secret or
     anything key-like: there is no key field anywhere in this app. betaKeyIntakeUrl (config.js): that page's address;
     empty = step 4 says "Coming soon".
     Build 31 keeps Build 30's store as it is: every flag means what it meant (intakeOpened, engine and engineMismatch
     were step 3's part B and are now step 4), so a phone's progress carries over with nothing to migrate. */

  var SETUP_KEY = KEY_PREFIX + 'setup.v2'; // Gufo Beta only (Builds 30 and 31)
  var OLD_SETUP_KEY = KEY_PREFIX + 'setup.v1'; // Builds 25 to 29: which step links had been opened
  var SETUP_FLAGS = ['signupOpened', 'account', 'marginOpened', 'margin', 'intakeOpened', 'engine', 'engineMismatch', 'alerts'];
  var INTAKE_URL = (function () {
    if (!BETA) return '';
    var raw = typeof CONFIG.betaKeyIntakeUrl === 'string' ? CONFIG.betaKeyIntakeUrl.trim() : '';
    if (!raw) return '';
    try {
      var u = new URL(raw);
      return u.protocol === 'https:' ? u.href : '';
    } catch (e) { return ''; } // not an address: stays "Coming soon"
  })();
  /* Step 4's hand-off (Build 32; Sam, DECISIONS 2026-12-14 17:24: "I would prefer that she only ever types one code";
     contract: docs/contracts/charts-ingest.md, last section). With config.js betaHandoff and step 3 done, "Open the
     engine's key page" first asks the server (POST /api/push/handoff, with her invite code and SnapTrade user) for a
     short-lived signed token naming her account's last 4, then opens the key page with it in the address's FRAGMENT
     (INTAKE_URL#handoff=<token>: never sent to any server, never in a Referer), so the page knows her and asks for no
     second code. The token is never saved: it lives in memory only, for the open (and a 2-minute "didn't open?"
     link), then it's dropped. 409 (not exactly one paper account): "Link just one Alpaca account in step 3 first."
     429 (the server's per-code cap: 5 tokens an hour): "Too many tries for now", and nothing opens (Build 38; the bare
     page would only ask her for a code she shouldn't need). Anything else (503, no network...): the bare page, which
     asks for the invite code Sam gave her, as before. */
  var HANDOFF_ON = BETA && SNAP_ON && !!INTAKE_URL && CONFIG.betaHandoff === true;
  var HANDOFF_TIMEOUT = 8000; // short, so the open still counts as her tap (iOS lets a page open soon after one)
  var HANDOFF_RETRY_MS = 120000;
  var HANDOFF_TOKEN = /^[A-Za-z0-9_-]{16,2048}\.[A-Za-z0-9_-]{16,256}$/;
  // Not saved: a request is out (busy); which line 1 shows after a try ('known': the page knows her; 'code': enter the
  // code); the notice from the last try ('' | 'accounts': the 409 | 'rate': the 429); the address of the last open, for
  // "Page didn't open?" (retryUrl, cleared after 2 minutes).
  var handoff = { busy: false, copy: '', notice: '', retryUrl: '', retryTimer: 0 };
  /* Step 4's key check (Build 55; Sam 2026-12-16 ~09:49: "is there a way to make it so that the app checks that the keys
     are actually connected (and therefore get rid of the "Done this already? It says connected" text)?"; contract:
     docs/contracts/charts-ingest.md, last section). With the hand-off on, step 3 linked and this phone's SnapTrade user at
     hand, step 4 asks the Gufo's server (POST /api/push/intake-status, the hand-off's body), which asks bot-builder,
     server to server: 'none' (no keys for this code and account yet), 'received' (keys in, waiting for the manual import;
     test submissions stay here for good), 'imported' (the account is being added), 'trading' (on: it trades from the next
     market day). Any of the four means the service answered: step 4 shows it and drops the self-report ("It says
     connected", "Done this already?", "Did it show ••XXXX?"); received, imported and trading count step 4 done
     (engineConnected, so the checklists and step 5's gate follow). 'unknown' or no answer (the service down, an error, no
     network): step 4 is exactly Build 54's, with the self-report. When: step 4 is shown; the app comes back in front on
     step 4; and every 15 s for 2 minutes after the key page was opened (or the app came back to step 4 after that).
     bot-builder's terms: at most one call every 15 s, ONLY while step 4 is on screen and the app in front (never in the
     background), stop at trading or after 30 minutes, and wait as long as a Retry-After (or a 503's minute) says. */
  var STATUS_ON = HANDOFF_ON;
  var INTAKE_STATES = ['none', 'received', 'imported', 'trading'];
  var INTAKE_DONE = ['received', 'imported', 'trading'];
  var INTAKE_GAP_MS = 15000; // at most one check every 15 s
  var INTAKE_POLL_MS = 120000; // keep checking for 2 minutes after the key page was opened, or the app came back to it
  var INTAKE_POLL_CAP_MS = 30 * 60000; // and never for more than 30 minutes in one visit to step 4
  var INTAKE_TIMEOUT = 12000;
  // Not saved: the latest answer ('' none yet, 'unknown', or one of INTAKE_STATES) and the account's last 4 it was for;
  // a check is out (busy; request drops a late answer); the next check's timer; when the last one went (lastAt); the
  // earliest the next may go (notBefore: a Retry-After); the poll window (until) and when this visit's polling began
  // (since); the key page was opened in this visit (opened).
  var intake = { state: '', tail: '', busy: false, request: 0, timer: 0, lastAt: 0, notBefore: 0, until: 0, since: 0, opened: false };
  // After setup, Home's "See the setup steps" or "Finish setup" walks the steps again; Back from step 3 then goes to
  // step 2 (else to Performance, which is where the link step is otherwise reached from). Not saved, except across
  // the trip to SnapTrade and back (WALK_KEY, this tab's sessionStorage: '1' or nothing).
  var setupRevisit = false;
  var WALK_KEY = KEY_PREFIX + 'setup-walk';
  // The tab a walk through the steps started from (Home, or About's "See the setup steps", Build 54): Back from its first
  // screen goes there. Not saved.
  var setupFrom = 'home';
  // Not saved: step 4's "Did it show ••XXXX?" is on screen (engineAsk); step 5's "Did it arrive?" or its tips
  // (alertsAsk: '' | 'ask' | 'tips'); step 3's latest reading of the account (equity and buying power, in memory only;
  // key: the server's handle for it, for step 3's "Check again"); step 3's "Check again" is out (recheck.busy) or
  // couldn't start (recheck.error).
  var engineAsk = false;
  var alertsAsk = '';
  var setupAcct = { request: 0, status: '', last4: '', key: '', equity: null, bp: null, currency: '' };
  var recheck = { busy: false, error: false };

  /* ---------- Trade alerts (gufo-v15; after the close since Build 23, GG-22; one per day since Build 24) ----------
     Gufo: Web Push through the Gufo's server: after the close, ONE notification for the day ("Trade Alert":
     "The Gufo closed 3 trades today: +$917.95"; api-server notify.js; Sam, DECISIONS 2026-12-08 20:42), for Sam's own code only (the card's
     switch shows only for it). Gufo Beta (GG-26 phase B, Build 26): the same switch and copy for ANY valid code; the
     server sends each linked account's day to this phone. Its tap opens Performance on that day for that account
     (#/performance?day=...&account=...), pulsing the trades closed that day; opening the app otherwise clears the badge
     and, if trades closed since the last open, goes to Performance with those cards pulsing (push/seen). Needs config.js
     vapidPublicKey and a SnapTrade link. The phone keeps only "alerts on" (a boolean); the server keeps the push
     subscription and, sealed, the SnapTrade user. Gufo Lab: the same card, but "Preview a trade alert" shows a LOCAL
     notification with sample data (no server). */

  var VAPID_KEY = (function () {
    var raw = !LAB && typeof CONFIG.vapidPublicKey === 'string' ? CONFIG.vapidPublicKey.trim() : '';
    return /^[A-Za-z0-9_-]{80,100}$/.test(raw) ? raw : '';
  })();
  var ALERTS_KEY = KEY_PREFIX + 'alerts.v1'; // '1' while trade alerts are on: the only thing kept on the phone
  var alertsView = { busy: '', note: '', warn: false }; // not saved
  // [{ day, account }] from #/performance?day=... (the day's alert, tapped), [{ trade, account }] from ?trade=... (Build
  // 23's per-trade alert) or push/seen (the trades closed since the app was last opened); pulsed once Performance has
  // loaded.
  var pendingTrades = null;
  // When an alert's tap last landed here: for a little while, push/seen's "since you last opened" list doesn't replace
  // the tapped day's trades (the tap is what Sam asked to see).
  var alertTapAt = 0;
  var TAP_WINS_MS = 30000;
  var pulse = { keys: [], until: 0 }; // the trade rows pulsing now (kept across repaints for the pulse's few seconds)

  /* ---------- State (localStorage, always wrapped) ---------- */

  function defaults() {
    // paperLinked/paperLinkedAt: Alpaca said yes to linking a paper account. A yes/no and a time, nothing else.
    // account: the paper account linked through SnapTrade, for display only: { institution, name, last4 }.
    // owner (Gufo Trader only, Build 54): is the invite code the owner's (Sam's)? true / false, as the server last said
    // (charts/list: 200 or 403 'owner'; push/seen's owner), or null (not known yet). It decides the About tab.
    return { invite: '', alpaca: '', step: 'welcome', onboarded: false, paperLinked: false, paperLinkedAt: 0, account: null, owner: null };
  }

  function cleanText(value, max) {
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
  }

  // Only what the screens show; anything else that comes along is dropped.
  function cleanAccount(a) {
    if (!a || typeof a !== 'object') return null;
    return {
      institution: cleanText(a.institution, 60),
      name: cleanText(a.name, 80),
      last4: cleanText(typeof a.last4 === 'string' ? a.last4 : a.numberLast4, 4).replace(/[^A-Za-z0-9]/g, '')
    };
  }

  var hadOldFields = false; // the saved state still carries gufo-v5's position size: save once to drop it

  function loadState() {
    var s = defaults();
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var saved = JSON.parse(raw);
        if (saved && typeof saved === 'object') {
          hadOldFields = 'risk' in saved || saved.step === OLD_RISK_STEP;
          if (typeof saved.invite === 'string') s.invite = saved.invite.slice(0, 32);
          if (ALPACA_STEPS.indexOf(saved.alpaca) !== -1) s.alpaca = saved.alpaca;
          var step = saved.step === OLD_RISK_STEP ? 'done' : saved.step;
          if (BETA && OLD_BETA_ROUTES.hasOwnProperty(step)) step = OLD_BETA_ROUTES[step]; // Build 29's steps 3 and 4: the engine's step now
          if (ONBOARDING.indexOf(step) !== -1) s.step = step;
          if (saved.paperLinked === true) {
            s.paperLinked = true;
            s.paperLinkedAt = typeof saved.paperLinkedAt === 'number' ? saved.paperLinkedAt : 0;
            s.account = cleanAccount(saved.account);
          }
          // The old simulated "connected" flag is ignored on purpose: anyone who only simulated it
          // goes back to the Connect step and sees the real Alpaca link.
          // Gufo Beta: setup may finish with a step skipped (Home's checklist then shows what is left).
          s.onboarded = saved.onboarded === true && (BETA || s.alpaca === 'setup' || s.paperLinked);
          if (BETA && s.invite && typeof saved.owner === 'boolean') s.owner = saved.owner;
        }
      }
    } catch (e) { /* storage unavailable or corrupt: run with defaults */ }
    return s;
  }

  function saveState() {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  function clearState() {
    try { window.localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
  }

  var state = loadState();
  if (hadOldFields) saveState(); // writes only the fields above: the old risk value is gone

  /* ---------- Linked paper accounts (one SnapTrade user can link several; Performance shows one at a time) ----------
     { selected, list, removed } in localStorage, labels only, never a balance: selected is the account the person
     picked (absent: the one linked most recently); list is what the server last said is linked (for the Home card);
     removed holds accounts the person just stopped tracking for an hour, because SnapTrade removes a connection in
     the background and may still list it for a moment. state.account stays the account on show (Home, Connect). */

  var ACCOUNTS_KEY = KEY_PREFIX + 'accounts.v1';
  var REMOVED_FOR = 60 * 60 * 1000;

  // The phone's handle for an account: the server's key (never SnapTrade's id), or its last 4 from an older server.
  function keyOf(a) {
    if (a && typeof a.key === 'string' && a.key) return a.key.slice(0, 40);
    return 'last4:' + cleanText(a && (a.numberLast4 || a.last4), 4);
  }

  function cleanLinked(a) {
    if (!a || typeof a !== 'object') return null;
    var c = cleanAccount(a);
    return { key: keyOf(a), institution: c.institution, name: c.name, last4: c.last4,
      linkedAt: typeof a.linkedAt === 'string' ? a.linkedAt.slice(0, 40) : '' };
  }

  function loadAccounts() {
    var out = { selected: '', list: [], removed: {} };
    try {
      var saved = JSON.parse(window.localStorage.getItem(ACCOUNTS_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        if (typeof saved.selected === 'string') out.selected = saved.selected.slice(0, 40);
        if (Array.isArray(saved.list)) out.list = saved.list.map(cleanLinked).filter(Boolean).slice(0, 8);
        if (saved.removed && typeof saved.removed === 'object') {
          Object.keys(saved.removed).slice(0, 16).forEach(function (k) {
            var at = saved.removed[k];
            if (typeof at === 'number' && Date.now() - at < REMOVED_FOR) out.removed[k.slice(0, 40)] = at;
          });
        }
      }
    } catch (e) { /* storage unavailable or corrupt: nothing remembered */ }
    return out;
  }

  function saveAccounts(store) {
    try { window.localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(store)); } catch (e) { /* ignore */ }
  }

  function clearAccounts() {
    try { window.localStorage.removeItem(ACCOUNTS_KEY); } catch (e) { /* ignore */ }
  }

  // What the server says is linked (paper only), for the Home card's "and 1 more".
  function rememberLinked(accounts) {
    var store = loadAccounts();
    store.list = accounts.map(cleanLinked).filter(Boolean).slice(0, 8);
    saveAccounts(store);
  }

  // The one linked most recently (by when its SnapTrade connection was made); null if none says.
  function newestAccount(list) {
    var best = null;
    (list || []).forEach(function (a) {
      var t = Date.parse(a && a.linkedAt);
      if (isFinite(t) && (!best || t >= Date.parse(best.linkedAt))) best = a;
    });
    return best;
  }

  // The account on show: the one picked on this phone, else the one linked most recently, else the one this phone
  // linked first (same last 4), else the first.
  function pickPerfAccount(accounts) {
    if (!accounts || !accounts.length) return null;
    var selected = loadAccounts().selected;
    var last4 = state.account && state.account.last4;
    return accounts.filter(function (a) { return selected && keyOf(a) === selected; })[0] ||
      newestAccount(accounts) ||
      accounts.filter(function (a) { return last4 && a.numberLast4 === last4; })[0] || accounts[0];
  }

  // Keep the Home and Connect labels on the account on show.
  function showAccount(a) {
    if (!a) return;
    var next = cleanAccount(a);
    if (state.account && state.account.last4 === next.last4 && state.account.name === next.name &&
        state.account.institution === next.institution) return;
    state.account = next;
    saveState();
    refresh();
  }

  /* Starting balances (config.js startingBalances, keyed by the account's last 4): Performance then shows
     "Since <label> started (<date>): equity − start" and a start line on the value chart. Gufo Lab uses its own
     sample entry (sampleStarts, below). */
  function startFor(account) {
    // Gufo Beta: its own starts (config.js betaStartingBalances, empty for now), never Gufo's Run 2.
    var map = LAB ? sampleStarts() : BETA ? CONFIG.betaStartingBalances : CONFIG.startingBalances;
    var want = account && typeof account.numberLast4 === 'string' ? account.numberLast4.toUpperCase() : '';
    if (!map || typeof map !== 'object' || !want) return null;
    var hit = null;
    Object.keys(map).forEach(function (k) { if (String(k).trim().toUpperCase() === want) hit = map[k]; });
    if (!hit || typeof hit !== 'object') return null;
    var balance = typeof hit.balance === 'number' && isFinite(hit.balance) && hit.balance > 0 ? hit.balance : null;
    var since = typeof hit.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(hit.since) ? hit.since : '';
    if (balance === null || !since) return null;
    return { balance: balance, since: since, label: cleanText(hit.label, 40) };
  }

  /* ---------- Elements ---------- */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var shell = $('#shell');
  var topbar = $('#topbar');
  var scroller = $('#scroller');
  var backBtn = $('#back');
  var wordmark = $('#wordmark');
  var stepsEl = $('#steps');
  var tabbar = $('#tabbar');
  var backdrop = $('#backdrop');
  var announcer = $('#announcer');
  var inviteForm = $('#invite-form');
  var inviteInput = $('#invite-code');
  var inviteError = $('#invite-error');

  /* ---------- Shared template (one copy of the text, used in setup and on About) ---------- */

  var tplHow = $(BETA ? '#tpl-how-beta' : '#tpl-how'); // Gufo Trader has its own How copy (Build 43, Sam 2026-12-15)

  $all('[data-slot="how"]').forEach(function (slot) {
    slot.appendChild(tplHow.content.cloneNode(true));
  });

  // Step 2's subheader (Gufo Trader only; the step never shows in Gufo or Gufo Lab): STEP2_RISK_COPY, above.
  $all('[data-step2-risk-copy]').forEach(function (el) { el.textContent = STEP2_RISK_COPY; });

  /* ---------- Routing (hash based, guarded by demo progress) ---------- */

  var current = null;

  function furthestStepIndex() {
    if (!state.invite) return 0; // welcome
    if (BETA) return ONBOARDING.length - 1; // Gufo Beta: the link (step 3) and the keys (step 4) are the gates (needsLink, needsKeys)
    if (state.alpaca !== 'setup' && !state.paperLinked) return ONBOARDING.indexOf('connect'); // up to connect
    return ONBOARDING.length - 1; // all the way to done
  }

  // Gufo Beta (Build 42, Sam 2026-12-15: "I think that we should not allow somebody to go to Step 4 until they've linked
  // their account"): steps 4 and 5 and All set need step 3's link. Without it, every way there (Next, Back, a checklist
  // row, "Finish setup", an old #/keys or #/handoff, a saved step) lands on step 3, silently.
  var BETA_NEEDS_LINK = ['engine', 'alerts', 'done'];

  function needsLink(route) {
    return BETA && BETA_NEEDS_LINK.indexOf(route) !== -1 && !gufoSees();
  }

  // Gufo Beta (Build 53, Sam 2026-12-15: "in order for the app to trade the user's account, they need to connect their
  // keys"): step 4 has no "Skip for now", and step 5 and All set need it done (engineConnected: her "It says connected"
  // and Yes). Without it, every way there (Next, Back, a checklist row, "Finish setup", a saved step) lands on step 4,
  // silently, as Build 42 does for the link. Not while there is no key page to go to (step 4's "soon").
  var BETA_NEEDS_KEYS = ['alerts', 'done'];

  function needsKeys(route) {
    return BETA && !!INTAKE_URL && BETA_NEEDS_KEYS.indexOf(route) !== -1 && !engineConnected(loadSetup());
  }

  function resolve(route) {
    var target = resolveRoute(route);
    if (needsLink(target)) return 'connect';
    return needsKeys(target) ? 'engine' : target;
  }

  function resolveRoute(route) {
    if (route === OLD_RISK_STEP) route = 'done'; // e.g. #/risk left in the address by gufo-v5
    if (BETA && OLD_BETA_ROUTES.hasOwnProperty(route)) route = OLD_BETA_ROUTES[route]; // #/keys, #/handoff: step 4
    if (state.onboarded) {
      // The Connect step stays reachable after setup: the Performance tab sends anyone not linked (yet) there.
      // Gufo Beta: so do its Overview, setup steps and All set (Home's "See the setup steps" and "Finish setup").
      if (route === 'about' && !aboutShown()) return 'home';
      return TABS.indexOf(route) !== -1 || route === 'connect' ||
        (BETA && (BETA_STEPS.indexOf(route) !== -1 || route === 'done' || route === BETA_OVERVIEW)) ? route : 'home';
    }
    var max = furthestStepIndex();
    var i = ONBOARDING.indexOf(route);
    if (i === -1) i = ONBOARDING.indexOf(state.step);
    if (i === -1) i = 0;
    return ONBOARDING[Math.min(i, max)];
  }

  // '#/performance?day=YYYY-MM-DD&account=KEY' (the day's alert, tapped) or '?trade=KEY&account=KEY' (Build 23's
  // per-trade alert): the route, and the day or trade is kept for revealTrade().
  function routeFromHash() {
    var raw = (window.location.hash || '').replace(/^#\/?/, '');
    var q = raw.indexOf('?');
    if (q === -1) return raw;
    var params = new URLSearchParams(raw.slice(q + 1));
    var day = params.get('day') || '';
    var trade = params.get('trade') || '';
    var account = (params.get('account') || '').slice(0, 40);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) pendingTrades = [{ day: day, account: account }];
    else if (trade && trade.length <= 80) pendingTrades = [{ trade: trade, account: account }];
    else return raw.slice(0, q);
    alertTapAt = Date.now();
    return raw.slice(0, q);
  }

  function navigate(route) {
    var target = resolve(route);
    var hash = '#/' + target;
    if (window.location.hash !== hash) {
      try { window.history.replaceState(null, '', hash); } catch (e) { /* ignore */ }
    }
    render(target);
  }

  function directionFor(from, to) {
    var a = ONBOARDING.indexOf(from);
    var b = ONBOARDING.indexOf(to);
    if (a !== -1 && b !== -1) return b >= a ? 'fwd' : 'back';
    if (a !== -1 && b === -1) return 'fwd';
    return 'fade';
  }

  function render(route) {
    var prev = current;
    current = route;
    if (keyPanelOpen && route !== 'engine') closeSheet(true); // Build 57: off step 4 (e.g. an alert tapped), the panel goes
    var onboarding = ONBOARDING.indexOf(route) !== -1;
    var stepIndex = ONBOARDING.indexOf(route);

    if (onboarding && !state.onboarded && state.step !== route) {
      state.step = route;
      saveState();
    }
    if (route !== 'connect') {
      linkFailed = false;
      if (snapView !== 'checking') snapView = '';
      relinking = false;
    }
    if (BETA) {
      // Connect is also reached from Performance after setup: only the setup buttons (startSetupWalk) or the steps
      // next to it make it part of a walk through the steps.
      if (TABS.indexOf(route) !== -1) setupRevisit = false;
      else if (state.onboarded && (BETA_STEPS.indexOf(route) !== -1 || route === BETA_OVERVIEW) && route !== 'connect') setupRevisit = true;
    }

    shell.classList.toggle('is-onboarding', onboarding);
    // Root colour for any strip iOS leaves unpainted at the bottom (see styles.css, html).
    document.documentElement.classList.toggle('is-onboarding', onboarding);

    var screenEl = null;
    $all('.screen', scroller).forEach(function (el) {
      var on = el.getAttribute('data-screen') === route;
      el.hidden = !on;
      if (on) screenEl = el;
    });

    // header (after setup, the Connect step has a Back to Performance and no step dots)
    backBtn.hidden = !onboarding || stepIndex <= 0;
    wordmark.hidden = onboarding;
    // Gufo Beta: its setup steps carry their own "Step N of 6" dots instead.
    stepsEl.hidden = !onboarding || state.onboarded || BETA;
    if (onboarding) {
      $all('span', stepsEl).forEach(function (dot, i) {
        dot.classList.toggle('is-done', i < stepIndex);
        dot.classList.toggle('is-current', i === stepIndex);
      });
      stepsEl.setAttribute('aria-valuenow', String(stepIndex + 1));
      stepsEl.setAttribute('aria-valuetext', 'Step ' + (stepIndex + 1) + ' of ' + ONBOARDING.length);
    }

    // tab bar
    tabbar.hidden = onboarding;
    paintNav();
    $all('.tab', tabbar).forEach(function (tab) {
      if (tab.getAttribute('data-tab') === route) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });

    refresh();

    if (prev !== route) {
      scroller.scrollTop = 0;
      topbar.classList.remove('is-scrolled');
      if (screenEl && prev) {
        playEnter(screenEl, directionFor(prev, route));
        if (route !== 'welcome') focusHeading(screenEl);
      }
      if (route === 'performance') loadPerformance(); // fetched each time the tab opens; no polling
    }
    // Step 4's key check (Build 55): asked when step 4 is shown, never off it.
    if (BETA && route === 'engine') {
      if (prev !== route) intakeVisit();
    } else if (BETA) {
      stopIntake();
    }
  }

  function playEnter(el, dir) {
    el.classList.remove('is-enter-fwd', 'is-enter-back', 'is-enter-fade');
    void el.offsetWidth; // restart the animation
    el.classList.add('is-enter-' + dir);
  }

  function focusHeading(screenEl) {
    var heading = $all('[data-focus]', screenEl).filter(function (h) { return !h.closest('[hidden]'); })[0];
    if (heading) {
      try { heading.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  /* ---------- Paint state into the screens ---------- */

  function refresh() {
    // invite
    if (document.activeElement !== inviteInput) inviteInput.value = state.invite;

    // connect screen, plain links (no client_id): start -> opened (came back from Alpaca) -> setup
    // connect screen, Alpaca sign-in (client_id set, or already linked): start (+ failed) -> linked
    // connect screen, SnapTrade (gufoApiBase set, or already linked that way): start (+ a notice) -> checking -> linked
    // connect screen, Gufo Lab: the same SnapTrade parts, start -> linked, through the demo sheet (no server)
    var snapLinked = !!(state.paperLinked && state.account);
    var snap = SNAP_ON || DEMO_ON || snapLinked;
    var signIn = !snap && (OAUTH_ON || state.paperLinked);
    var showing;
    if (snap) {
      // "Checking" first: someone linking again (relinking) may still have the old account saved.
      showing = snapView === 'checking' ? ['checking'] : snapLinked && !relinking ? ['linked'] : snapView ? ['start', snapView] : ['start'];
    } else if (signIn) {
      showing = state.paperLinked ? ['linked'] : linkFailed ? ['start', 'failed'] : ['start'];
    } else {
      showing = [state.alpaca || 'start'];
    }
    var attr = snap ? 'data-snap-show' : signIn ? 'data-oauth-show' : 'data-alpaca-show';
    $all('[data-alpaca-show], [data-oauth-show], [data-snap-show]').forEach(function (el) {
      el.hidden = !(el.getAttribute(attr) || '').split(' ').some(function (k) { return showing.indexOf(k) !== -1; });
    });
    $('#link-visual').classList.toggle('is-setup', !signIn && !snap && state.alpaca === 'setup');
    $('#link-visual').classList.toggle('is-linked', state.paperLinked && !(snap && relinking));

    // "linked" wording on the Done summary and the Home account line
    $all('[data-linked-show]').forEach(function (el) {
      el.hidden = el.getAttribute('data-linked-show') !== (state.paperLinked ? 'yes' : 'no');
    });
    // which paper account, when it was linked through SnapTrade (textContent only: it comes from the brokerage)
    var homeLine = $('#home-account-line');
    var homeSnap = $('#home-snap-account');
    if (homeLine && homeSnap) {
      homeLine.hidden = snapLinked;
      homeSnap.hidden = !snapLinked;
    }
    if (snapLinked) {
      var place = accountPlace(state.account);
      var label = state.account.last4 ? place + ' ••' + state.account.last4 : place;
      var name = state.account.name && state.account.name.toLowerCase() !== place.toLowerCase() ? state.account.name : '';
      $all('[data-snap-field="label"]').forEach(function (el) { el.textContent = label; });
      $all('[data-snap-field="name"]').forEach(function (el) { el.textContent = name; el.hidden = !name; });
    }
    var more = $('#home-accounts-more');
    if (more) {
      var others = snapLinked ? Math.max(0, linkedList().length - 1) : 0;
      more.hidden = others < 1;
      more.textContent = others ? 'And ' + others + ' more paper account' + (others === 1 ? '' : 's') +
        '. Switch between them on Performance.' : '';
    }
    var homeAnother = $('#home-link-another'); // Gufo Trader never shows it (Build 56; index.html .not-beta)
    if (homeAnother) homeAnother.hidden = !(SNAP_ON || DEMO_ON);
    var homeUnlink = $('#home-unlink'); // Gufo Trader (Build 56): Home's "Unlink this account", while one is linked
    if (homeUnlink) homeUnlink.hidden = !unlinkTarget();
    var linkedNote = $('#snap-linked-note');
    if (linkedNote) linkedNote.hidden = !linkedNote.textContent;

    var accountDot = $('#home-account-dot');
    if (accountDot) {
      accountDot.classList.toggle('dot--linked', state.paperLinked);
      accountDot.classList.toggle('dot--setup', !state.paperLinked);
    }

    $('#done-invite').textContent = state.invite || ' ';
    if (BETA) paintSetup();
    paintAlerts();
  }

  /* ---------- Gufo Beta: setup progress (Build 30) ---------- */

  // This phone's setup progress: 0/1 flags (SETUP_FLAGS), and the link-time 4x reading ('4x', '2x', 'low' or '') with the last 4 of
  // the account it was read from. Nothing else is kept, and nothing key-like ever.
  function loadSetup() {
    var out = { lever: '', leverTail: '', engineState: '', engineTail: '' };
    SETUP_FLAGS.forEach(function (k) { out[k] = 0; });
    try {
      var saved = JSON.parse(window.localStorage.getItem(SETUP_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        SETUP_FLAGS.forEach(function (k) { if (saved[k] === 1) out[k] = 1; });
        // Build 55: step 4's last "done" answer from the key check (received, imported or trading) and the account it
        // was for, so the step shows it at once next time. A word and a last 4, nothing else.
        if (INTAKE_DONE.indexOf(saved.engineState) !== -1) {
          out.engineState = saved.engineState;
          out.engineTail = cleanText(saved.engineTail, 4).replace(/[^A-Za-z0-9]/g, '');
        }
        // Build 52: only a reading taken at link time counts (leverFrom 'link'); Builds 30-51 also took one on every
        // Performance load, when open positions lower buying power, so theirs are dropped.
        if (saved.leverFrom === 'link' && (saved.lever === '4x' || saved.lever === '2x' || saved.lever === 'low')) {
          out.lever = saved.lever;
          out.leverTail = cleanText(saved.leverTail, 4).replace(/[^A-Za-z0-9]/g, '');
        }
      } else if (state.onboarded) {
        // Finished Build 29's steps: its first two links were opened, so those two steps count as done.
        var old = JSON.parse(window.localStorage.getItem(OLD_SETUP_KEY) || 'null');
        if (old && typeof old === 'object') {
          if (old.signup === 1) out.account = 1;
          if (old.margin === 1) out.margin = 1;
        }
      }
    } catch (e) { /* storage unavailable or corrupt: nothing done yet */ }
    return out;
  }

  function saveSetup(s) {
    var out = { lever: s.lever, leverTail: s.leverTail, leverFrom: s.lever ? 'link' : '' };
    if (INTAKE_DONE.indexOf(s.engineState) !== -1 && s.engineTail) { out.engineState = s.engineState; out.engineTail = s.engineTail; }
    SETUP_FLAGS.forEach(function (k) { out[k] = s[k] === 1 ? 1 : 0; });
    try { window.localStorage.setItem(SETUP_KEY, JSON.stringify(out)); } catch (e) { /* ignore */ }
  }

  function setSetup(changes) {
    var s = loadSetup();
    Object.keys(changes).forEach(function (k) { s[k] = changes[k]; });
    saveSetup(s);
    return s;
  }

  // Buying power ÷ equity: 3.5 or more reads as 4x; 1.5 to 2.5 as 2x; any other ratio as 'low' (clearly not 4x; Build
  // 52); a missing figure says nothing ('').
  function leverOf(equity, bp) {
    if (typeof equity !== 'number' || typeof bp !== 'number' || !isFinite(equity) || !isFinite(bp) || !(equity > 0)) return '';
    var r = bp / equity;
    return r >= 3.5 ? '4x' : r >= 1.5 && r <= 2.5 ? '2x' : 'low';
  }

  // Step 3's red gate (Build 52, Sam 2026-12-15: if a tester "fails to allow 4x buying power, then this section, instead
  // of turning green, turns red … and … they're not able to hit the next button"): a reading short of 4x.
  function leverShort(lever) {
    return lever === '2x' || lever === 'low';
  }

  // Step 3's red message: what the reading says. Build 52, Sam's wording via the owner seat.
  function shortMessage(lever) {
    return lever === '2x' ? 'Your account is at 2\u00d7 buying power. The Gufo needs 4\u00d7.'
      : 'Your account isn\u2019t at 4\u00d7 buying power. The Gufo needs 4\u00d7.';
  }

  // The server's handle for a linked account (api-server ACCOUNT_KEY), as /api/disconnect takes it.
  var SERVER_KEY = /^[A-Za-z0-9_-]{16}$/;

  // The 4x reading for the account on show ('' when there is none, or it was read from another account).
  function currentLever(s) {
    var tail = state.account && state.account.last4;
    return tail && s.leverTail === tail ? s.lever : '';
  }

  // An account summary from /api/performance, read by step 3 right after a link (or "Check again"): its balance in
  // memory, for the account line, and its 4x reading kept. Build 52: the ONLY place the reading is taken. Not on
  // Performance loads or later visits to step 3: open positions lower buying power, so a finished setup at 4x would
  // otherwise turn red (and Home would show "Check").
  function readSetupAccount(a) {
    if (!BETA || !a) return;
    var tail = cleanText(a.numberLast4, 4).replace(/[^A-Za-z0-9]/g, '');
    setupAcct.status = 'ok';
    setupAcct.last4 = tail;
    setupAcct.key = typeof a.key === 'string' && SERVER_KEY.test(a.key) ? a.key : '';
    setupAcct.equity = numOr(a.equity);
    setupAcct.bp = numOr(a.buyingPower);
    setupAcct.currency = typeof a.currency === 'string' && /^[A-Z]{3}$/.test(a.currency) ? a.currency : 'USD';
    var lever = leverOf(setupAcct.equity, setupAcct.bp);
    var s = loadSetup();
    if (s.lever !== lever || s.leverTail !== tail) { s.lever = lever; s.leverTail = tail; saveSetup(s); }
  }

  // Step 3, just linked (finishSnapCheck): ask the server for the account's equity and buying power (the same read-only
  // route as the Performance tab), for "Linked: your account ••XXXX · $equity · buying power $bp" and the 4x check. Step 3
  // then stays put until she taps Next (Build 37, Sam 2026-12-14: Build 31's 1.5 s auto-advance hid this view too soon).
  // Build 52: link time only (see readSetupAccount); the reading before it goes, so step 3 says "Reading your balance…".
  function loadSetupAccount() {
    if (!BETA || !SNAP_ON || snapView === 'checking' || relinking || !gufoSees()) return;
    var user = loadSnapUser();
    if (!user) return;
    var request = ++setupAcct.request;
    var want = state.account.last4;
    setupAcct.status = 'loading';
    setSetup({ lever: '', leverTail: '' });
    paintSetup();
    gufoApi('performance', { inviteCode: state.invite, userId: user.userId, userSecret: user.userSecret }).then(function (r) {
      if (request !== setupAcct.request) return;
      var accounts = r.status === 200 && Array.isArray(r.body.accounts)
        ? r.body.accounts.filter(function (a) { return a && typeof a === 'object' && a.isPaper === true; }) : [];
      // The account on show: the one picked here (after "Check again", the new link), else the newest of that last 4
      // (an old connection SnapTrade is still removing may be listed for a moment), else the first.
      var mine = accounts.filter(function (x) { return x.numberLast4 === want; });
      var selected = loadAccounts().selected;
      var a = mine.filter(function (x) { return selected && keyOf(x) === selected; })[0] || newestAccount(mine) || mine[0] || null;
      var was = currentLever(loadSetup());
      if (a) readSetupAccount(a);
      else setupAcct.status = 'error';
      paintSetup();
      var now = currentLever(loadSetup());
      if (current === 'connect' && leverShort(now) && now !== was) announce(shortMessage(now) + ' Tap Check again once it is set to 4.');
    });
  }

  function wholeMoney(n, currency) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(n);
    } catch (e) {
      return '$' + Math.round(n);
    }
  }

  // Step 3: this app can see a paper account (linked through SnapTrade, read-only).
  function gufoSees() {
    return !!(state.paperLinked && state.account);
  }

  // Step 4: does the engine have her keys? The checklists, step 4, Home and step 5's gate all read this one function.
  // Build 55: the key check's answer for the account on show when the service gave one this visit (received, imported or
  // trading: yes; none: no); otherwise her word as before ("It says connected", then "Yes" to the last 4), which a done
  // answer also sets (and a none answer clears), so it holds when the service can't be asked.
  function engineConnected(s) {
    var live = intakeLive();
    if (live) return live !== 'none';
    return s.engine === 1;
  }

  // The key check's latest answer for the account on show (one of INTAKE_STATES), or '' (none yet, 'unknown', another
  // account). A 'none' after the key page opened BARE this visit (no hand-off token: the page can't tell bot-builder who
  // she is) doesn't count, so she is never stuck: step 4 then keeps the self-report.
  function intakeLive() {
    var tail = gufoSees() ? state.account.last4 : '';
    if (!STATUS_ON || !tail || intake.tail !== tail || INTAKE_STATES.indexOf(intake.state) === -1) return '';
    return intake.state === 'none' && handoff.copy === 'code' ? '' : intake.state;
  }

  // What step 4 shows from the key check: the live answer; else the last done answer kept for this account; else
  // 'pending' while the visit's first check is out; else '' (the service hasn't answered: Build 54's self-report).
  function intakeView(s) {
    var live = intakeLive();
    if (live) return live;
    if (!STATUS_ON || !gufoSees() || relinking) return '';
    if (s.engineState && s.engineTail === state.account.last4) return s.engineState;
    return intake.busy && !intake.state ? 'pending' : '';
  }

  // Only while step 4 is on screen, the app in front, the account linked and this phone's SnapTrade user at hand.
  function intakeWatching() {
    return STATUS_ON && current === 'engine' && !document.hidden && gufoSees() && !relinking && !!loadSnapUser();
  }

  function stopIntake() {
    window.clearTimeout(intake.timer);
    intake.timer = 0;
  }

  // Ask now, or as soon as the 15 s gap (and any wait the server passed on) allows. Nothing while step 4 isn't in front.
  function askIntake() {
    stopIntake();
    if (!intakeWatching() || intake.busy) return;
    var wait = Math.max(intake.lastAt + INTAKE_GAP_MS, intake.notBefore) - Date.now();
    if (wait > 0) { intake.timer = window.setTimeout(askIntake, wait); return; }
    checkIntake();
  }

  // Still inside a poll window (2 minutes after the key page, at most 30 minutes a visit), with an answer worth
  // re-asking (none, received or imported: trading is final; 'unknown' waits for her next return to step 4).
  function intakePolling() {
    var now = Date.now();
    return !!intake.until && now < intake.until && now - intake.since < INTAKE_POLL_CAP_MS &&
      (intake.state === '' || intake.state === 'none' || intake.state === 'received' || intake.state === 'imported');
  }

  // Open (or re-open) the 2-minute poll window.
  function watchIntake() {
    var now = Date.now();
    if (!intake.since) intake.since = now;
    intake.until = Math.min(now + INTAKE_POLL_MS, intake.since + INTAKE_POLL_CAP_MS);
  }

  // Step 4 shown: one check (no polling until the key page is opened).
  function intakeVisit() {
    if (!STATUS_ON) return;
    intake.since = 0;
    intake.until = 0;
    intake.opened = false;
    askIntake();
  }

  // The key page was opened (with or without a hand-off token): check for 2 minutes while step 4 is in front.
  function intakeKeyPageOpened() {
    if (!STATUS_ON) return;
    intake.opened = true;
    watchIntake();
    askIntake();
  }

  function checkIntake() {
    var user = loadSnapUser();
    if (!intakeWatching() || !user || intake.busy) return;
    var tail = state.account.last4;
    var request = ++intake.request;
    var before = intakeView(loadSetup());
    intake.busy = true;
    intake.lastAt = Date.now();
    paintSetup(); // 'pending' on a visit's first check
    gufoApi('push/intake-status', { inviteCode: state.invite, userId: user.userId, userSecret: user.userSecret }, false, INTAKE_TIMEOUT)
      .then(function (r) {
        if (request !== intake.request) return;
        intake.busy = false;
        var b = r.body;
        var answer = r.status === 200 && INTAKE_STATES.indexOf(b.state) !== -1 ? b.state : 'unknown';
        // Honour a wait the server passed on (bot-builder's Retry-After, a 503's minute, or our own hourly cap).
        var wait = typeof b.retryAfter === 'number' && isFinite(b.retryAfter) && b.retryAfter > 0 ? Math.min(b.retryAfter, 3600) * 1000 : 0;
        if (wait) intake.notBefore = Date.now() + wait;
        intake.state = answer;
        intake.tail = tail;
        var live = intakeLive();
        if (live && gufoSees() && state.account.last4 === tail) {
          // The service answered: it replaces her word. Done keeps the answer (and her step) for next time; none clears
          // both, so a tap on "It says connected" without keys no longer counts.
          var done = live !== 'none';
          engineAsk = false;
          setSetup({ engine: done ? 1 : 0, engineMismatch: 0, engineState: done ? live : '', engineTail: done ? tail : '' });
        }
        refresh();
        var now = intakeView(loadSetup());
        if (current === 'engine' && now !== before && INTAKE_DONE.indexOf(now) !== -1) {
          var line = $('[data-engine-show="' + now + '"]');
          if (line) announce(line.textContent.trim() + (keyPanelOpen ? ' Tap Done.' : ' Tap Next.'));
        }
        // Build 57: while the key page is open in the panel she is still on it, as if just back from it: keep checking.
        if (keyPanelOpen && intake.opened) watchIntake();
        if (intakePolling()) askIntake(); // the next one after the 15 s gap
      });
  }

  // The checklist on the Overview, All set and Home, in step order; step: where "Finish setup" goes for it. Labels as
  // Sam worded them (2026-12-14, Build 35): Create account, Buying power 4×, Link account, Provide engine keys, Set up
  // trade alerts. Build 44 (Sam, 2026-12-15): "Create account" is now "Create paper account".
  function setupItems(s) {
    var lever = currentLever(s);
    var sees = gufoSees();
    return [
      { label: 'Create paper account', step: 'signup', done: s.account === 1 || sees },
      { label: 'Buying power 4×', step: 'margin', done: s.margin === 1 || lever === '4x', warn: leverShort(lever) },
      // Build 52: not done while step 3 is red (linked, but short of 4x).
      { label: 'Link account', step: 'connect', done: sees && !leverShort(lever), warn: sees && leverShort(lever), detail: sees && state.account.last4 ? '••' + state.account.last4 : '' },
      { label: 'Provide engine keys', step: 'engine', done: engineConnected(s) },
      { label: 'Set up trade alerts', step: 'alerts', done: s.alerts === 1 && alertsOn() }
    ];
  }

  // The first step with something left to do, or '' when everything is done.
  function firstUnfinished() {
    var left = setupItems(loadSetup()).filter(function (it) { return !it.done; })[0];
    return left ? left.step : '';
  }

  // Build 40 (Sam, 2026-12-14: "click on any of the bullets in the list in order to take them to that step … at most,
  // to the last step that has yet to be completed"): on the Overview, All set and Home, a done row and the FIRST
  // unfinished row are buttons that open their step (a chevron says so); the unfinished rows after it are plain,
  // dimmed and can't be tapped. A list is only rebuilt when a row changes, so a focused row keeps its focus.
  // Build 42: steps 4 and 5 stay plain until step 3 is linked, even if done before (needsLink). Build 53: step 5 also
  // stays plain until step 4 is done (needsKeys).
  function paintChecklist(s) {
    var items = setupItems(s);
    var todo = items.some(function (it) { return !it.done; });
    var first = -1;
    items.forEach(function (it, i) { if (first === -1 && !it.done) first = i; });
    var rows = items.map(function (it, i) {
      var kind = it.warn ? 'warn' : it.done ? 'done' : 'todo';
      return {
        it: it,
        n: i + 1,
        kind: kind,
        state: kind === 'warn' ? 'Check' : kind === 'done' ? (it.detail || 'Done') : 'To do',
        open: (it.done || i === first) && !needsLink(it.step) && !needsKeys(it.step)
      };
    });
    var sig = rows.map(function (r) { return [r.it.step, r.kind, r.state, r.open ? 1 : 0].join(':'); }).join('|');
    $all('[data-setup-checklist]').forEach(function (list) {
      if (list.getAttribute('data-sig') === sig) return;
      list.setAttribute('data-sig', sig);
      list.textContent = '';
      rows.forEach(function (r) {
        var li = el('li', 'setup-check-item');
        var row = el(r.open ? 'button' : 'div', 'setup-check is-' + r.kind + (r.open ? ' is-open' : ' is-locked'));
        var mark = el('span', 'setup-check-mark');
        mark.setAttribute('aria-hidden', 'true');
        if (r.kind !== 'todo') mark.appendChild(icon(r.kind === 'warn' ? 'i-alert' : 'i-check'));
        row.appendChild(mark);
        row.appendChild(el('span', 'setup-check-label', r.it.label));
        row.appendChild(el('span', 'setup-check-state', r.state));
        if (r.open) {
          row.type = 'button';
          row.setAttribute('data-setup-step', r.it.step);
          row.setAttribute('aria-label', 'Step ' + r.n + ', ' + r.it.label + ': ' + r.state + '. Open step ' + r.n + '.');
          var chev = icon('i-chev');
          chev.setAttribute('class', 'i setup-check-chev');
          row.appendChild(chev);
        } else {
          row.appendChild(el('span', 'sr-only', '. Finish the steps above first.'));
        }
        li.appendChild(row);
        list.appendChild(li);
      });
    });
    $all('[data-setup-show]').forEach(function (e) {
      e.hidden = e.getAttribute('data-setup-show') !== (todo ? 'todo' : 'done');
    });
    // Sam 12-15: the Overview's button isn't "Let's start" once setup has begun: start (nothing done), resume, done.
    var phase = !todo ? 'done' : items.some(function (it) { return it.done; }) ? 'resume' : 'start';
    $all('[data-overview-show]').forEach(function (e) {
      e.hidden = e.getAttribute('data-overview-show') !== phase;
    });
  }

  // Gufo Beta: steps 1 and 2 show their "start" parts until their link was opened (or the step was done), then their
  // "opened" parts; then step 3 (the link), step 4 (the engine's key page) and the checklists. Step 5 is painted with
  // the alerts (paintAlerts).
  function paintSetup() {
    var s = loadSetup();
    var views = {
      signup: s.signupOpened || s.account ? 'opened' : 'start',
      margin: s.marginOpened || s.margin ? 'opened' : 'start'
    };
    Object.keys(views).forEach(function (step) {
      var section = $('.beta-step[data-screen="' + step + '"]');
      if (!section) return;
      $all('[data-beta-show]', section).forEach(function (e) { e.hidden = e.getAttribute('data-beta-show') !== views[step]; });
    });

    // Step 3: linked, the account line and the 4x check (data-snap-show does the rest, in refresh).
    var sees = gufoSees() && !relinking;
    var partA = $('#beta-part-a');
    var lever = '';
    var red = false; // Build 52: linked, but short of 4x
    var linkPicture = $('#beta-link-visual'); // Build 36: this app <-> your Alpaca, solid teal once linked
    if (linkPicture) linkPicture.classList.toggle('is-linked', sees);
    var tail = sees ? state.account.last4 : '';
    var line = $('#beta-acct-line');
    var verdict = $('#beta-acct-verdict');
    if (line && verdict && sees) {
      var have = setupAcct.status === 'ok' && setupAcct.last4 === tail;
      var bits = ['Linked: your account' + (tail ? ' ••' + tail : '')];
      if (have && setupAcct.equity !== null) bits.push(wholeMoney(setupAcct.equity, setupAcct.currency));
      if (have && setupAcct.bp !== null) bits.push('buying power ' + wholeMoney(setupAcct.bp, setupAcct.currency));
      line.textContent = bits.join(' · ');
      lever = currentLever(s); // Build 52: the link-time reading only
      red = leverShort(lever);
      // Build 52: short of 4x, the box turns red with what's wrong (the fix and "Check again" are their own parts);
      // the old 2x line ("Looks like 2×…") gave way to it. Unknown (a figure missing) stays neutral.
      verdict.className = 'setup-verdict' + (lever === '4x' ? ' is-ok' : red ? ' is-bad' : '');
      verdict.textContent = lever === '4x' ? '✓ Full buying power (4×)'
        : red ? shortMessage(lever)
          : setupAcct.status === 'loading' ? 'Reading your balance…' : '';
      verdict.hidden = !verdict.textContent;
    }
    if (partA) {
      partA.classList.toggle('is-done', sees && !red);
      partA.classList.toggle('is-red', red);
    }
    if (linkPicture) linkPicture.classList.toggle('is-red', red); // Build 53: the bank's tile border red, not teal
    // The fix, "Check again" and its Continue hint (data-gate-show="red"), or a "Check again" that couldn't start.
    $all('[data-gate-show]').forEach(function (e) {
      e.hidden = !red || (e.getAttribute('data-gate-show') === 'error' && !recheck.error);
    });
    var hint = $('#beta-link-hint'); // the Continue hint: over the link button (data-snap-show="start") or "Check again"
    var linkBtn = $('#beta-snap-connect');
    if (hint && linkBtn) hint.hidden = !(red || !linkBtn.hidden);
    setButtonBusy($('#beta-recheck'), recheck.busy || (red && snapBusy));

    // Step 3's Next, once linked (Build 42: no skip; steps 4 and 5 need the link, so they have no "link first" block).
    // Build 52: red, or still reading the balance, it shows but can't be tapped.
    $all('[data-link-show]').forEach(function (e) { e.hidden = e.getAttribute('data-link-show') !== (sees ? 'done' : 'todo'); });
    var hold = sees && (red || (!lever && setupAcct.status === 'loading'));
    $all('.actions.beta-only [data-link-show="done"]').forEach(function (e) {
      if (hold) e.setAttribute('aria-disabled', 'true');
      else e.removeAttribute('aria-disabled');
      e.classList.toggle('is-held', hold);
    });

    // Step 4: the engine's key page, then her word (its Next carries data-engine-show too; Build 53: no Skip). Build 55:
    // when the key check answers, its answer instead ('check': none yet, or the first check out; 'received',
    // 'imported', 'trading': done), with no self-report.
    $all('[data-acct-tail]').forEach(function (e) { e.textContent = '••' + tail; });
    $all('[data-tail-show]').forEach(function (e) { e.hidden = e.getAttribute('data-tail-show') !== (tail ? 'known' : 'unknown'); });
    var checked = INTAKE_URL ? intakeView(s) : '';
    var engine = !INTAKE_URL ? 'soon' : checked === 'none' || checked === 'pending' ? 'check' : checked
      || (engineConnected(s) ? 'done' : engineAsk ? 'ask' : s.engineMismatch ? 'mismatch' : s.intakeOpened ? 'opened' : 'start');
    $all('[data-engine-show]').forEach(function (e) {
      e.hidden = e.getAttribute('data-engine-show').split(' ').indexOf(engine) === -1;
    });
    var waitLine = $('#beta-engine-wait'); // under the button while there is no answer yet, or none and still checking
    if (waitLine) {
      var waitText = engine !== 'check' ? '' : checked === 'pending' ? 'Checking for your keys…'
        : intakePolling() && !document.hidden ? 'Waiting for your keys. This updates by itself.' : '';
      if (waitLine.textContent !== waitText) waitLine.textContent = waitText;
      waitLine.hidden = !waitText;
    }
    var partB = $('#beta-part-b');
    if (partB) partB.classList.toggle('is-done', engine === 'done' || INTAKE_DONE.indexOf(engine) !== -1);
    ['#beta-intake', '#beta-intake-again'].forEach(function (id) {
      var a = $(id);
      if (a) a.href = INTAKE_URL || '#';
    });
    var count = $('#beta-connect-count');
    if (count) count.hidden = state.onboarded && !setupRevisit;

    paintHandoff(s);
    paintChecklist(s);
  }

  // Step 4: the switch, Send a test, "Did it arrive?" (and tips), from the same alerts code as Home's card.
  function paintSetupAlerts() {
    var section = $('.beta-step[data-screen="alerts"]');
    if (!section) return;
    var s = loadSetup();
    var avail = alertsAvailable();
    var support = alertsSupport(true);
    var on = avail && alertsShowingOn(support);
    var done = on && s.alerts === 1;
    var shows = [done ? 'done' : 'todo'];
    // Build 42: step 5 is only reached once linked (needsLink; Build 53: and once step 4 is done, needsKeys), so its
    // "First link your account" pointer is gone; a
    // linked phone that still can't have alerts (no SnapTrade user saved here) sees the switch disabled, and Maybe later.
    if (avail && !on && support === 'ok') shows.push('off');
    if (on) shows.push('on');
    if (on && !done && alertsAsk) shows.push(alertsAsk);
    $all('[data-alerts-show]', section).forEach(function (e) { e.hidden = shows.indexOf(e.getAttribute('data-alerts-show')) === -1; });
    var sw = $('#beta-alerts-switch');
    if (sw) {
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
      sw.setAttribute('aria-busy', alertsView.busy ? 'true' : 'false');
      sw.disabled = !avail || !!alertsView.busy || (!on && support !== 'ok');
    }
    var note = $('#beta-alerts-note');
    if (note) {
      var text = !avail ? '' : alertsView.note || alertsNote(support);
      note.textContent = text;
      note.hidden = !text;
      note.classList.toggle('is-warn', alertsView.note ? alertsView.warn : support !== 'ok');
    }
    setButtonBusy($('#beta-alerts-test'), alertsView.busy === 'test');
  }

  // A step's link was tapped (it opens in a new tab): remember it, then, once the link has opened, offer what's next.
  function setupLinkOpened(link) {
    var which = link.getAttribute('data-beta-link');
    var flag = { signup: 'signupOpened', margin: 'marginOpened', intake: 'intakeOpened' }[which];
    if (!flag) return;
    var s = loadSetup();
    if (s[flag]) return;
    s[flag] = 1;
    saveSetup(s);
    var screen = current;
    window.setTimeout(function () {
      refresh();
      if (current !== screen || keyPanelOpen) return; // Build 57: the panel is in front (step 4 is inert behind it)
      var scope = which === 'intake' ? $('#beta-part-b') : link.closest('.beta-step');
      var next = scope ? $all(which === 'intake' ? '[data-engine="said"]' : '[data-beta-next]', scope).filter(function (b) {
        return !b.hidden && !b.closest('[hidden]');
      })[0] : null;
      if (next) { try { next.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
      // Build 55: with the key check answering, there is nothing to tap: the step updates by itself.
      var checking = which === 'intake' && !!intakeLive();
      announce(checking ? 'Send your keys on the key page, then come back here. This step updates by itself.'
        : which === 'intake' ? 'When the key page says connected, tap It says connected.' : 'Done there? Tap the button to go on.');
    }, 400);
  }

  // Step 4's hand-off, painted: line 1's code sentence (shown only for 'code': the bare page and its own code; 'known'
  // when the page will know her), the 409 and 429 notices, the busy button and "Page didn't open?". The links keep the
  // bare address (paintSetup): a hand-off token is never put in the page.
  function paintHandoff(s) {
    var sees = gufoSees() && !relinking;
    var copy = HANDOFF_ON && sees ? handoff.copy || 'known' : 'code';
    $all('[data-handoff-show]').forEach(function (e) { e.hidden = e.getAttribute('data-handoff-show') !== copy; });
    var showNotice = HANDOFF_ON && sees && !engineConnected(s);
    var notice = $('#beta-handoff-notice');
    if (notice) notice.hidden = !(showNotice && handoff.notice === 'accounts');
    var rate = $('#beta-handoff-rate');
    if (rate) rate.hidden = !(showNotice && handoff.notice === 'rate');
    var retry = $('#beta-handoff-open');
    if (retry) retry.hidden = !handoff.retryUrl;
    setButtonBusy($('#beta-intake'), handoff.busy);
    paintKeyPanel(); // Build 57: the panel's tip and its Close / Done
  }

  // Step 4's key page with the hand-off: only with betaHandoff on, step 3 done and this phone's SnapTrade user at hand.
  function handoffApplies() {
    return HANDOFF_ON && gufoSees() && !relinking && !!loadSnapUser();
  }

  function clearHandoffRetry() {
    window.clearTimeout(handoff.retryTimer);
    handoff.retryTimer = 0;
    handoff.retryUrl = '';
  }

  /* Opens the key page in iOS's browser sheet (a new tab elsewhere), like the plain link does. The open follows the
     server's answer, so a phone that no longer counts it as her tap may block it, unseen; if this page wasn't left
     within a moment, "Page didn't open? Open it here" offers the same address for 2 minutes (that tap opens it
     directly). The address stays in memory only. */
  function openKeyPageAt(url) {
    var left = false;
    var mark = function () { left = true; };
    window.addEventListener('blur', mark);
    document.addEventListener('visibilitychange', mark);
    try { window.open(url, '_blank', 'noopener,noreferrer'); } catch (e) { /* blocked: the retry line below */ }
    clearHandoffRetry();
    window.setTimeout(function () {
      window.removeEventListener('blur', mark);
      document.removeEventListener('visibilitychange', mark);
      if (left) return;
      handoff.retryUrl = url;
      handoff.retryTimer = window.setTimeout(function () { clearHandoffRetry(); refresh(); }, HANDOFF_RETRY_MS);
      refresh();
    }, 1500);
  }

  // "Page didn't open? Open it here": the same address, opened by this tap itself (so nothing blocks it), then forgotten.
  function reopenKeyPage() {
    var url = handoff.retryUrl;
    clearHandoffRetry();
    refresh();
    if (!url) return;
    try { window.open(url, '_blank', 'noopener,noreferrer'); } catch (e) { /* nothing more to try */ }
    intakeKeyPageOpened();
  }

  // "Open the engine's key page" (or "again") with the hand-off: a fresh token each time (it is single-use). Build 57:
  // in the panel when it applies (keyPanelApplies), unless inBrowser (the panel's "Trouble?" link): the sheet, as before.
  function openKeyPage(link, inBrowser) {
    if (handoff.busy) return;
    var saved = loadSnapUser();
    if (!saved) return;
    handoff.busy = true;
    handoff.notice = '';
    clearHandoffRetry();
    refresh();
    announce('Opening the key page…');
    gufoApi('push/handoff', { inviteCode: state.invite, userId: saved.userId, userSecret: saved.userSecret }, false, HANDOFF_TIMEOUT)
      .then(function (r) {
        handoff.busy = false;
        var b = r.body;
        if (r.status === 409 && b.error === 'accounts') { // not exactly one paper account: no token, nothing opens
          handoff.notice = 'accounts';
          refresh();
          announce('Link just one Alpaca account in step 3 first.');
          return;
        }
        if (r.status === 429) { // too many tries for this code (5 tokens an hour): no token, nothing opens
          handoff.notice = 'rate';
          refresh();
          announce('Too many tries for now: wait a bit and try again (about an hour at most).');
          return;
        }
        var token = r.status === 200 && typeof b.token === 'string' && HANDOFF_TOKEN.test(b.token) ? b.token : '';
        // 503, no network or anything else: the bare page, which asks for the code Sam gave her (as before).
        handoff.copy = token ? 'known' : 'code';
        var url = token ? INTAKE_URL.split('#')[0] + '#handoff=' + token : INTAKE_URL;
        // The panel only with a token: framed without #handoff, bot-builder's page shows no form (s12, 12-16 15:10).
        if (token && !inBrowser && keyPanelApplies()) openKeyPanel(url);
        else openKeyPageAt(url);
        token = url = '';
        setupLinkOpened(link);
        intakeKeyPageOpened(); // Build 55: step 4 now checks for her keys (paused while the app is in the background)
        refresh();
      });
  }

  /* ---------- Gufo Trader: the key page inside the app (Build 57) ----------
     Sam, DECISIONS 2026-12-16 14:21: on iOS the key page opens in a browser sheet, its "Tap this link" opens Alpaca in
     that same sheet, and the natural X after copying the Secret closes both. With config.js betaKeyPagePanel on, the
     hand-off applying and Sam's OWN code (state.owner, as the server last said), step 4 shows the key page in a
     full-screen panel instead (#sheet-keypage): bot-builder's page, framed, opens Alpaca in a sheet of its own, whose X
     comes back to the key page with its pastes still there. Everyone else (Danielle's code, Sam's tester-view code, any tester, an owner
     flag not known yet): the sheet, exactly as before.
     The frame: the address the sheet would have opened (betaKeyIntakeUrl#handoff=<token>; the bare address when the
     server gives no token, as the sheet does), no sandbox (the page calls its own API), no allow list (its paste box
     reads the paste itself), no Referer. This app never reads, scripts or messages it, and keys never pass through this
     app. The token is never saved or logged: the iframe is made when the panel opens and, on close, pointed at
     about:blank and removed. Step 4 stays the screen underneath, so its key check carries on as on step 4
     (intakeWatching), and its 2-minute window stays open while the panel is (checkIntake). No swipe-to-close, and an
     unseen-trades jump to Performance waits while it is open (showUnseen), so her pastes are never lost by accident. */

  var KEY_PANEL_ON = HANDOFF_ON && CONFIG.betaKeyPagePanel === true;
  var keySheet = $('#sheet-keypage');
  var keyPanelOpen = false;

  function keyPanelApplies() {
    return KEY_PANEL_ON && !!keySheet && state.owner === true && handoffApplies();
  }

  function openKeyPanel(url) {
    var host = $('#keypage-frame');
    if (!host) { openKeyPageAt(url); return; }
    dropKeyFrame();
    var frame = document.createElement('iframe');
    frame.title = 'The engine’s key page';
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.addEventListener('load', function () { host.classList.add('is-loaded'); }); // only hides "Opening…"
    frame.src = url;
    host.appendChild(frame);
    keyPanelOpen = true;
    openSheet('keypage');
    paintKeyPanel();
  }

  // The frame leaves the page (its address held the token): about:blank first, then removed.
  function dropKeyFrame() {
    var host = $('#keypage-frame');
    if (!host) return;
    $all('iframe', host).forEach(function (frame) {
      try { frame.src = 'about:blank'; } catch (e) { /* removed below either way */ }
      host.removeChild(frame);
    });
    host.classList.remove('is-loaded');
  }

  // Closed (Close or Done, Escape, "Trouble?", or leaving step 4): back on step 4 as from the browser sheet: check
  // again (after the 15 s gap) and keep checking for 2 more minutes.
  function keyPanelClosed() {
    if (!keyPanelOpen) return;
    keyPanelOpen = false;
    dropKeyFrame();
    if (intake.opened) watchIntake();
    askIntake();
    refresh();
  }

  // Step 4's tip ("When Alpaca opens, tap X") and the panel's Close, which turns into a highlighted "Done ✓" once the key
  // check says received, imported or trading.
  function paintKeyPanel() {
    var mode = keyPanelApplies() ? 'on' : 'off';
    $all('[data-keypanel-show]').forEach(function (e) { e.hidden = e.getAttribute('data-keypanel-show') !== mode; });
    var close = $('#keypage-close');
    if (!close) return;
    var done = INTAKE_DONE.indexOf(intakeView(loadSetup())) !== -1;
    close.classList.toggle('btn--primary', done);
    close.classList.toggle('btn--secondary', !done);
    $all('[data-keypanel-close]', close).forEach(function (e) { e.hidden = e.getAttribute('data-keypanel-close') !== (done ? 'done' : 'close'); });
  }

  // "Trouble? Open it in the browser instead": the panel closes, and the key page opens the usual way with a fresh token.
  function keyPageInBrowser() {
    closeSheet(true);
    openKeyPage($('#beta-intake'), true);
  }

  // Step 4's answers: "It says connected" (then "Did it show ••XXXX?" when step 3 knows the account), Yes, No.
  function engineSaid(what) {
    var tail = gufoSees() ? state.account.last4 : '';
    if (what === 'said' && tail) {
      engineAsk = true;
      setSetup({ engineMismatch: 0 });
    } else if (what === 'said' || what === 'yes') {
      engineAsk = false;
      setSetup({ engine: 1, engineMismatch: 0 });
    } else if (what === 'no') {
      engineAsk = false;
      setSetup({ engine: 0, engineMismatch: 1 });
    } else {
      return;
    }
    refresh();
    if (engineAsk) announce('Did the key page show ••' + tail + '?');
    else if (what === 'no') announce('Tell Sam: you may have made keys for a different account.');
    else announce(gufoSees() ? 'The engine is connected. Tap Next.' : 'The engine is connected. Linking your account, step 3, is still to do.');
  }

  // Step 5's "Did it arrive?": Yes counts the step done; Not yet shows a few tips.
  function alertsArrived(yes) {
    if (yes) {
      setSetup({ alerts: 1 });
      alertsAsk = '';
      alertsView = { busy: '', note: '', warn: false };
      refresh();
      announce('Trade alerts are working. Tap Next.');
    } else {
      alertsAsk = 'tips';
      alertsView = { busy: '', note: '', warn: false }; // the tips replace "Sent."
      paintAlerts();
      announce('Check that notifications are allowed for Gufo Trader, then send another test.');
    }
  }

  // Next, "Skip ahead", "I'm in", "Done": the step after this one. Connect reached from Performance goes back there.
  function setupNext() {
    if (state.onboarded && current === 'connect' && !setupRevisit) { navigate('performance'); return; }
    var i = ONBOARDING.indexOf(current);
    if (i !== -1 && i < ONBOARDING.length - 1) navigate(ONBOARDING[i + 1]);
  }

  // Home's "See the setup steps" (the Overview) and "Finish setup", All set's "Finish it now", the Overview's "Let's
  // start" (the first unfinished step; step 1 when nothing is done or everything is).
  function startSetupWalk(step) {
    setupRevisit = state.onboarded;
    if (TABS.indexOf(current) !== -1) setupFrom = current;
    navigate(step || BETA_STEPS[0]);
  }

  /* ---------- Gufo Trader: the owner's About (Build 54) ---------- */

  function aboutShown() {
    return !BETA || state.owner === true;
  }

  function paintNav() {
    var aboutTab = $('.tab[data-tab="about"]', tabbar);
    if (aboutTab) aboutTab.hidden = !aboutShown();
    if (invitePageBtn) invitePageBtn.hidden = !invitePageShown(); // Build 56: the first slide's Invite page, owner only
  }

  // What the server just said about this code (true: the owner's; false: not), kept on the phone with the code.
  function rememberOwner(owner) {
    if (!BETA || typeof owner !== 'boolean' || !state.invite || state.owner === owner) return;
    state.owner = owner;
    saveState();
    if (current === 'about' && !aboutShown()) navigate('home');
    else paintNav();
  }

  // Not known yet (a phone set up before Build 54): ask charts/list once (no side effects; 200 or 403 'owner').
  function askOwner() {
    if (!BETA || !SNAP_ON || !state.invite || state.owner !== null) return;
    var invite = state.invite;
    gufoApi('charts/list', { inviteCode: invite }).then(function (r) {
      if (invite !== state.invite) return;
      if (r.status === 200) rememberOwner(true);
      else if (r.status === 403) rememberOwner(false);
    });
  }

  /* ---------- Gufo Trader: the owner's Invite page (Build 56) ----------
     Sam, DECISIONS 2026-12-16 10:21: an "Invite page" button at the top left of the FIRST slide, for his own code only
     (state.owner, as the server last said; never a tester's code, never while it isn't known). It asks the server for a
     fresh invite token (push/invite-token: owner only, 30 minutes) and shows, full screen, a QR code of this app's
     welcome.html#t=<token> for a guest to scan with her phone camera; there she types her full name (Build 58) and is
     shown the install steps, and her code rides to the app she installs (welcome.html, the beta build only). The token is never saved or logged, and
     closing the sheet drops it. The QR encoder (vendor/qrcode-generator.js, MIT, byte for byte qrcode-generator 2.0.4;
     its licence beside it) loads only when the sheet opens. */

  var QR_SRC = 'vendor/qrcode-generator.js';
  var INVITE_TOKEN = /^[A-Za-z0-9_-]{22}$/;
  var invitePageBtn = $('#invite-page');
  var inviteSheet = $('#sheet-invite');
  var inviteQr = { request: 0 };
  var qrLibPromise = null;
  var INVITE_QR_ERRORS = {
    owner: 'Only Sam\u2019s own code can make an invite.',
    rate: 'That\u2019s a lot of invites this hour. Try again later.',
    error: 'Couldn\u2019t make a code just now. Check your connection and try again.'
  };

  function invitePageShown() {
    // Also on the dashboard tabs for the owner, so Sam needn't replay the intro to invite someone (s2, 12-16).
    return BETA && SNAP_ON && state.owner === true && !!state.invite &&
      (current === 'welcome' || (state.onboarded && TABS.indexOf(current) !== -1));
  }

  function loadQrLib() {
    if (typeof window.qrcode === 'function') return Promise.resolve(window.qrcode);
    if (qrLibPromise) return qrLibPromise;
    qrLibPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = QR_SRC;
      s.async = true;
      s.onload = function () { if (typeof window.qrcode === 'function') resolve(window.qrcode); else reject(new Error('qr')); };
      s.onerror = function () { reject(new Error('qr')); };
      document.head.appendChild(s);
    });
    qrLibPromise.catch(function () { qrLibPromise = null; }); // a failed load can be tried again
    return qrLibPromise;
  }

  // The QR code as one SVG path: dark modules on white, inside the 4-module quiet zone the standard asks for. No markup
  // strings: elements only.
  function qrSvg(lib, text) {
    var qr = lib(0, 'M'); // version 0: the smallest that fits; M: 15% error correction
    qr.addData(text);
    qr.make();
    var n = qr.getModuleCount();
    var q = 4;
    var d = '';
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (qr.isDark(r, c)) d += 'M' + (c + q) + ' ' + (r + q) + 'h1v1h-1z';
      }
    }
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + (n + 2 * q) + ' ' + (n + 2 * q));
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var bg = document.createElementNS(ns, 'rect');
    bg.setAttribute('width', String(n + 2 * q));
    bg.setAttribute('height', String(n + 2 * q));
    bg.setAttribute('fill', '#FFFFFF');
    var marks = document.createElementNS(ns, 'path');
    marks.setAttribute('d', d);
    marks.setAttribute('fill', '#1E1433');
    svg.appendChild(bg);
    svg.appendChild(marks);
    return svg;
  }

  // view: 'busy' (asking), 'ready' (svg: the code), or one of INVITE_QR_ERRORS' keys.
  function paintInviteQr(view, svg) {
    var box = $('#invite-qr');
    if (!box) return;
    box.textContent = '';
    var ready = view === 'ready' && svg;
    var busy = view === 'busy';
    if (busy) {
      var spin = document.createElement('span');
      spin.className = 'spinner';
      spin.setAttribute('aria-hidden', 'true');
      box.appendChild(spin);
    }
    if (ready) box.appendChild(svg);
    box.classList.toggle('is-ready', !!ready);
    box.classList.toggle('is-error', !ready && !busy);
    if (ready) {
      box.setAttribute('role', 'img');
      box.setAttribute('aria-label', 'QR code for the Gufo\u2019s welcome page');
    } else {
      box.removeAttribute('role');
      box.removeAttribute('aria-label');
    }
    $('#invite-qr-say').hidden = !ready && !busy;
    var note = $('#invite-qr-note');
    note.textContent = busy ? 'Making a fresh code\u2026' : 'Good for 30 minutes, for one person.';
    note.hidden = !ready && !busy;
    var err = $('#invite-qr-error');
    err.textContent = INVITE_QR_ERRORS[view] || '';
    err.hidden = !!ready || busy;
    $('#invite-qr-again').hidden = view !== 'error' && view !== 'rate';
  }

  function makeInviteQr() {
    var request = ++inviteQr.request;
    paintInviteQr('busy');
    Promise.all([gufoApi('push/invite-token', { inviteCode: state.invite }), loadQrLib()]).then(function (out) {
      if (request !== inviteQr.request) return; // closed, or asked again
      var r = out[0];
      var token = r.status === 200 && typeof r.body.token === 'string' ? r.body.token : '';
      if (INVITE_TOKEN.test(token)) {
        // This app's own welcome page (https://09bensam.github.io/gufo-beta/welcome.html in Gufo Trader).
        paintInviteQr('ready', qrSvg(out[1], new URL('welcome.html', window.location.href).href + '#t=' + token));
        announce('QR code ready. Have them scan it with their phone camera.');
        return;
      }
      if (r.status === 403 && r.body.error === 'owner') {
        paintInviteQr('owner');
        rememberOwner(false); // the server says this isn't the owner's code: the button goes
        return;
      }
      paintInviteQr(r.status === 429 ? 'rate' : 'error');
    }, function () {
      if (request === inviteQr.request) paintInviteQr('error'); // the QR encoder didn't load
    });
  }

  function openInvitePage() {
    if (!invitePageShown() || !inviteSheet) return;
    openSheet('invite');
    makeInviteQr();
  }

  // Closing the sheet drops the code: a late answer isn't shown, and the QR leaves the page once the sheet is down.
  function dropInviteQr() {
    inviteQr.request++;
    paintInviteQr('busy');
  }

  // "Alpaca Paper": the brokerage's name, always saying Paper (only paper accounts are ever kept).
  function accountPlace(account) {
    var place = account.institution || 'Alpaca';
    return /paper/i.test(place) ? place : place + ' Paper';
  }

  function announce(text) {
    announcer.textContent = '';
    window.setTimeout(function () { announcer.textContent = text; }, 50);
  }

  /* ---------- Bottom sheets ----------
     No sheet uses these right now (the position-size sheet went with GG-17); kept for the next one. */

  var openSheetEl = null;
  var lastFocus = null;
  var closeTimer = null;

  function openSheet(id) {
    var sheet = document.getElementById('sheet-' + id);
    if (!sheet) return;
    if (openSheetEl) closeSheet(true);
    window.clearTimeout(closeTimer);
    lastFocus = document.activeElement;
    openSheetEl = sheet;
    backdrop.hidden = false;
    sheet.hidden = false;
    shell.setAttribute('inert', '');
    shell.setAttribute('aria-hidden', 'true');
    void sheet.offsetHeight; // let the browser see the start position before animating
    window.requestAnimationFrame(function () {
      backdrop.classList.add('is-open');
      sheet.classList.add('is-open');
    });
    var title = $('.sheet-title', sheet);
    window.setTimeout(function () {
      try { title.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }, 60);
  }

  function closeSheet(instant) {
    var sheet = openSheetEl;
    if (!sheet) return;
    openSheetEl = null;
    sheet.classList.remove('is-open');
    backdrop.classList.remove('is-open');
    shell.removeAttribute('inert');
    shell.removeAttribute('aria-hidden');
    if (sheet === inviteSheet) inviteQr.request++; // Build 56: a token still on its way is never shown
    if (sheet === keySheet) keyPanelClosed(); // Build 57: the key page's frame (and its token) leaves the page now
    var finish = function () {
      if (openSheetEl !== sheet) sheet.hidden = true;
      if (!openSheetEl) backdrop.hidden = true;
      if (sheet === inviteSheet && openSheetEl !== sheet) dropInviteQr();
    };
    if (instant) finish();
    else closeTimer = window.setTimeout(finish, 340);
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  /* Swipe a sheet down to dismiss it, like a native iOS sheet. */
  var drag = null;
  $all('.sheet:not(.sheet--panel)').forEach(function (sheet) { // not the key page's panel (Build 57): Close only
    sheet.addEventListener('touchstart', function (e) {
      if (sheet !== openSheetEl || e.touches.length !== 1 || sheet.scrollTop > 0) return;
      drag = { y0: e.touches[0].clientY, dy: 0, active: false };
    }, { passive: true });
    sheet.addEventListener('touchmove', function (e) {
      if (!drag || sheet !== openSheetEl) return;
      var dy = e.touches[0].clientY - drag.y0;
      if (!drag.active) {
        if (dy < -4) { drag = null; return; }
        if (dy < 10 || sheet.scrollTop > 0) return;
        drag.active = true;
        sheet.style.transition = 'none';
      }
      drag.dy = Math.max(0, dy);
      sheet.style.transform = 'translateY(' + drag.dy + 'px)';
      e.preventDefault();
    }, { passive: false });
    var end = function () {
      var d = drag;
      drag = null;
      if (!d || !d.active) return;
      sheet.style.transition = '';
      sheet.style.transform = '';
      if (d.dy > 90) closeSheet();
    };
    sheet.addEventListener('touchend', end);
    sheet.addEventListener('touchcancel', end);
  });

  /* ---------- Actions ---------- */

  var INVITE_MSG_EMPTY = 'Enter your invite code to continue.';
  var INVITE_MSG_BAD = 'That code didn’t work. Check the invite code you were sent.';
  var INVITE_MSG_RETRY = 'Couldn’t check the code just now. Try again in a moment.';
  var inviteChecking = false;
  var inviteButton = $('button[type="submit"]', inviteForm);

  function showInviteError(message) {
    inviteError.textContent = message;
    inviteError.hidden = false;
    inviteInput.classList.remove('is-invalid');
    void inviteInput.offsetWidth;
    inviteInput.classList.add('is-invalid');
    inviteInput.setAttribute('aria-invalid', 'true');
    inviteInput.focus();
  }

  // owner (Gufo Trader): what the code check said (true: the owner's code; false: another valid code); else unknown.
  function acceptInvite(code, owner) {
    state.invite = code;
    state.owner = BETA && typeof owner === 'boolean' ? owner : null;
    saveState();
    if (BETA) dropPendingInvite(); // the welcome page's code, if it left one, has done its job (Build 61)
    inviteInput.blur();
    navigate('how');
  }

  /* Gufo and Gufo Beta check the code with the server before moving on (Sam, 2026-12-10: a wrong code shouldn't
     even get to the next slide). charts/list has no side effects: 200 (Sam's code) or 403 'owner' (any other valid
     code) = valid; 403 'invite' = not a code; anything else (offline, a server hiccup) = unchecked, so stay.
     Gufo Lab's link is a demo and it calls no server: any non-empty code, as before. */
  function submitInvite(event) {
    event.preventDefault();
    if (inviteChecking) return; // a double tap while the server is asked
    var code = inviteInput.value.trim();
    if (!code) {
      showInviteError(INVITE_MSG_EMPTY);
      return;
    }
    code = code.slice(0, 32);
    if (LAB) {
      acceptInvite(code);
      return;
    }
    inviteChecking = true;
    setButtonBusy(inviteButton, true);
    gufoApi('charts/list', { inviteCode: code }).then(function (r) {
      inviteChecking = false;
      setButtonBusy(inviteButton, false);
      if (inviteInput.value.trim().slice(0, 32) !== code) return; // the field changed meanwhile: let them tap again
      var why = r.body && r.body.error;
      if (r.status === 200 || (r.status === 403 && why === 'owner')) acceptInvite(code, r.status === 200);
      else if (r.status === 403 && why === 'invite') showInviteError(INVITE_MSG_BAD);
      else showInviteError(INVITE_MSG_RETRY);
    });
  }

  /* Gufo Trader, Build 58: the code welcome.html handed over in the address (addressInvite, above), when no invite is
     saved yet. The first slide shows while the same check runs (its button says "Checking..."): valid → saved exactly
     as a typed code is and on past the code slide (acceptInvite); not a code → today's first slide, as if none came;
     unchecked (offline, a server hiccup) → the first slide with the code in the field, so one tap tries again.
     answered (Build 61, optional): told 'valid', 'wrong' or 'unchecked' once the check answers. */
  function takeAddressInvite(code, answered) {
    if (!BETA || !SNAP_ON || !code || state.invite || current !== 'welcome' || inviteChecking) return;
    inviteChecking = true;
    setButtonBusy(inviteButton, true);
    gufoApi('charts/list', { inviteCode: code }).then(function (r) {
      inviteChecking = false;
      setButtonBusy(inviteButton, false);
      var why = r.body && r.body.error;
      var valid = r.status === 200 || (r.status === 403 && why === 'owner');
      var wrong = r.status === 403 && why === 'invite';
      if (answered) answered(valid ? 'valid' : wrong ? 'wrong' : 'unchecked');
      if (state.invite || current !== 'welcome') return;
      if (valid) acceptInvite(code, r.status === 200);
      else if (!wrong && !inviteInput.value.trim()) inviteInput.value = code;
    });
  }

  /* Gufo Trader, Build 61: the code welcome.html left in this site's storage. An Android home-screen app (Chrome's,
     Samsung Internet's) shares the browser's storage for the site, unlike an iPhone's, so on any phone but an iPhone
     the welcome page also leaves her code there (PENDING_INVITE_KEY: {code, at}, the time it was left). With no invite
     saved and none in the address (that one goes first, as in Build 58), the app checks it exactly as takeAddressInvite
     does, then: valid → accepted as a typed code is, and deleted; not a code → deleted; unchecked (offline, a server
     hiccup) → kept for the next launch (the code also waits in the field). One over 7 days old, or unreadable, is
     deleted unchecked; so is one found when an invite is already saved. Also looked for when the app comes back to the
     front on its first slide (she may have opened the app before the welcome page). Gufo and Gufo Lab never touch it. */
  var PENDING_INVITE_KEY = 'gufo.beta.pending-invite.v1'; // welcome.html's PENDING_KEY: keep the two the same
  var PENDING_INVITE_MAX_MS = 7 * 24 * 60 * 60 * 1000;

  function dropPendingInvite() {
    try { window.localStorage.removeItem(PENDING_INVITE_KEY); } catch (e) { /* storage blocked: nothing kept */ }
  }

  function readPendingInvite() {
    var raw = null;
    try { raw = window.localStorage.getItem(PENDING_INVITE_KEY); } catch (e) { return ''; }
    if (raw === null) return '';
    var p = null;
    try { p = JSON.parse(raw); } catch (e) { p = null; }
    var code = p && typeof p.code === 'string' ? p.code.trim().slice(0, 32) : ''; // as a typed code is taken
    var age = p && typeof p.at === 'number' ? Date.now() - p.at : NaN;
    // A day's grace for a phone clock that was set back; anything else out of range goes unchecked.
    if (!code || !(age > -24 * 60 * 60 * 1000 && age <= PENDING_INVITE_MAX_MS)) {
      dropPendingInvite();
      return '';
    }
    return code;
  }

  function takePendingInvite() {
    if (!BETA || !SNAP_ON || inviteChecking) return;
    if (state.invite) { dropPendingInvite(); return; } // she has a code already: nothing to hand over
    if (current !== 'welcome') return;
    var code = readPendingInvite();
    if (!code) return;
    takeAddressInvite(code, function (answer) {
      if (answer !== 'unchecked') dropPendingInvite();
    });
  }

  /* The Alpaca links open Alpaca's own site in a new tab (on an iPhone home-screen app, in iOS's browser
     sheet on top of the Gufo). The Gufo only remembers that the person went there, so the screen
     underneath can ask "Finished?" when they come back. Nothing is linked and nothing is sent anywhere. */
  function wentToAlpaca(link) {
    $('#alpaca-again').href = link.href; // "open Alpaca again" goes back to the same page
    if (state.alpaca) return;
    state.alpaca = 'opened';
    saveState(); // right away, in case iOS drops the app while Alpaca is open
    // Let the link open first, then switch the screen underneath.
    window.setTimeout(function () {
      showConnectChange('Welcome back. Finished setting up your Alpaca account?');
    }, 400);
  }

  function confirmSetup() {
    state.alpaca = 'setup';
    saveState();
    showConnectChange('Paper account set up. Not linked to the Gufo yet.');
    try { $('#connect-continue').focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  function showConnectChange(message) {
    refresh();
    if (current !== 'connect') return;
    var screenEl = $('[data-screen="connect"]', scroller);
    scroller.scrollTop = 0;
    playEnter(screenEl, 'fade');
    if (state.alpaca === 'opened') focusHeading(screenEl);
    announce(message);
  }

  /* Alpaca sign-in (only with a client_id in config.js). "Connect" sends THIS window to Alpaca's sign-in
     page, not a new tab: an iPhone home-screen app gets its own storage back only when the trip starts and
     ends in the same window. A fresh random check value ("state") is saved first and must come back
     unchanged within 15 minutes, so a link someone else started can't land here. */

  function randomState() {
    var bytes = new Uint8Array(32);
    window.crypto.getRandomValues(bytes);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return window.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function authorizeUrl(checkValue) {
    var params = [
      ['response_type', 'code'],
      ['client_id', ALPACA_CLIENT_ID],
      ['redirect_uri', ALPACA_REDIRECT_URI],
      ['state', checkValue],
      ['env', ALPACA_ENV]
    ];
    if (ALPACA_SCOPE) params.push(['scope', ALPACA_SCOPE]);
    return ALPACA_AUTHORIZE_URL + '?' + params.map(function (p) {
      return encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1]);
    }).join('&');
  }

  function clearPendingSignIn() {
    try { window.localStorage.removeItem(OAUTH_KEY); } catch (e) { /* ignore */ }
  }

  // Read the saved check value and forget it, whatever happens next.
  function takePendingSignIn() {
    var saved = null;
    try { saved = JSON.parse(window.localStorage.getItem(OAUTH_KEY) || 'null'); } catch (e) { saved = null; }
    clearPendingSignIn();
    return saved && typeof saved === 'object' ? saved : null;
  }

  function connectAlpaca() {
    if (!OAUTH_ON) return;
    var url = '';
    try {
      var checkValue = randomState();
      var record = JSON.stringify({ state: checkValue, at: Date.now() });
      window.localStorage.setItem(OAUTH_KEY, record);
      // No storage, no way to check the answer: don't send anyone off on a trip that can't link.
      if (window.localStorage.getItem(OAUTH_KEY) === record) url = authorizeUrl(checkValue);
    } catch (e) { url = ''; }
    if (!url) {
      linkFailed = true;
      showConnectChange("Alpaca didn't link the account. Try again?");
      return;
    }
    window.location.assign(url);
  }

  // Back from Alpaca: 'linked', 'failed', or null (sign-in switched off: just tidy up, show nothing).
  function finishAlpacaReturn(back) {
    var saved = takePendingSignIn();
    if (!OAUTH_ON) return null;
    var age = saved && typeof saved.at === 'number' ? Date.now() - saved.at : -1;
    var stateOk = !!(saved && typeof saved.state === 'string' && saved.state.length >= 32 &&
      back.state === saved.state && age >= 0 && age < OAUTH_MAX_AGE);
    if (back.gotCode && !back.gotError && stateOk) {
      state.paperLinked = true;
      state.paperLinkedAt = Date.now();
      linkFailed = false;
      saveState();
      return 'linked';
    }
    linkFailed = true;
    return 'failed';
  }

  // A trip to Alpaca that never came back leaves its check value behind: drop it once it is too old to use.
  function dropStalePendingSignIn() {
    try {
      var saved = JSON.parse(window.localStorage.getItem(OAUTH_KEY) || 'null');
      if (saved && !(typeof saved.at === 'number' && Date.now() - saved.at < OAUTH_MAX_AGE)) clearPendingSignIn();
    } catch (e) { clearPendingSignIn(); }
  }

  /* SnapTrade link, READ-ONLY (only with gufoApiBase in config.js). "Link" asks the Gufo's server for a
     Connection Portal address and sends THIS window there (same reason as above: an iPhone home-screen app gets its
     storage back only when the trip starts and ends in the same window). SnapTrade sends it back to the Pages
     address; the app then asks the server which account got linked. Errors stay friendly and never technical. */

  var SNAP_MESSAGES = {
    failed: "SnapTrade didn't link an account. Try again?",
    error: "The Gufo couldn't reach SnapTrade just now. Try again in a moment.",
    notpaper: "That wasn't a paper account, so the Gufo let it go. This prototype works with Alpaca paper accounts only.",
    invite: "That invite code can't link an account. Check the code you were given."
  };

  function loadSnapUser() {
    try {
      var saved = JSON.parse(window.localStorage.getItem(SNAP_KEY) || 'null');
      if (saved && typeof saved.userId === 'string' && typeof saved.userSecret === 'string') {
        return { userId: saved.userId, userSecret: saved.userSecret };
      }
    } catch (e) { /* none */ }
    return null;
  }

  // Saved and read back, or false: no storage means the trip could never be matched when it comes back.
  function saveSnapUser(user) {
    try {
      var record = JSON.stringify({ userId: user.userId, userSecret: user.userSecret });
      window.localStorage.setItem(SNAP_KEY, record);
      return window.localStorage.getItem(SNAP_KEY) === record;
    } catch (e) { return false; }
  }

  function clearSnapUser() {
    try { window.localStorage.removeItem(SNAP_KEY); } catch (e) { /* ignore */ }
  }

  // POST to the Gufo's server. Always resolves to { status, body }; status 0 = no answer (offline, timeout).
  // The secret travels only in this JSON body, never in an address.
  function gufoApi(route, payload, keepalive, timeoutMs) {
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? window.setTimeout(function () { controller.abort(); }, timeoutMs || SNAP_TIMEOUT) : 0;
    var done = function (result) { window.clearTimeout(timer); return result; };
    var request;
    try {
      request = window.fetch(GUFO_API_BASE + '/api/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        keepalive: !!keepalive,
        signal: controller ? controller.signal : undefined
      });
    } catch (e) {
      return Promise.resolve(done({ status: 0, body: {} }));
    }
    return request.then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        return done({ status: res.status, body: body && typeof body === 'object' ? body : {} });
      });
    }, function () { return done({ status: 0, body: {} }); });
  }

  function portalAddressOk(value) {
    if (typeof value !== 'string') return false;
    try {
      var u = new URL(value);
      return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1');
    } catch (e) { return false; }
  }

  function setButtonBusy(btn, on) {
    if (!btn) return;
    btn.disabled = on;
    btn.setAttribute('aria-busy', on ? 'true' : 'false');
    var spin = $('.spinner', btn);
    if (spin) spin.hidden = !on;
    $all('[data-busy-label]', btn).forEach(function (el) {
      el.hidden = el.getAttribute('data-busy-label') !== (on ? 'busy' : 'idle');
    });
  }

  // Every button that opens SnapTrade: Connect's link button and the "Link another account" buttons.
  function setSnapBusy(on) {
    snapBusy = on;
    $all('#snap-connect, [data-snap-button]').forEach(function (btn) { setButtonBusy(btn, on); });
  }

  function showSnapNotice(kind) {
    snapView = kind;
    setSnapBusy(false);
    showConnectChange(SNAP_MESSAGES[kind] || SNAP_MESSAGES.error);
  }

  // another: "Link another account" from Performance or Home. The same /api/connect with this phone's saved user:
  // SnapTrade adds a connection to that user (the free plan has 5). If it can't start, the Connect step says why.
  function linkSnapTrade(another) {
    if (!SNAP_ON || snapBusy) return;
    setSnapBusy(true);
    var saved = loadSnapUser();
    var payload = { inviteCode: state.invite };
    if (saved) { payload.userId = saved.userId; payload.userSecret = saved.userSecret; }
    if (BETA) payload.app = 'beta'; // the server sends SnapTrade's trip back to /gufo-beta/, not to Gufo
    gufoApi('connect', payload).then(function (r) {
      var b = r.body;
      if (r.status === 200 && typeof b.userId === 'string' && typeof b.userSecret === 'string' && portalAddressOk(b.redirectURI)) {
        if (saveSnapUser(b)) {
          if (BETA) rememberWalk(current === 'connect' && setupRevisit); // back from SnapTrade: still walking the steps?
          window.location.assign(b.redirectURI); // stays "Opening SnapTrade..." while the page leaves
          return;
        }
      }
      if (another === true && current !== 'connect') {
        relinking = true;
        navigate('connect');
      }
      showSnapNotice(r.status === 403 && b.error === 'invite' ? 'invite' : 'error');
    });
  }

  function linkAnother() {
    if (DEMO_ON) { openDemoLink(); return; }
    linkSnapTrade(true);
  }

  function linkedList() {
    return LAB ? labAccounts() : loadAccounts().list;
  }

  // Forget this phone's SnapTrade user on the server too (frees one of the free plan's slots). Best effort.
  function unlinkSnapUser(user, invite) {
    if (!SNAP_ON || !user) return;
    gufoApi('unlink', { inviteCode: invite, userId: user.userId, userSecret: user.userSecret }, true);
  }

  /* Step 3's "Check again" (Build 52, Gufo Beta). SnapTrade reads an account fresh only when it is linked (on the free
     plan it then refreshes once a day), so after she sets 4x in Alpaca a fresh reading needs a NEW link: this removes
     the account's one SnapTrade connection (/api/disconnect, as "Stop tracking" does; Alpaca itself is never touched),
     forgets it on this phone, then starts the same link as "Link your Alpaca account". Back linked, step 3 reads the
     balance again: 4x turns it green, still short of 4x red again. Not marked "removed" (unlike Stop tracking): if
     SnapTrade gave the new link the same account, it must not be hidden; the new link is picked as the newest. */
  function recheckLink() {
    if (!BETA || !SNAP_ON || snapBusy || recheck.busy || !gufoSees()) return;
    var user = loadSnapUser();
    var tail = state.account.last4;
    var store = loadAccounts();
    var mine = store.list.filter(function (b) { return b.last4 === tail && SERVER_KEY.test(b.key); });
    var key = setupAcct.last4 === tail && setupAcct.key ? setupAcct.key
      : (mine.filter(function (b) { return b.key === store.selected; })[0] || newestAccount(mine) || mine[0] || {}).key || '';
    recheck.error = false;
    if (!user || !key) { recheck.error = true; paintSetup(); return; }
    recheck.busy = true;
    setSnapBusy(true);
    paintSetup();
    gufoApi('disconnect', { inviteCode: state.invite, userId: user.userId, userSecret: user.userSecret, accountKey: key }).then(function (r) {
      recheck.busy = false;
      setSnapBusy(false);
      var gone = (r.status === 200 && r.body.ok === true) || (r.status === 404 && r.body.error === 'unknown_account');
      if (!gone && !(r.status === 404 && r.body.error === 'unknown_user')) {
        recheck.error = true;
        paintSetup();
        announce("The Gufo couldn't check again just now. Try again in a moment.");
        return;
      }
      if (!gone) clearSnapUser(); // SnapTrade no longer knows this phone's user: the link starts a new one
      var removed = gone && Array.isArray(r.body.removed) ? r.body.removed : [];
      var next = loadAccounts();
      next.list = gone ? next.list.filter(function (b) { return b.key !== key && removed.indexOf(b.last4) === -1; }) : [];
      if (next.selected === key || !gone) next.selected = '';
      saveAccounts(next);
      if (next.list.length) state.account = cleanAccount(newestAccount(next.list) || next.list[0]);
      else { state.paperLinked = false; state.account = null; }
      saveState();
      setSetup({ lever: '', leverTail: '' }); // the old reading goes with the old link
      setupAcct = { request: setupAcct.request + 1, status: '', last4: '', key: '', equity: null, bp: null, currency: '' };
      perf.request++;
      perf.data = null;
      perf.status = 'idle';
      snapView = '';
      refresh();
      linkSnapTrade(); // this window goes to SnapTrade; if it can't start, step 3 says why, with the link button
    });
  }

  // Back from SnapTrade: ask the server which account got linked. A fresh link can take a moment to show up,
  // so after SUCCESS an empty list is asked again a few times before giving up.
  // Back from SnapTrade: ask the server which account got linked. A fresh link can take a moment to show up,
  // so after SUCCESS a missing new account is asked for again a few times before giving up. With accounts already
  // linked ("Link another account"), the new one is the paper account this phone hadn't seen, else the one linked
  // most recently; it becomes the account on show.
  function checkSnapAccounts(status, attempt) {
    var saved = loadSnapUser();
    if (!saved) { finishSnapCheck('failed'); return; }
    gufoApi('accounts', { inviteCode: state.invite, userId: saved.userId, userSecret: saved.userSecret }).then(function (r) {
      var accounts = r.status === 200 && Array.isArray(r.body.accounts)
        ? r.body.accounts.filter(function (a) { return a && typeof a === 'object'; }) : null;
      if (accounts) {
        var store = loadAccounts();
        var known = store.list.map(function (a) { return a.key; });
        var hadLink = !!(state.paperLinked && state.account);
        var live = accounts.filter(function (a) { return a.isPaper !== true; });
        var paper = accounts.filter(function (a) { return a.isPaper === true && !store.removed[keyOf(a)]; });
        var fresh = paper.filter(function (a) {
          if (known.length) return known.indexOf(keyOf(a)) === -1;
          return !(hadLink && state.account.last4 && a.numberLast4 === state.account.last4); // linked before this build
        });
        if (paper.length) {
          // Paper only (CLAUDE.md non-negotiable 1): a live account linked next to paper ones is let go at once,
          // just its own connection.
          live.forEach(function (a) {
            if (typeof a.key === 'string' && a.key) {
              gufoApi('disconnect', { inviteCode: state.invite, userId: saved.userId, userSecret: saved.userSecret, accountKey: a.key }, true);
            }
          });
          if (!fresh.length && hadLink && !live.length && status === 'SUCCESS' && attempt < 3) {
            window.setTimeout(function () { checkSnapAccounts(status, attempt + 1); }, 1500 * (attempt + 1));
            return;
          }
          var pick = fresh.length ? (newestAccount(fresh) || fresh[fresh.length - 1]) : pickPerfAccount(paper);
          rememberLinked(paper);
          if (fresh.length) {
            var next = loadAccounts();
            next.selected = keyOf(pick);
            saveAccounts(next);
          }
          state.paperLinked = true;
          state.paperLinkedAt = Date.now();
          state.account = cleanAccount(pick);
          saveState();
          if (live.length && !fresh.length) finishSnapCheck('notpaper');
          else finishSnapCheck('linked', hadLink && !fresh.length);
        } else if (live.length) {
          // Nothing but a live account: let it all go at once (the phone had no paper account to keep).
          unlinkSnapUser(saved, state.invite);
          clearSnapUser();
          finishSnapCheck('notpaper');
        } else if (status === 'SUCCESS' && attempt < 3) {
          window.setTimeout(function () { checkSnapAccounts(status, attempt + 1); }, 1500 * (attempt + 1));
        } else {
          finishSnapCheck('failed');
        }
        return;
      }
      if (r.status === 404 && r.body.error === 'unknown_user') {
        clearSnapUser();
        finishSnapCheck('failed');
      } else {
        finishSnapCheck(r.status === 403 && r.body.error === 'invite' ? 'invite' : 'error');
      }
    });
  }

  // noNew: an existing link came back without a new account (abandoned, or SnapTrade kept the same connection).
  function finishSnapCheck(result, noNew) {
    if (result !== 'linked') { showSnapNotice(result); return; }
    snapView = '';
    relinking = false;
    perf.data = null; // a new link: the next Performance visit starts fresh
    var note = $('#snap-linked-note');
    if (note) note.textContent = noNew ? 'No new paper account came through this time. You can try again from Performance.' : '';
    showConnectChange(noNew ? 'No new paper account came through. The Gufo still shows ••' + state.account.last4 + '.'
      : 'Paper account linked. Read-only: ' + (BETA ? 'this app' : 'the Gufo') + ' can see it, never trade it.');
    var card = $('#snap-linked-card');
    card.classList.remove('is-new');
    void card.offsetWidth;
    card.classList.add('is-new');
    try { $(BETA ? '.actions.beta-only [data-link-show="done"]' : '#connect-continue').focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    if (BETA) loadSetupAccount(); // step 3: the new link's balance, for the 4x check; it stays put until Next
  }

  // Gufo Beta: whether this tab was walking the setup steps when it left for SnapTrade (so Connect, after setup, comes
  // back as step 3 and not as Performance's link page). sessionStorage: this tab only, gone when it closes.
  function rememberWalk(walking) {
    try {
      if (walking) window.sessionStorage.setItem(WALK_KEY, '1');
      else window.sessionStorage.removeItem(WALK_KEY);
    } catch (e) { /* ignore */ }
  }

  function takeWalk() {
    var walking = false;
    try {
      walking = window.sessionStorage.getItem(WALK_KEY) === '1';
      window.sessionStorage.removeItem(WALK_KEY);
    } catch (e) { /* ignore */ }
    return walking;
  }

  /* ---------- Gufo Lab: the dummy link ----------
     "Link your Alpaca paper account" opens a sheet standing in for SnapTrade's Connection Portal; "Simulate" saves a
     pretend paper account (Alpaca Paper ••DEMO) in Gufo Lab's own storage. No server, no SnapTrade, no request of any
     kind. "Replay the intro" forgets it like any link. */

  var DEMO_ACCOUNT = { institution: 'Alpaca Paper', name: '', last4: 'DEMO' };
  // "Link another account" in Gufo Lab adds a second demo account: idle, like a paper account nothing trades.
  var DEMO_SECOND = { institution: 'Alpaca Paper', name: '', last4: 'DEM2' };

  // Gufo Lab's linked demo accounts (its own storage); a Build 12 demo link counts as the first.
  function labAccounts() {
    var list = loadAccounts().list.filter(function (a) { return /^demo-/.test(a.key); });
    if (!list.length && state.paperLinked && state.account) {
      list = [{ key: 'demo-' + (state.account.last4 || DEMO_ACCOUNT.last4), institution: DEMO_ACCOUNT.institution, name: '',
        last4: state.account.last4 || DEMO_ACCOUNT.last4, linkedAt: new Date(state.paperLinkedAt || Date.now()).toISOString() }];
    }
    return list;
  }

  function openDemoLink() {
    if (DEMO_ON) openSheet('demo-link');
  }

  function simulateDemoLink() {
    if (!DEMO_ON) return;
    var list = labAccounts();
    var another = state.paperLinked && list.length > 0;
    var has = function (last4) { return list.some(function (a) { return a.last4 === last4; }); };
    var last4 = !has(DEMO_ACCOUNT.last4) ? DEMO_ACCOUNT.last4 : !has(DEMO_SECOND.last4) ? DEMO_SECOND.last4 : '';
    if (last4) {
      list.push({ key: 'demo-' + last4, institution: DEMO_ACCOUNT.institution, name: '', last4: last4, linkedAt: new Date().toISOString() });
    }
    var pick = list[list.length - 1];
    var store = loadAccounts();
    store.list = list;
    store.selected = pick.key;
    saveAccounts(store);
    state.paperLinked = true;
    state.paperLinkedAt = Date.now();
    state.account = cleanAccount(pick);
    saveState();
    snapView = '';
    perf.request++; // a new link: the next Performance visit starts fresh
    perf.data = null;
    closeSheet();
    if (another && current !== 'connect') {
      // From Performance or Home: stay there, now showing the new demo account.
      refresh();
      if (current === 'performance') loadPerformance();
      announce('Demo account ••' + pick.last4 + ' linked. Nothing is connected.');
      return;
    }
    showConnectChange('Demo link made. Nothing is connected.');
    var card = $('#snap-linked-card');
    card.classList.remove('is-new');
    void card.offsetWidth;
    card.classList.add('is-new');
    try { $('#connect-continue').focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  /* ---------- Performance: the linked paper account's own numbers ----------
     Read-only, through the Gufo's server (/api/performance). Fetched when the tab opens and on Refresh; no polling.
     Kept in memory only (never saved on the phone). Every value is put on screen with textContent. Nothing here is
     a backtest and nothing is made up: a part SnapTrade didn't give (e.g. the value history) simply isn't shown. */

  var PERF_ORDERS_SHOWN = 8;
  var PERF_TRADES_SHOWN = 10;
  // status: 'idle' | 'loading' | 'ok' | 'error' (couldn't load) | 'gone' (the server can't see a linked paper account)
  // data: { accounts: [every linked paper account's summary], fetchedAt }; the one on show is pickPerfAccount's.
  var perf = { status: 'idle', data: null, request: 0, showAllOrders: false, showAllTrades: false };

  /* ---------- GG-23: per-trade charts ----------
     Gufo (stable): after Performance loads, the phone asks the Gufo's server which of Sam's trades have a chart
     (/api/charts/list: bot-builder's Run 2 trades and bars, personal-use market data, so the server answers Sam's own
     invite code ONLY). A trade it lists, matched by trades.js chartMatches (symbol, New York date, order in the day),
     gets a "Chart" link that opens chart.js's full-screen chart. Any other code gets 403: no links, no message, and
     the phone stops asking for this session. The list lives in memory only; nothing is saved.
     Gufo Lab: no call; its sample trades open the LSCC demo chart instead. */
  var CHARTS_ON = !LAB && SNAP_ON;
  // owner: null (not asked yet), true (the list answered: Sam's own code), false (403). It also decides whether the
  // Trade alerts switch shows (GG-22: in Gufo, for Sam's own code only). why: the 403's reason, 'owner' (a valid code
  // that isn't Sam's) or 'invite' (not a code); Gufo Beta shows the switch for any valid code (GG-26 phase B).
  var charts = { days: null, denied: '', gone: {}, request: 0, owner: null, why: '' };

  function loadCharts() {
    if (!CHARTS_ON || !state.invite || !window.GufoChart || !window.GufoChart.openTrade) return;
    if (charts.denied === state.invite) return;
    var request = ++charts.request;
    var invite = state.invite;
    gufoApi('charts/list', { inviteCode: invite }).then(function (r) {
      if (request !== charts.request || invite !== state.invite) return;
      var had = !!charts.days;
      if (r.status === 403) {
        charts.denied = invite; // not the owner's code (or no longer a code): quietly no charts
        charts.days = null;
        charts.owner = false;
        charts.why = r.body.error === 'owner' ? 'owner' : 'invite';
        rememberOwner(false);
      } else if (r.status === 200 && Array.isArray(r.body.days)) {
        charts.days = r.body.days.filter(function (d) { return d && typeof d === 'object'; });
        charts.owner = true;
        rememberOwner(true);
      } else {
        return; // offline or a server hiccup: keep what is on screen
      }
      paintAlerts();
      if (perf.data && (had || charts.days)) paintPerformance();
    });
  }

  function forgetCharts() {
    charts.request++;
    charts.days = null;
    charts.denied = '';
    charts.gone = {};
    charts.owner = null;
    charts.why = '';
  }

  // tradeKey → {date, id} for the trade record's rows that open a chart; null when none do.
  function chartLinks(account, record) {
    if (!account || !record || !window.GufoChart || !window.GufoTrades || !window.GufoTrades.tradeKey) return null;
    if (LAB) { // Lab's sample record: every closed trade opens the LSCC demo (Lab's dev tools included)
      if (!account.sample || !window.GufoChart.openDemo) return null;
      var demo = {};
      record.trades.forEach(function (tr) { demo[window.GufoTrades.tradeKey(tr)] = { demo: true }; });
      return demo;
    }
    if (!CHARTS_ON || !charts.days || !window.GufoTrades.chartMatches) return null;
    var links = window.GufoTrades.chartMatches(record, charts.days, account.numberLast4);
    Object.keys(links).forEach(function (k) { if (charts.gone[links[k].id]) delete links[k]; });
    return links;
  }

  function openChartRow(row) {
    if (!window.GufoChart) return;
    if (LAB) {
      if (window.GufoChart.openDemo) window.GufoChart.openDemo({ inviteCode: state.invite, from: row });
      return;
    }
    if (!window.GufoChart.openTrade) return;
    window.GufoChart.openTrade({
      inviteCode: state.invite,
      date: row.getAttribute('data-chart-date'),
      id: row.getAttribute('data-chart-id'),
      tail: row.getAttribute('data-chart-tail') || '',
      symbol: row.getAttribute('data-chart-symbol'),
      from: row,
      // The server had no chart for it after all (or won't show it): drop the link, quietly.
      onMissing: function (id) { charts.gone[id] = true; paintPerformance(); }
    });
  }

  function perfLinked() {
    if (DEMO_ON) return !!(state.paperLinked && state.account); // Gufo Lab: the demo link
    return SNAP_ON && !!(state.paperLinked && state.account) && !!loadSnapUser();
  }

  function loadPerformance() {
    if (DEMO_ON) { loadSamplePerformance(); return; }
    var user = perfLinked() ? loadSnapUser() : null;
    var request = ++perf.request;
    if (!user) {
      perf.status = 'idle';
      perf.data = null;
      paintPerformance();
      return;
    }
    perf.status = 'loading';
    paintPerformance();
    gufoApi('performance', { inviteCode: state.invite, userId: user.userId, userSecret: user.userSecret }).then(function (r) {
      if (request !== perf.request) return; // a newer request is on its way
      var removed = loadAccounts().removed;
      var accounts = r.status === 200 && Array.isArray(r.body.accounts)
        ? r.body.accounts.filter(function (a) { return a && typeof a === 'object' && a.isPaper === true && !removed[keyOf(a)]; }) : null;
      if (accounts && accounts.length) {
        perf.data = { accounts: accounts, fetchedAt: r.body.fetchedAt };
        perf.status = 'ok';
        rememberLinked(accounts);
        showAccount(pickPerfAccount(accounts));
      } else if (accounts || (r.status === 404 && r.body.error === 'unknown_user')) {
        perf.data = null;
        perf.status = 'gone';
      } else {
        perf.status = 'error'; // keeps any numbers already on screen, with a note
      }
      paintPerformance();
      announce(perf.status === 'ok' ? 'Paper account updated.' : perf.status === 'error'
        ? "The Gufo couldn't load your paper account just now." : "The Gufo can't see your paper account right now.");
      revealTrade();
      if (perf.status === 'ok') loadCharts(); // GG-23: which trades have a chart (Sam's own code only)
    });
  }

  /* Gufo Lab: the same screen, filled with SAMPLE accounts (made up for design; never fetched, never real). The
     screen says so at the top ("Sample data · not a real account") and at the foot. A short pause stands in for the
     fetch so the loading state can be seen. ••DEMO is a Run-2-like record: it starts at $30,000 (its sample
     starting balance, sampleStarts), six round-trip shorts, one short still open. ••DEM2 (Link another account) is
     an idle $100,000 account with nothing traded. */

  var SAMPLE_START = 30000;
  var SAMPLE_DAYS = 21; // the sample run started 20 days ago
  var SAMPLE_FILLS = [ // days ago, time ('now' = an hour ago), side, symbol, qty, price
    [12, '9:45', 'SELL_SHORT', 'ACME', 100, 41.20], [12, '15:45', 'BUY_COVER', 'ACME', 100, 40.35],
    [10, '10:02', 'SELL_SHORT', 'OWLS', 30, 88.40], [10, '11:14', 'BUY_COVER', 'OWLS', 30, 89.70],
    [8, '9:51', 'SELL_SHORT', 'NOVA', 120, 24.05], [8, '9:52', 'SELL_SHORT', 'NOVA', 40, 24.02],
    [8, '13:20', 'BUY_COVER', 'NOVA', 160, 23.10],
    [6, '10:30', 'SELL_SHORT', 'GRVY', 50, 52.10], [6, '15:45', 'BUY_COVER', 'GRVY', 50, 52.40],
    [3, '9:40', 'SELL_SHORT', 'ACME', 80, 43.00], [3, '12:05', 'BUY_COVER', 'ACME', 40, 42.10],
    [3, '15:45', 'BUY_COVER', 'ACME', 40, 42.30],
    [1, '9:48', 'SELL_SHORT', 'OWLS', 40, 91.00], [1, '14:02', 'BUY_COVER', 'OWLS', 40, 89.20],
    [0, 'now', 'SELL_SHORT', 'ACME', 60, 40.10]
  ];
  var SAMPLE_OTHER_ORDERS = [ // days ago, time, side, symbol, qty, stop price, status (orders that didn't fill)
    [1, '14:02', 'BUY_COVER', 'OWLS', 40, 92.80, 'CANCELED'], [0, 'now', 'BUY_COVER', 'ACME', 60, 41.30, 'PENDING']
  ];
  var SAMPLE_REALIZED = [[12, 85], [10, -39], [8, 150.8], [6, -15], [3, 64], [1, 72]]; // days ago, realized P&L
  var SAMPLE_POSITIONS = [['ACME', -60, 40.10, 39.85]]; // symbol, qty (negative = short), average price, price

  function sampleYmd(daysAgo) {
    var now = new Date();
    var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  function sampleStarts() {
    var out = {};
    out[DEMO_ACCOUNT.last4] = { balance: SAMPLE_START, since: sampleYmd(SAMPLE_DAYS - 1), label: 'Sample run' };
    return out;
  }

  function sampleAccount(link) {
    var cents = function (n) { return Math.round(n * 100) / 100; };
    var account = {
      institution: link.institution || DEMO_ACCOUNT.institution, name: '', numberLast4: link.last4, isPaper: true,
      currency: 'USD', key: link.key, linkedAt: link.linkedAt, connectionPeers: [], orderDays: 90, sample: true
    };
    if (link.last4 !== DEMO_ACCOUNT.last4) {
      account.equity = 100000;
      account.cash = 100000;
      account.unrealizedPnl = null;
      account.positions = [];
      account.orders = [];
      account.fills = [];
      account.history = null;
      return account;
    }
    var now = new Date();
    var at = function (daysAgo, hm) {
      if (hm === 'now') return new Date(now.getTime() - 60 * 60 * 1000);
      var p = hm.split(':');
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, Number(p[0]), Number(p[1]));
    };
    var fills = SAMPLE_FILLS.map(function (f) {
      return { time: at(f[0], f[1]).toISOString(), side: f[2], symbol: f[3], qty: f[4], price: f[5] };
    });
    var orders = fills.map(function (f) {
      return { time: f.time, symbol: f.symbol, side: f.side, qty: f.qty, filledQty: f.qty, price: f.price,
        limitPrice: null, stopPrice: null, type: 'market', status: 'EXECUTED', legs: 1 };
    }).concat(SAMPLE_OTHER_ORDERS.map(function (o) {
      return { time: at(o[0], o[1]).toISOString(), symbol: o[3], side: o[2], qty: o[4], filledQty: 0, price: null,
        limitPrice: null, stopPrice: o[5], type: 'stop', status: o[6], legs: 1 };
    })).sort(function (a, b) { return Date.parse(b.time) - Date.parse(a.time); }); // newest first, like the server
    var positions = SAMPLE_POSITIONS.map(function (p) {
      var qty = p[1];
      var avg = p[2];
      var price = p[3];
      return {
        symbol: p[0], qty: qty, avgPrice: avg, price: price, currency: 'USD',
        marketValue: cents(qty * price),
        unrealizedPnl: cents((price - avg) * qty),
        unrealizedPnlPct: cents(((price - avg) / avg) * Math.sign(qty) * 100)
      };
    });
    var openPnl = positions.reduce(function (s, p) { return s + p.unrealizedPnl; }, 0);
    // Each day's value: the start plus what had been realized by then, plus today's open P&L.
    var points = [];
    for (var d = SAMPLE_DAYS - 1; d >= 0; d--) {
      var realized = SAMPLE_REALIZED.reduce(function (s, r) { return s + (r[0] >= d ? r[1] : 0); }, 0);
      points.push({ date: sampleYmd(d), value: cents(SAMPLE_START + realized + (d === 0 ? openPnl : 0)) });
    }
    var equity = points[points.length - 1].value;
    var held = positions.reduce(function (s, p) { return s + p.marketValue; }, 0);
    account.equity = equity;
    account.cash = cents(equity - held);
    account.unrealizedPnl = cents(openPnl);
    account.positions = positions;
    account.orders = orders;
    account.fills = fills;
    account.history = { currency: 'USD', sample: true, points: points };
    return account;
  }

  function loadSamplePerformance() {
    var request = ++perf.request;
    if (!perfLinked()) {
      perf.status = 'idle';
      perf.data = null;
      paintPerformance();
      return;
    }
    perf.status = 'loading';
    paintPerformance();
    window.setTimeout(function () {
      if (request !== perf.request) return;
      var accounts = labAccounts().map(sampleAccount);
      perf.data = { accounts: accounts, fetchedAt: new Date().toISOString() };
      perf.status = 'ok';
      showAccount(pickPerfAccount(accounts));
      paintPerformance();
      announce('Sample data, not a real account.');
      revealTrade();
    }, 450);
  }

  // The picker: show another linked account (remembered on this phone).
  function pickAccount(key) {
    var list = perf.data ? perf.data.accounts : [];
    var a = list.filter(function (x) { return keyOf(x) === key; })[0];
    if (!a) return;
    var store = loadAccounts();
    store.selected = keyOf(a);
    saveAccounts(store);
    perf.showAllOrders = false;
    perf.showAllTrades = false;
    showAccount(a);
    paintPerformance();
    announce('Showing paper account ending ' + a.numberLast4 + '.');
  }

  /* "Stop tracking this account": a confirm sheet, then /api/disconnect removes that account's one SnapTrade
     connection. The other linked accounts stay; the SnapTrade user stays; nothing changes in the account itself.
     Gufo Trader (Build 56, Sam 2026-12-16): the same flow is Home's "Unlink this account" instead (Performance has no
     "Stop tracking" there), worded for it, and with nothing left linked setup goes back to step 3. */

  var stopTarget = null;
  var stopBusy = false;

  // Gufo Trader's Home "Unlink this account": the account on show, with the server's key for it (as /api/disconnect
  // takes it): from Performance's last answer, else from the accounts this phone last heard were linked (as step 3's
  // "Check again" finds it). null when none is linked, or its key isn't known (then the link stays hidden).
  function unlinkTarget() {
    if (!BETA || !SNAP_ON || !gufoSees() || !loadSnapUser()) return null;
    if (perf && perf.data && perf.data.accounts && perf.data.accounts.length) { // perf: set further down this file
      var shown = pickPerfAccount(perf.data.accounts);
      if (shown && typeof shown.key === 'string' && SERVER_KEY.test(shown.key)) return shown;
    }
    var tail = state.account.last4;
    var store = loadAccounts();
    var mine = store.list.filter(function (b) { return b.last4 === tail && SERVER_KEY.test(b.key); });
    var b = mine.filter(function (x) { return x.key === store.selected; })[0] || newestAccount(mine) || mine[0];
    return b ? { key: b.key, numberLast4: b.last4, institution: b.institution, name: b.name, linkedAt: b.linkedAt } : null;
  }

  // target: Home's account (unlinkTarget); none: the account on Performance.
  function openStopTracking(target) {
    var a = target || (perf.data ? pickPerfAccount(perf.data.accounts) : null);
    if (!a) return;
    stopTarget = a;
    $('#stop-title').textContent = (BETA ? 'Unlink ••' : 'Stop tracking ••') + a.numberLast4 + '?';
    var peers = Array.isArray(a.connectionPeers) ? a.connectionPeers.filter(function (p) { return typeof p === 'string' && p; }) : [];
    var peersEl = $('#stop-peers');
    peersEl.textContent = peers.length ? 'It shares one SnapTrade connection with ••' + peers.join(', ••') +
      ', so the Gufo stops tracking ' + (peers.length === 1 ? 'that one' : 'those') + ' too.' : '';
    peersEl.hidden = !peers.length;
    $('#stop-error').hidden = true;
    stopBusy = false;
    setButtonBusy($('#stop-confirm'), false);
    openSheet('stop-tracking');
  }

  function stopError(text) {
    var e = $('#stop-error');
    e.textContent = text;
    e.hidden = false;
    announce(text);
  }

  function confirmStopTracking() {
    var a = stopTarget;
    if (stopBusy || !a) return;
    if (DEMO_ON) { stoppedTracking(a, []); return; }
    var user = loadSnapUser();
    if (!SNAP_ON || !user || typeof a.key !== 'string' || !a.key) {
      stopError("The Gufo can't stop tracking this account from here.");
      return;
    }
    stopBusy = true;
    setButtonBusy($('#stop-confirm'), true);
    gufoApi('disconnect', { inviteCode: state.invite, userId: user.userId, userSecret: user.userSecret, accountKey: a.key }).then(function (r) {
      stopBusy = false;
      setButtonBusy($('#stop-confirm'), false);
      if ((r.status === 200 && r.body.ok === true) || (r.status === 404 && r.body.error === 'unknown_account')) {
        stoppedTracking(a, Array.isArray(r.body.removed) ? r.body.removed : []);
      } else if (r.status === 404 && r.body.error === 'unknown_user') {
        closeSheet();
        perf.data = null;
        perf.status = 'gone';
        paintPerformance();
      } else {
        stopError(r.status === 403 && r.body.error === 'invite' ? "That invite code can't change the link. Check the code you were given."
          : BETA ? "Couldn't unlink it just now. Try again in a moment." : "The Gufo couldn't stop tracking it just now. Try again in a moment.");
      }
    });
  }

  function stoppedTracking(a, removedLast4) {
    var all = perf.data ? perf.data.accounts : [a];
    // By key too: Home's target may be the phone's own copy of an account Performance also has (Build 56).
    var gone = all.filter(function (b) { return b === a || keyOf(b) === keyOf(a) || removedLast4.indexOf(b.numberLast4) !== -1; });
    var left = all.filter(function (b) { return gone.indexOf(b) === -1; });
    var store = loadAccounts();
    gone.forEach(function (b) { store.removed[keyOf(b)] = Date.now(); });
    store.list = store.list.filter(function (b) { return !store.removed[b.key]; });
    if (store.removed[store.selected]) store.selected = '';
    saveAccounts(store);
    stopTarget = null;
    if (left.length) {
      perf.data.accounts = left;
      state.account = cleanAccount(pickPerfAccount(left));
    } else {
      // Nothing left to track: back to "Link your paper account" (this phone keeps its SnapTrade user for that).
      state.paperLinked = false;
      state.account = null;
      perf.data = null;
      perf.status = 'idle';
    }
    perf.showAllOrders = false;
    perf.showAllTrades = false;
    saveState();
    closeSheet();
    refresh();
    paintPerformance();
    if (BETA && !state.paperLinked) {
      // Gufo Trader (Build 56): nothing linked any more, so setup is back on step 3 (its link-time 4x reading goes too).
      setSetup({ lever: '', leverTail: '' });
      setupAcct = { request: setupAcct.request + 1, status: '', last4: '', key: '', equity: null, bp: null, currency: '' };
      startSetupWalk('connect');
      announce('Unlinked the paper account ending ' + a.numberLast4 + '. Link your account again here.');
      return;
    }
    announce((BETA ? 'Unlinked' : 'Stopped tracking') + ' the paper account ending ' + a.numberLast4 + '.');
  }

  /* number and time formats (US English, the account's currency) */

  function numOr(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

  function money(n, currency) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
    } catch (e) {
      return '$' + n.toFixed(2);
    }
  }

  function signedMoney(n, currency) {
    var sign = n > 0.004 ? '+' : n < -0.004 ? '−' : '';
    return sign + money(Math.abs(n), currency);
  }

  function signedPct(n) {
    var sign = n > 0.004 ? '+' : n < -0.004 ? '−' : '';
    return sign + Math.abs(n).toFixed(2) + '%';
  }

  function qtyText(n) {
    try { return new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(Math.abs(n)); } catch (e) { return String(Math.abs(n)); }
  }

  function moveClass(n) { return n > 0.004 ? 'is-up' : n < -0.004 ? 'is-down' : ''; }

  function clockText(d) {
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  function dayText(d) {
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  // "8:41 PM" today, "Dec 1, 8:41 PM" before.
  function whenText(iso) {
    var d = new Date(typeof iso === 'string' ? iso : NaN);
    if (isNaN(d.getTime())) return '';
    return d.toDateString() === new Date().toDateString() ? clockText(d) : dayText(d) + ', ' + clockText(d);
  }

  // "2026-11-04" (a calendar day) as "Nov 4" (withYear: "Nov 4, 2026").
  function calendarDay(ymd, withYear) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '');
    if (!m) return '';
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return withYear ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : dayText(d);
  }

  var SIDES = {
    BUY: 'Buy', SELL: 'Sell', SELL_SHORT: 'Short', BUY_COVER: 'Cover', BUY_TO_OPEN: 'Buy to open',
    BUY_TO_CLOSE: 'Buy to close', SELL_TO_OPEN: 'Sell to open', SELL_TO_CLOSE: 'Sell to close'
  };
  var STATUSES = {
    EXECUTED: ['Filled', 'filled'], PARTIALLY_EXECUTED: ['Part filled', 'filled'], PENDING: ['Open', 'open'],
    CANCEL_PENDING: ['Canceling', 'open'], REPLACE_PENDING: ['Replacing', 'open'], CANCELED: ['Canceled', 'done'],
    PARTIAL_CANCELED: ['Part canceled', 'done'], REJECTED: ['Rejected', 'done'], EXPIRED: ['Expired', 'done'],
    REPLACED: ['Replaced', 'done']
  };

  function wordCase(text) {
    var t = String(text || '').replace(/_/g, ' ').toLowerCase();
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  /* small DOM builders (text only) */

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

  function perfNote(kind, text, button) {
    var box = el('div', 'perf-note' + (kind === 'warn' ? ' perf-note--warn' : ''));
    if (kind === 'loading') {
      var spin = el('span', 'spinner');
      spin.setAttribute('aria-hidden', 'true');
      box.appendChild(spin);
    } else {
      box.appendChild(icon(kind === 'warn' ? 'i-alert' : 'i-info'));
    }
    box.appendChild(el('p', '', text));
    if (button) {
      var b = el('button', 'btn ' + (button.primary ? 'btn--primary' : 'btn--secondary'), button.label);
      b.type = 'button';
      b.id = button.id;
      box.appendChild(b);
    }
    return box;
  }

  /* the screen */

  function paintPerformance() {
    var linked = perfLinked();
    $all('[data-perf-show]').forEach(function (e) {
      e.hidden = e.getAttribute('data-perf-show') !== (linked ? 'linked' : 'unlinked');
    });
    if (!linked) return;

    var accounts = perf.data ? perf.data.accounts : [];
    var account = pickPerfAccount(accounts);
    var label = $('#perf-account-label');
    var shown = account ? { institution: account.institution, last4: account.numberLast4 } : state.account;
    label.textContent = accountPlace(shown) + (shown.last4 ? ' ••' + shown.last4 : '');
    paintPicker(accounts, account);
    $('#perf-link-another').hidden = !(SNAP_ON || DEMO_ON);
    $('#perf-stop').hidden = !account || perf.status === 'gone' ||
      !(DEMO_ON || (SNAP_ON && typeof account.key === 'string' && account.key));

    var busy = perf.status === 'loading';
    var refreshBtn = $('#perf-refresh');
    refreshBtn.disabled = busy;
    refreshBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    $('.spinner', refreshBtn).hidden = !busy;
    $('.i', refreshBtn).style.display = busy ? 'none' : '';
    $('#perf-refresh-label').textContent = busy ? 'Updating…' : 'Refresh';

    var updated = $('#perf-updated');
    updated.textContent = '';
    if (perf.data && whenText(perf.data.fetchedAt)) {
      updated.appendChild(document.createTextNode('Updated ' + whenText(perf.data.fetchedAt)));
      var stale = oldestAsOf(account, perf.data.fetchedAt);
      if (stale) updated.appendChild(el('span', 'perf-updated-sub', 'Account data from ' + whenText(stale)));
    } else {
      updated.textContent = ' '; // nothing loaded yet: the body below says what is happening
    }

    var body = $('#perf-body');
    body.textContent = '';
    if (perf.status === 'gone') {
      body.appendChild(perfNote('warn', 'The Gufo can’t see your linked paper account right now. Link it again to see it here.',
        { id: 'perf-relink', label: 'Link your paper account', primary: true }));
      return;
    }
    if (!account) {
      if (perf.status === 'error') {
        body.appendChild(perfNote('warn', 'The Gufo couldn’t load your paper account just now. Try again in a moment.',
          { id: 'perf-retry', label: 'Try again' }));
      } else {
        body.appendChild(perfNote('loading', 'Loading your paper account…'));
      }
      return;
    }
    if (perf.status === 'error') {
      body.appendChild(perfNote('warn', 'Couldn’t refresh just now. These are the numbers from ' + whenText(perf.data.fetchedAt) + '.'));
    }
    var record = recordOf(account);
    body.appendChild(perfSummaryCard(account, record));
    var noPositions = Array.isArray(account.positions) && account.positions.length === 0;
    var noOrders = Array.isArray(account.orders) && account.orders.length === 0;
    if (noPositions && noOrders) {
      body.appendChild(perfNote('info', 'No trades yet. Once the Gufo starts paper trading this account, its trades show up here.'));
      return;
    }
    /* ---- GG-23, Gufo Lab only: the LSCC demo trade's card, which opens chart.js's full-screen chart. chart.js is
       the ONE place Gufo Lab calls a server (/api/demo/trade-chart on gufoApiBase, with the invite code saved at
       Welcome); it shows nothing and calls nothing in Gufo (stable). ---- */
    if (LAB && account.sample && account.numberLast4 === DEMO_ACCOUNT.last4 && window.GufoChart) {
      var demoChartCard = window.GufoChart.card({ inviteCode: state.invite });
      if (demoChartCard) body.appendChild(demoChartCard);
    }
    /* ---- end GG-23 ---- */
    if (record !== undefined) body.appendChild(perfRecordCard(account, record, chartLinks(account, record)));
    body.appendChild(perfPositionsCard(account));
    body.appendChild(perfOrdersCard(account));
  }

  // Two or more linked paper accounts: one button each (newest link first), the one on show pressed.
  function paintPicker(accounts, account) {
    var picker = $('#perf-picker');
    picker.textContent = '';
    picker.hidden = accounts.length < 2;
    if (accounts.length < 2) return;
    accounts.slice().sort(function (a, b) {
      return (Date.parse(b.linkedAt) || 0) - (Date.parse(a.linkedAt) || 0);
    }).forEach(function (a) {
      var b = el('button', 'perf-chip');
      b.type = 'button';
      b.setAttribute('data-account', keyOf(a));
      b.setAttribute('aria-pressed', a === account ? 'true' : 'false');
      b.appendChild(el('span', 'perf-chip-num', '••' + (a.numberLast4 || '????')));
      var start = startFor(a);
      var equity = numOr(a.equity);
      b.appendChild(el('span', 'perf-chip-sub', start && start.label ? start.label : equity !== null ? money(equity, a.currency) : 'Paper'));
      picker.appendChild(b);
    });
  }

  // The trade record, paired on the phone from the account's fills (trades.js). undefined: trades.js didn't load
  // (no record card); null: the order history didn't load. An older server without `fills`: its recent orders.
  function recordOf(a) {
    if (!window.GufoTrades || !a) return undefined;
    var fills = Array.isArray(a.fills) ? a.fills : Array.isArray(a.orders) ? a.orders.filter(function (o) {
      return o && numOr(o.filledQty) > 0 && numOr(o.price) !== null;
    }).map(function (o) {
      return { time: o.time, symbol: o.symbol, side: o.side, qty: o.filledQty, price: o.price };
    }) : null;
    return fills ? window.GufoTrades.pair(fills) : null;
  }

  // When SnapTrade's own copy of the account is more than 15 minutes older than the fetch (it can be cached daily).
  function oldestAsOf(account, fetchedAt) {
    if (!account || !account.asOf) return '';
    var fetched = Date.parse(fetchedAt);
    var oldest = '';
    ['balances', 'positions', 'orders'].forEach(function (k) {
      var t = Date.parse(account.asOf[k]);
      if (isFinite(t) && (!oldest || t < Date.parse(oldest))) oldest = account.asOf[k];
    });
    return oldest && isFinite(fetched) && fetched - Date.parse(oldest) > 15 * 60 * 1000 ? oldest : '';
  }

  function perfSummaryCard(a, record) {
    var card = el('div', 'card perf-summary');
    var currency = a.currency || 'USD';
    card.appendChild(el('p', 'card-label', 'Equity'));
    var equity = numOr(a.equity);
    card.appendChild(el('p', 'perf-hero', equity !== null ? money(equity, currency) : 'Not reported yet'));
    // SnapTrade refreshes equity about once a day on the free plan: say how old it is when it is over 15 minutes.
    var equityAsOf = balancesAsOf(a);
    if (equity !== null && equityAsOf) card.appendChild(el('p', 'perf-hero-asof', 'as of ' + whenText(equityAsOf)));

    var stats = el('div', 'perf-stats');
    var cash = numOr(a.cash);
    var pnl = numOr(a.unrealizedPnl);
    var cashBox = el('div');
    cashBox.appendChild(el('p', 'perf-stat-label', 'Cash'));
    cashBox.appendChild(el('p', 'perf-stat-value', cash !== null ? money(cash, currency) : '—'));
    stats.appendChild(cashBox);
    var pnlBox = el('div');
    pnlBox.appendChild(el('p', 'perf-stat-label', 'Open P&L'));
    pnlBox.appendChild(el('p', 'perf-stat-value ' + (pnl !== null ? moveClass(pnl) : ''),
      pnl !== null ? signedMoney(pnl, currency) : Array.isArray(a.positions) && !a.positions.length ? 'No open positions' : '—'));
    stats.appendChild(pnlBox);
    // Day P&L only when it can be known (trades.js dayPnl); otherwise it isn't shown.
    var day = window.GufoTrades ? window.GufoTrades.dayPnl({
      record: record || null, positions: a.positions, unrealizedPnl: a.unrealizedPnl, history: a.history,
      now: Date.parse(perf.data && perf.data.fetchedAt) || Date.now()
    }) : null;
    if (day) {
      var dayBox = el('div');
      dayBox.appendChild(el('p', 'perf-stat-label', 'Day P&L'));
      dayBox.appendChild(el('p', 'perf-stat-value ' + moveClass(day.value), signedMoney(day.value, currency)));
      dayBox.appendChild(el('p', 'perf-stat-note', day.source === 'trades' ? 'Today: closed trades + open P&L'
        : (a.history && a.history.sample ? 'Sample values, ' : 'SnapTrade estimate, ') + calendarDay(day.from) + ' to ' + calendarDay(day.to)));
      stats.appendChild(dayBox);
    }
    card.appendChild(stats);

    var start = startFor(a);
    var since = start ? sinceFigures(a, record, start) : null;
    if (since) card.appendChild(perfSinceStart(start, since, currency));

    var points = a.history && Array.isArray(a.history.points) ? a.history.points.filter(function (p) {
      return p && typeof p.date === 'string' && numOr(p.value) !== null;
    }) : [];
    if (points.length >= 2) card.appendChild(perfChart(points, a.history.currency || currency, a.history.sample === true, start));
    return card;
  }

  // When SnapTrade's own copy of the balances (equity) is more than 15 minutes older than the fetch, else ''.
  function balancesAsOf(account) {
    var t = Date.parse(account && account.asOf ? account.asOf.balances : '');
    var fetched = Date.parse(perf.data && perf.data.fetchedAt) || Date.now();
    return isFinite(t) && fetched - t > 15 * 60 * 1000 ? account.asOf.balances : '';
  }

  // Since the run started, from the trade record (trades.js sinceStart), not from equity: SnapTrade's equity is
  // refreshed about once a day on the free plan, so it could still read the start after trades had closed (12-08).
  // Open P&L counts when it is known (no open positions = $0). null when the record didn't load.
  function sinceFigures(a, record, start) {
    if (!record || !window.GufoTrades || !window.GufoTrades.sinceStart) return null;
    var open = Array.isArray(a.positions) && a.positions.length === 0 ? 0 : numOr(a.unrealizedPnl);
    return window.GufoTrades.sinceStart(record, start.since, open);
  }

  // "Since Run 2 started (Dec 4, 2026): +$X (+Y%)", closed trades plus open P&L; start from config.js startingBalances.
  function perfSinceStart(start, since, currency) {
    var diff = since.total;
    var box = el('div', 'perf-since');
    box.appendChild(el('p', 'perf-stat-label', 'Since ' + (start.label || 'tracking') + ' started (' + calendarDay(start.since, true) + ')'));
    box.appendChild(el('p', 'perf-since-value ' + moveClass(diff),
      signedMoney(diff, currency) + ' (' + signedPct((diff / start.balance) * 100) + ')'));
    box.appendChild(el('p', 'perf-stat-note', since.open === null ? 'Closed trades (open P&L not known yet)' : 'Closed trades + open P&L'));
    return box;
  }

  // SnapTrade's own (beta, estimated) daily account value: a single line, start and end labelled, no hover needed.
  // sample: Gufo Lab's made-up series, labelled as such instead of as SnapTrade's.
  // start: the starting balance (config.js startingBalances), drawn as a dashed reference line.
  function perfChart(points, currency, sample, start) {
    var first = points[0];
    var last = points[points.length - 1];
    var change = last.value - first.value;
    var wrap = el('div', 'perf-chart');
    var head = el('div', 'perf-chart-head');
    head.appendChild(el('p', 'perf-chart-title', 'Account value since ' + calendarDay(first.date)));
    head.appendChild(el('p', 'perf-chart-delta ' + moveClass(change),
      signedMoney(change, currency) + (first.value ? ' (' + signedPct((change / first.value) * 100) + ')' : '')));
    wrap.appendChild(head);

    var W = 320;
    var H = 76;
    var PAD = 6;
    var values = points.map(function (p) { return p.value; });
    var range = start ? values.concat([start.balance]) : values;
    var min = Math.min.apply(null, range);
    var max = Math.max.apply(null, range);
    if (max - min < 0.01) { max += 1; min -= 1; }
    var x = function (i) { return (i / (points.length - 1)) * W; };
    var y = function (v) { return PAD + ((max - v) / (max - min)) * (H - 2 * PAD); };
    var line = points.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.value).toFixed(1); }).join(' ');
    var color = change < -0.004 ? 'var(--orange-hi)' : 'var(--teal-hi)';
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'perf-spark');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', (sample ? 'Sample account value, made up: ' : 'Account value, estimated by SnapTrade: ') + money(first.value, currency) + ' on ' +
      calendarDay(first.date) + ', ' + money(last.value, currency) + ' on ' + calendarDay(last.date) +
      '. Low ' + money(Math.min.apply(null, values), currency) + ', high ' + money(Math.max.apply(null, values), currency) + '.' +
      (start ? ' Dashed line: the start, ' + money(start.balance, currency) + '.' : ''));
    var add = function (tag, attrs) {
      var node = document.createElementNS(NS, tag);
      Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
      svg.appendChild(node);
      return node;
    };
    // the reference: the starting balance when config.js gives one (mustard), else the first value (faint).
    // Above it is a gain, below it a loss.
    var ref = start ? start.balance : first.value;
    add('line', { x1: 0, x2: W, y1: y(ref).toFixed(1), y2: y(ref).toFixed(1),
      stroke: start ? 'var(--mustard)' : 'var(--cream-24)', 'stroke-width': start ? 1.5 : 1, 'stroke-dasharray': start ? '6 4' : '3 4' });
    add('path', { d: line + ' L' + W + ' ' + H + ' L0 ' + H + ' Z', fill: color, 'fill-opacity': 0.12, stroke: 'none' });
    add('path', { d: line, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
    add('circle', { cx: x(points.length - 1).toFixed(1), cy: y(last.value).toFixed(1), r: 4, fill: color,
      stroke: 'var(--night-2)', 'stroke-width': 2 });
    wrap.appendChild(svg);

    var axis = el('div', 'perf-chart-axis');
    [first, last].forEach(function (p) {
      var end = el('span');
      end.appendChild(el('span', 'perf-chart-date', calendarDay(p.date)));
      end.appendChild(el('span', 'perf-chart-value', money(p.value, currency)));
      axis.appendChild(end);
    });
    wrap.appendChild(axis);
    if (start) {
      var legend = el('p', 'perf-chart-legend');
      legend.appendChild(el('span', 'perf-chart-swatch'));
      legend.appendChild(document.createTextNode('Start' + (start.label ? ' (' + start.label + ')' : '') + ': ' + money(start.balance, currency)));
      wrap.appendChild(legend);
    }
    wrap.appendChild(el('p', 'perf-chart-note', sample ? 'Sample daily values in ' + currency + ', made up for design.'
      : 'Daily account value in ' + currency + ', estimated by SnapTrade (beta).'));
    return wrap;
  }

  // The trade record: totals, then each round trip (open ones first, then newest first). links: chartLinks().
  function perfRecordCard(a, record, links) {
    var currency = a.currency || 'USD';
    var days = numOr(a.orderDays) || 30;
    var card = perfListCard('Trade record', 'Last ' + days + ' days');
    if (!record) {
      card.appendChild(el('p', 'perf-list-empty', 'Couldn’t load the trade record just now.'));
      return card;
    }
    var t = record.totals;
    var totals = el('div', 'perf-totals');
    var cell = function (label, value, cls) {
      var box = el('div');
      box.appendChild(el('p', 'perf-stat-label', label));
      box.appendChild(el('p', 'perf-stat-value' + (cls ? ' ' + cls : ''), value));
      totals.appendChild(box);
    };
    cell('Trades', String(t.trades));
    cell('Wins / losses', t.wins + ' / ' + t.losses);
    cell('Win rate', t.winPct === null ? '—' : String(t.winPct) + '%');
    cell('Realized P&L', signedMoney(t.realizedPnl, currency), moveClass(t.realizedPnl));
    card.appendChild(totals);

    var rows = record.open.concat(record.trades);
    if (!rows.length) card.appendChild(el('p', 'perf-list-empty', 'No round-trip trades in the last ' + days + ' days.'));
    var shown = perf.showAllTrades ? rows : rows.slice(0, PERF_TRADES_SHOWN);
    var positions = Array.isArray(a.positions) ? a.positions : [];
    // Each trade's % of the account that morning (trades.js pctOfAccount; Sam, 2026-12-14), not of the stock's move.
    var pcts = window.GufoTrades.pctOfAccount ? window.GufoTrades.pctOfAccount(record, startFor(a), numOr(a.equity),
      a.asOf ? a.asOf.balances : null, Array.isArray(a.positions) ? a.positions : null) : {};
    shown.forEach(function (tr) {
      var pos = tr.open ? positions.filter(function (p) { return p && p.symbol === tr.symbol; })[0] : null;
      var key = window.GufoTrades.tradeKey(tr);
      card.appendChild(perfTradeRow(tr, currency, pos, links ? links[key] : null, numOr(pcts[key])));
    });
    if (rows.length > shown.length) {
      var more = el('button', 'text-link text-link--button perf-more');
      more.type = 'button';
      more.id = 'perf-more-trades';
      more.appendChild(el('span', 'text-link-em', 'Show all ' + rows.length + ' trades'));
      card.appendChild(more);
    }
    var foot = 'Paired from this account’s own fills, first in, first out. No fees are known, so none are taken off.';
    if (record.unpaired) {
      foot = (record.unpaired === 1 ? '1 exit whose entry is older than ' + days + ' days isn’t counted. '
        : record.unpaired + ' exits whose entries are older than ' + days + ' days aren’t counted. ') + foot;
    }
    card.appendChild(el('p', 'perf-list-foot', foot));
    return card;
  }

  // pos: the open position for an open trade (its open P&L is shown while nothing of it is closed yet).
  // link: {date, id} (or Lab's {demo}) when this trade has a chart: the whole row opens it (GG-23). None: no link.
  // pct: the trade's $ as a % of the account at the start of its day (pctOfAccount), or null: no % shown.
  function perfTradeRow(tr, currency, pos, link, pct) {
    var row = el('div', 'perf-row');
    if (window.GufoTrades && window.GufoTrades.tradeKey) {
      var tkey = window.GufoTrades.tradeKey(tr);
      row.setAttribute('data-trade', tkey);
      if (pulse.until > Date.now() && pulse.keys.indexOf(tkey) !== -1) row.classList.add('is-pulse'); // still pulsing
    }
    var main = el('p', 'perf-row-main', tr.symbol);
    main.appendChild(el('span', 'perf-pill', tr.side === 'short' ? 'Short' : 'Long'));
    if (tr.open) main.appendChild(el('span', 'perf-pill perf-pill--open', 'Open'));
    if (link && (link.demo || (link.id && link.date))) {
      row.classList.add('perf-row--chart');
      row.setAttribute('data-chart-id', link.demo ? 'demo' : link.id);
      if (link.date) row.setAttribute('data-chart-date', link.date);
      if (link.tail) row.setAttribute('data-chart-tail', link.tail); // which account's chart (GG-26 phase B)
      row.setAttribute('data-chart-symbol', tr.symbol);
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      var chartLink = el('span', 'perf-chart-link', 'Chart');
      chartLink.appendChild(icon('i-chev'));
      main.appendChild(chartLink);
    }
    row.appendChild(main);
    var closedSome = !tr.open || tr.openQty < tr.qty;
    var openPnl = !closedSome && pos ? numOr(pos.unrealizedPnl) : null;
    row.appendChild(el('p', 'perf-row-right ' + (closedSome ? moveClass(tr.realizedPnl) : openPnl !== null ? moveClass(openPnl) : ''),
      closedSome ? signedMoney(tr.realizedPnl, currency) : openPnl !== null ? signedMoney(openPnl, currency) : 'Open'));
    var when = new Date(tr.open ? tr.openedAt : tr.closedAt);
    var parts = [isNaN(when.getTime()) ? '' : dayText(when), qtyText(tr.qty) + (tr.qty === 1 ? ' share' : ' shares')];
    var sub = el('p', 'perf-row-sub', parts.filter(Boolean).join(' · ') + ' · ');
    sub.appendChild(el('span', 'nowrap', tr.exitPrice !== null && !tr.open
      ? money(tr.entryPrice, currency) + ' → ' + money(tr.exitPrice, currency)
      : 'in at ' + money(tr.entryPrice, currency)));
    if (tr.open && tr.openQty < tr.qty) sub.appendChild(document.createTextNode(' · ' + qtyText(tr.openQty) + ' still open'));
    row.appendChild(sub);
    var shownPct = (closedSome || openPnl !== null) && typeof pct === 'number' && isFinite(pct) ? pct : null;
    row.appendChild(el('p', 'perf-row-right perf-row-sub ' + (shownPct !== null ? moveClass(shownPct) : ''),
      shownPct !== null ? signedPct(shownPct) : closedSome ? '' : openPnl !== null ? 'open P&L' : tr.open ? 'not closed yet' : ''));
    return row;
  }

  function perfListCard(title, meta) {
    var card = el('div', 'card perf-list');
    var head = el('div', 'perf-list-head');
    head.appendChild(el('h3', 'perf-list-title', title));
    if (meta) head.appendChild(el('span', 'perf-list-meta', meta));
    card.appendChild(head);
    return card;
  }

  function perfPositionsCard(a) {
    var currency = a.currency || 'USD';
    var list = Array.isArray(a.positions) ? a.positions : null;
    var card = perfListCard('Open positions', list && list.length ? String(list.length) : '');
    if (!list) {
      card.appendChild(el('p', 'perf-list-empty', 'Couldn’t load positions just now.'));
      return card;
    }
    if (!list.length) {
      card.appendChild(el('p', 'perf-list-empty', 'No open positions.'));
      return card;
    }
    list.forEach(function (p) {
      var qty = numOr(p.qty) || 0;
      var row = el('div', 'perf-row');
      var main = el('p', 'perf-row-main', p.symbol);
      if (qty < 0) main.appendChild(el('span', 'perf-pill', 'Short'));
      row.appendChild(main);
      var value = numOr(p.marketValue);
      row.appendChild(el('p', 'perf-row-right', value !== null ? money(Math.abs(value), p.currency || currency) : '—'));
      var avg = numOr(p.avgPrice);
      var sub = el('p', 'perf-row-sub', qtyText(qty) + (Math.abs(qty) === 1 ? ' share' : ' shares'));
      if (avg !== null) {
        sub.appendChild(document.createTextNode(' · '));
        sub.appendChild(el('span', 'nowrap', 'avg ' + money(avg, p.currency || currency)));
      }
      row.appendChild(sub);
      var pnl = numOr(p.unrealizedPnl);
      var pct = numOr(p.unrealizedPnlPct);
      row.appendChild(el('p', 'perf-row-right perf-row-sub ' + (pnl !== null ? moveClass(pnl) : ''),
        pnl !== null ? signedMoney(pnl, p.currency || currency) + (pct !== null ? ' (' + signedPct(pct) + ')' : '') : ''));
      card.appendChild(row);
    });
    return card;
  }

  function perfOrdersCard(a) {
    var currency = a.currency || 'USD';
    var list = Array.isArray(a.orders) ? a.orders : null;
    var days = numOr(a.orderDays) || 30;
    var card = perfListCard('Recent orders', list && list.length >= 50 ? 'Latest ' + list.length : 'Last ' + days + ' days');
    if (!list) {
      card.appendChild(el('p', 'perf-list-empty', 'Couldn’t load orders just now.'));
      return card;
    }
    if (!list.length) {
      card.appendChild(el('p', 'perf-list-empty', 'No orders in the last ' + days + ' days.'));
      return card;
    }
    var shown = perf.showAllOrders ? list : list.slice(0, PERF_ORDERS_SHOWN);
    shown.forEach(function (o) {
      var row = el('div', 'perf-row');
      var main = el('p', 'perf-row-main');
      main.appendChild(document.createTextNode((SIDES[o.side] || wordCase(o.side) || 'Order') + ' ' + o.symbol));
      if (o.legs > 1) main.appendChild(el('span', 'perf-pill', o.legs + ' legs'));
      row.appendChild(main);

      var qty = numOr(o.qty);
      var filled = numOr(o.filledQty);
      var price = numOr(o.price);
      var limit = numOr(o.limitPrice);
      var stop = numOr(o.stopPrice);
      // Part filled (still working, or canceled after a partial fill): "30 of 50".
      var qtyPart = qty === null ? '' : (filled !== null && filled > 0 && filled < qty) || (o.status === 'PARTIALLY_EXECUTED' && filled !== null)
        ? qtyText(filled) + ' of ' + qtyText(qty) : qtyText(qty);
      var pricePart = price !== null ? '@ ' + money(price, currency)
        : limit !== null ? 'limit ' + money(limit, currency)
        : stop !== null ? 'stop ' + money(stop, currency) : (o.type === 'market' ? 'market' : '');
      row.appendChild(el('p', 'perf-row-right', [qtyPart, pricePart].filter(Boolean).join(price !== null ? ' ' : ' · ')));

      var sub = [whenText(o.time), o.type && o.type !== 'market' && price !== null ? wordCase(o.type) : ''].filter(Boolean).join(' · ');
      row.appendChild(el('p', 'perf-row-sub', sub));
      var st = STATUSES[o.status] || [wordCase(o.status || ''), 'done'];
      var right = el('p', 'perf-row-right perf-row-sub');
      if (st[0]) right.appendChild(el('span', 'perf-pill perf-pill--' + st[1], st[0]));
      row.appendChild(right);
      card.appendChild(row);
    });
    if (list.length > shown.length) {
      var more = el('button', 'text-link text-link--button perf-more');
      more.type = 'button';
      more.id = 'perf-more';
      more.appendChild(el('span', 'text-link-em', 'Show all ' + list.length + ' orders'));
      card.appendChild(more);
    }
    return card;
  }

  /* ---------- Trade alerts: the Home card, the tap's pulse ---------- */

  function noop() { /* best effort */ }

  function alertsOn() {
    try { return window.localStorage.getItem(ALERTS_KEY) === '1'; } catch (e) { return false; }
  }

  function setAlertsOn(on) {
    try {
      if (on) window.localStorage.setItem(ALERTS_KEY, '1');
      else window.localStorage.removeItem(ALERTS_KEY);
    } catch (e) { /* storage blocked: alerts still work this visit */ }
  }

  function isIos() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  // Build 61: an Android phone (Chrome, Samsung Internet, its home-screen apps); never an iPhone or iPad.
  function isAndroid() {
    return !isIos() && /Android/i.test(navigator.userAgent || '');
  }

  function isHomeScreenApp() {
    return window.navigator.standalone === true || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }

  // What this phone can do: 'ok', 'homescreen' (iPhone/iPad in Safari: alerts need the home-screen app), 'denied', 'unsupported'.
  function alertsSupport(needPush) {
    if (isIos() && !isHomeScreenApp()) return 'homescreen';
    if (!('Notification' in window) || !('serviceWorker' in navigator) || (needPush && !('PushManager' in window))) return 'unsupported';
    return Notification.permission === 'denied' ? 'denied' : 'ok';
  }

  function alertsNote(support) {
    if (support === 'homescreen') return 'Open the Gufo from your home screen to turn on alerts.';
    if (support === 'denied') {
      if (ANDROID) return 'Notifications are off for Gufo Trader on this phone. To turn them back on: Settings → Apps → Gufo Trader → Notifications. Then come back here.'; // Build 61
      return 'Notifications are off for ' + (LAB ? 'Gufo Lab' : BETA ? 'Gufo Trader' : 'the Gufo') + ' on this phone. To turn them back on: Settings → ' +
        'Notifications → ' + (LAB ? 'Gufo Lab' : BETA ? 'Gufo Trader' : 'Gufo') + ' → Allow Notifications. Then come back here.';
    }
    if (support === 'unsupported') return 'This browser can’t show alerts. ' + (ANDROID ? 'Open Gufo Trader from your home screen, or this page in Chrome.' : 'On iPhone, open the Gufo from your home screen.');
    return '';
  }

  function alertsAvailable() {
    var linked = !!(state.paperLinked && state.account);
    if (LAB) return linked; // the demo link
    return linked && SNAP_ON && !!VAPID_KEY && !!loadSnapUser();
  }

  function alertsShowingOn(support) {
    return !LAB && support === 'ok' && alertsOn() && Notification.permission === 'granted';
  }

  function paintAlerts() {
    if (BETA) paintSetupAlerts(); // setup step 5 shares this state (alertsView)
    var card = $('#alerts-card');
    if (!card) return;
    // Stable (GG-22, Sam 12-08 ~10:33): a visible "Trade alerts" switch, for Sam's own code only (the server says so:
    // /api/charts/list answers it, charts.owner); after the close, ONE notification for the day (Sam, 12-08 20:42).
    // Gufo Lab keeps its demo preview.
    // Gufo Beta (GG-26 phase B): the same switch for ANY valid code (Sam's, or one the charts list turned away only as
    // "not the owner's"): the server sends each account's day to the phones linked to that account.
    var codeOk = charts.owner === true || (BETA && charts.owner === false && charts.why === 'owner');
    card.hidden = !alertsAvailable() || (!LAB && !codeOk);
    if (card.hidden) return;
    var support = alertsSupport(!LAB);
    var on = alertsShowingOn(support);
    var stateEl = $('#alerts-state');
    stateEl.textContent = LAB ? 'Demo' : on ? 'On' : 'Off';
    stateEl.classList.toggle('is-on', on);
    stateEl.hidden = true; // Gufo Lab: the Demo tag says it; Gufo: the switch does
    var note = $('#alerts-note');
    var text = alertsView.note || (LAB ? '' : alertsNote(support));
    note.textContent = text;
    note.hidden = !text;
    note.classList.toggle('is-warn', alertsView.note ? alertsView.warn : support !== 'ok');
    if (LAB) return;
    var sw = $('#alerts-switch');
    if (sw) {
      sw.hidden = false;
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
      sw.setAttribute('aria-busy', alertsView.busy ? 'true' : 'false');
      sw.disabled = !!alertsView.busy || (!on && support !== 'ok');
    }
    var testBtn = $('#alerts-test');
    $('#alerts-on').hidden = true; // the switch turns them on and off now
    $('#alerts-off').hidden = true;
    testBtn.hidden = !on;
    setButtonBusy(testBtn, alertsView.busy === 'test');
  }

  // The switch: ON asks for permission (inside this tap: iOS requires it) and subscribes; OFF unsubscribes.
  function toggleAlerts() {
    if (alertsShowingOn(alertsSupport(true))) turnOffAlerts();
    else turnOnAlerts();
  }

  function showAlertsNote(note, warn) {
    alertsView = { busy: '', note: note || '', warn: !!warn };
    paintAlerts();
    if (note) announce(note);
  }

  // navigator.serviceWorker.ready never settles without a worker: give up after a few seconds.
  function workerReady() {
    return Promise.race([navigator.serviceWorker.ready, new Promise(function (resolve, reject) {
      window.setTimeout(function () { reject(new Error('no worker')); }, 6000);
    })]);
  }

  function currentSubscription() {
    return workerReady().then(function (reg) { return reg.pushManager.getSubscription(); });
  }

  function keyBytes(b64) {
    var padded = (b64 + '===='.slice((b64.length % 4) || 4)).replace(/-/g, '+').replace(/_/g, '/');
    var raw = window.atob(padded);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  // This phone's push subscription for the Gufo's key (a new one if there is none, or one made for another key).
  function pushSubscription(reg) {
    var key = keyBytes(VAPID_KEY);
    return reg.pushManager.getSubscription().then(function (sub) {
      var had = sub && sub.options && sub.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
      var same = !had || (had.length === key.length && Array.prototype.every.call(had, function (b, i) { return b === key[i]; }));
      if (sub && same) return sub;
      return (sub ? sub.unsubscribe().catch(noop) : Promise.resolve()).then(function () {
        return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      });
    });
  }

  function turnOnAlerts() {
    if (alertsView.busy) return;
    var support = alertsSupport(true);
    var user = loadSnapUser();
    if (support !== 'ok' || !user) { showAlertsNote(''); return; }
    // iOS shows the permission prompt only when it is asked straight from the tap, before anything asynchronous.
    var asked;
    try { asked = Notification.requestPermission(); } catch (e) { asked = null; }
    alertsView = { busy: 'on', note: '', warn: false };
    paintAlerts();
    Promise.resolve(asked).then(function (answer) {
      var permission = answer || Notification.permission;
      if (permission !== 'granted') throw new Error(permission === 'denied' ? 'denied' : 'dismissed');
      return workerReady();
    }).then(pushSubscription).then(function (sub) {
      return gufoApi('push/subscribe', {
        inviteCode: state.invite, userId: user.userId, userSecret: user.userSecret, subscription: sub.toJSON()
      }).then(function (r) {
        if (r.status !== 200) throw new Error(r.status === 404 ? 'gone' : 'server');
      });
    }).then(function () {
      setAlertsOn(true);
      alertsSeenAt = 0;
      showAlertsNote('Trade alerts are on. Send a test to see what one looks like.');
    }, function (err) {
      var why = err && err.message;
      if (why === 'denied') showAlertsNote('');
      else if (why === 'dismissed') showAlertsNote('No problem. Tap again whenever you want alerts.');
      else if (why === 'gone') showAlertsNote('The Gufo can’t see your paper account right now. Link it again on Performance, then turn alerts on.', true);
      else showAlertsNote('Couldn’t turn on alerts just now. Try again in a moment.', true);
    });
  }

  function sendTestAlert() {
    if (alertsView.busy) return;
    alertsView = { busy: 'test', note: '', warn: false };
    paintAlerts();
    currentSubscription().then(function (sub) {
      if (!sub) return { status: 404, body: {} };
      return gufoApi('push/test', { inviteCode: state.invite, subscription: sub.toJSON() });
    }).then(function (r) {
      if (r.status === 200) {
        if (BETA) alertsAsk = 'ask'; // setup step 5: "Did it arrive?"
        showAlertsNote('Sent. It should arrive in a few seconds.');
        return;
      }
      if (r.status === 404 || r.status === 410) {
        setAlertsOn(false);
        showAlertsNote('Alerts had switched off. Turn the switch on to start them again.', true);
        return;
      }
      showAlertsNote('Couldn’t send a test just now. Try again in a moment.', true);
    }, function () {
      showAlertsNote('Couldn’t send a test just now. Try again in a moment.', true);
    });
  }

  // Tell the server to stop, then forget this phone's subscription. invite: the code to send (Replay clears state).
  function dropAlerts(invite) {
    setAlertsOn(false);
    return currentSubscription().then(function (sub) {
      if (!sub) return undefined;
      return gufoApi('push/unsubscribe', { inviteCode: invite, subscription: sub.toJSON() }).then(function () {
        return sub.unsubscribe();
      });
    }).catch(noop);
  }

  function turnOffAlerts() {
    if (alertsView.busy) return;
    alertsView = { busy: 'off', note: '', warn: false };
    paintAlerts();
    dropAlerts(state.invite).then(function () {
      if (navigator.clearAppBadge) navigator.clearAppBadge().catch(noop);
      showAlertsNote('Trade alerts are off.');
    });
  }

  // The app was opened or came to the front: clear the icon badge, and tell the server it was read (at most twice a minute).
  var alertsSeenAt = 0;
  function alertsSeen() {
    if (navigator.clearAppBadge) navigator.clearAppBadge().catch(noop);
    if (LAB || !alertsOn() || !SNAP_ON || !VAPID_KEY || !('serviceWorker' in navigator)) return;
    if (Date.now() - alertsSeenAt < 30000) return;
    alertsSeenAt = Date.now();
    currentSubscription().then(function (sub) {
      if (!sub) { setAlertsOn(false); paintAlerts(); return undefined; } // turned off in Settings, or the push service dropped it
      // GG-22: the trades the Gufo closed (and notified) since the app was last opened; the server then counts from 0.
      return gufoApi('push/seen', { inviteCode: state.invite, subscription: sub.toJSON() }).then(function (r) {
        if (r.status !== 200) return;
        if (r.body.subscribed === false) { setAlertsOn(false); paintAlerts(); return; }
        rememberOwner(r.body.owner); // Gufo Trader: the server's word on this code (a boolean, or nothing)
        showUnseen(r.body);
      });
    }).catch(noop);
  }

  // Trades closed since the last open: straight to Performance with their cards pulsing (Sam, 12-08 ~10:30).
  function showUnseen(body) {
    var trades = Array.isArray(body.trades) ? body.trades.filter(function (t) {
      return t && typeof t.key === 'string' && t.key && t.key.length <= 80;
    }) : [];
    if (!(Number(body.unseen) > 0) || !trades.length || !state.onboarded) return;
    if (Date.now() - alertTapAt < TAP_WINS_MS) return; // an alert's tap just brought us here: its day stays shown
    pendingTrades = trades.map(function (t) { return { trade: t.key, account: '' }; });
    // Build 57: never pull her off the key page's panel (her pastes would go); Performance pulses them when next opened.
    if (keyPanelOpen) return;
    if (current === 'performance') loadPerformance(); // fresh numbers (the new trades), then the pulse
    else navigate('performance');
  }

  // A trade alert's address ('./#/performance?trade=...'), opened in this window.
  function openAlertUrl(raw) {
    var url;
    try { url = new URL(raw, window.location.href); } catch (e) { return; }
    if (url.origin !== window.location.origin || url.pathname !== window.location.pathname || !/^#\/performance\?/.test(url.hash)) return;
    if (window.location.hash !== url.hash) window.location.hash = url.hash; // hashchange does the rest
  }

  // Gufo Lab: a sample of the day's alert, for yesterday in the sample record (one trade, the OWLS short: +$72.00).
  // The tap lands on that day like the real one. No price in it, like the real one.
  function sampleAlert() {
    var now = new Date();
    var closed = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 14, 2); // the OWLS cover (SAMPLE_FILLS)
    var day = window.GufoTrades && window.GufoTrades.marketDay ? window.GufoTrades.marketDay(closed.getTime()) : '';
    return {
      title: 'Trade Alert', // as the real one (api-server notify.js NOTIFY_TITLE)
      body: 'Demo · The Gufo closed 1 trade yesterday: +$72.00',
      url: './#/performance?day=' + (day || sampleYmd(1)) + '&account=demo-' + DEMO_ACCOUNT.last4
    };
  }

  function previewAlert() {
    var sample = sampleAlert();
    var support = alertsSupport(false);
    var fallback = function (why) {
      // No notification here: show where an alert's tap goes instead.
      showAlertsNote((alertsNote(why) || 'Notifications aren’t allowed here.') + ' Here is where an alert takes you.', true);
      openAlertUrl(sample.url);
    };
    if (support !== 'ok') { fallback(support); return; }
    var asked;
    try { asked = Notification.permission === 'granted' ? 'granted' : Notification.requestPermission(); } catch (e) { asked = null; }
    Promise.resolve(asked).then(function (answer) {
      var permission = answer || Notification.permission;
      if (permission !== 'granted') throw new Error(permission);
      return workerReady();
    }).then(function (reg) {
      var icon = new URL('icons/icon-192.png', reg.scope).href;
      return reg.showNotification(sample.title, { body: sample.body, icon: icon, badge: icon, tag: 'gufo-demo', data: { url: sample.url, badge: 1 } });
    }).then(function () {
      if (navigator.setAppBadge) navigator.setAppBadge(1).catch(noop);
      showAlertsNote('Sent. Tap the alert to see the sample trade.');
    }, function (err) {
      fallback(err && err.message === 'denied' ? 'denied' : '');
    });
  }

  // After Performance has loaded: if the day's alert (the trades closed that day, New York's calendar), Build 23's
  // per-trade alert (one trade) or the trades closed since the last open (several) brought us here, show them and
  // pulse them for a few seconds. Tapping a card then opens its chart (GG-23).
  var pulseTimer = 0;
  function revealTrade() {
    var want = pendingTrades;
    if (!want || !want.length || current !== 'performance' || perf.status !== 'ok' || !perf.data || !window.GufoTrades || !window.GufoTrades.findTrade) return;
    pendingTrades = null;
    var accounts = perf.data.accounts;
    var acct = want[0].account;
    var target = acct ? accounts.filter(function (a) { return keyOf(a) === acct; })[0] : null;
    if (target && target !== pickPerfAccount(accounts)) pickAccount(keyOf(target));
    var record = recordOf(pickPerfAccount(accounts));
    var byDay = !!want[0].day;
    var trades = [];
    want.forEach(function (w) {
      var found = !record ? [] : w.day ? record.trades.filter(function (tr) {
        return tr.closedAt && window.GufoTrades.marketDay(tr.closedAt) === w.day;
      }) : [window.GufoTrades.findTrade(record, w.trade)];
      found.forEach(function (t) { if (t && trades.indexOf(t) === -1) trades.push(t); });
    });
    if (!trades.length) {
      announce(byDay ? 'That day’s trades aren’t in the record yet. Try Refresh in a minute.'
        : 'That trade isn’t in the record yet. Try Refresh in a minute.');
      return;
    }
    var keys = trades.map(window.GufoTrades.tradeKey);
    var all = record.open.concat(record.trades).map(window.GufoTrades.tradeKey);
    if (keys.some(function (k) { return all.indexOf(k) >= PERF_TRADES_SHOWN; }) && !perf.showAllTrades) perf.showAllTrades = true;
    pulse = { keys: keys, until: Date.now() + 4000 };
    $all('.perf-row.is-pulse').forEach(function (r) { r.classList.remove('is-pulse'); });
    paintPerformance(); // draws the pulsing rows (and every row, if one was beyond the first few)
    var rows = $all('[data-trade]', $('#perf-body')).filter(function (r) { return keys.indexOf(r.getAttribute('data-trade')) !== -1; });
    if (!rows.length) return;
    var row = rows[0];
    var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!row.hasAttribute('tabindex')) row.setAttribute('tabindex', '-1'); // a chart row keeps its 0 (it is a button)
    try { row.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' }); } catch (e) { row.scrollIntoView(); }
    try { row.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    announce(trades.length === 1 ? 'Showing your ' + trades[0].symbol + ' trade.'
      : byDay ? 'Showing the ' + trades.length + ' trades the Gufo closed that day.'
        : 'Showing the ' + trades.length + ' trades the Gufo closed since you last opened it.');
    window.clearTimeout(pulseTimer);
    pulseTimer = window.setTimeout(function () {
      pulse = { keys: [], until: 0 };
      $all('.perf-row.is-pulse').forEach(function (r) { r.classList.remove('is-pulse'); });
    }, 4000);
  }


  function finishOnboarding() {
    state.onboarded = true;
    saveState();
    navigate('home');
  }

  function replayIntro() {
    closeSheet(true);
    if (alertsOn()) dropAlerts(state.invite); // best effort; the phone forgets alerts either way
    unlinkSnapUser(loadSnapUser(), state.invite); // best effort; the phone forgets the user either way
    clearSnapUser();
    clearState(); // includes the "paper linked" flag and the linked account
    clearAccounts(); // the picked account and the list of linked ones
    clearPendingSignIn();
    if (BETA) { // the steps, from 1 again
      try {
        window.localStorage.removeItem(SETUP_KEY);
        window.localStorage.removeItem(OLD_SETUP_KEY);
      } catch (e) { /* ignore */ }
    }
    setupRevisit = false;
    engineAsk = false;
    stopIntake();
    intake = { state: '', tail: '', busy: false, request: intake.request + 1, timer: 0, lastAt: 0, notBefore: 0, until: 0, since: 0, opened: false };
    alertsAsk = '';
    setupAcct = { request: setupAcct.request + 1, status: '', last4: '', key: '', equity: null, bp: null, currency: '' };
    recheck = { busy: false, error: false };
    linkFailed = false;
    snapView = '';
    relinking = false;
    setSnapBusy(false);
    perf.request++; // drop any Performance answer still on its way
    perf.status = 'idle';
    perf.data = null;
    perf.showAllOrders = false;
    perf.showAllTrades = false;
    forgetCharts();
    state = defaults();
    inviteInput.value = '';
    inviteError.hidden = true;
    inviteInput.classList.remove('is-invalid');
    inviteInput.removeAttribute('aria-invalid');
    navigate('welcome');
  }

  function goBack() {
    var walk = [BETA_OVERVIEW].concat(BETA_STEPS, ['done']);
    if (state.onboarded && BETA && setupRevisit && walk.indexOf(current) !== -1) { // Gufo Beta: walking the steps again
      var j = walk.indexOf(current);
      navigate(j > 0 ? walk[j - 1] : setupFrom);
      return;
    }
    if (state.onboarded && current === 'connect') { // reached from Performance
      navigate('performance');
      return;
    }
    var i = ONBOARDING.indexOf(current);
    if (i > 0) navigate(ONBOARDING[i - 1]);
  }

  /* ---------- Events ---------- */

  inviteForm.addEventListener('submit', submitInvite);
  inviteInput.addEventListener('input', function () {
    if (!inviteError.hidden) {
      inviteError.hidden = true;
      inviteInput.classList.remove('is-invalid');
      inviteInput.removeAttribute('aria-invalid');
    }
  });

  document.addEventListener('click', function (event) {
    var link = event.target.closest('a[data-alpaca-link]');
    if (link) { wentToAlpaca(link); return; } // no preventDefault: the link itself opens Alpaca
    var setupLink = BETA ? event.target.closest('a[data-beta-link]') : null; // Gufo Beta's steps: likewise
    if (setupLink) {
      if (setupLink.getAttribute('href') === '#') { event.preventDefault(); return; } // no key page yet
      if (setupLink.getAttribute('data-beta-link') === 'intake' && (handoff.busy || handoffApplies())) {
        event.preventDefault(); // step 4 with the hand-off: the server's token first, then the page (openKeyPage)
        openKeyPage(setupLink);
        return;
      }
      setupLinkOpened(setupLink);
      return;
    }

    var chartRow = event.target.closest('[data-chart-id]'); // GG-23: a trade row with a chart
    if (chartRow) { openChartRow(chartRow); return; }

    var el = event.target.closest('button, [data-sheet-close]');
    if (!el) return;

    if (el.hasAttribute('data-sheet-close')) { closeSheet(); return; }
    if (el.hasAttribute('data-beta-next')) {
      if (el.getAttribute('aria-disabled') === 'true') { // Build 52: step 3's Next, held (red, or reading the balance)
        var holdLever = currentLever(loadSetup());
        announce(leverShort(holdLever) ? shortMessage(holdLever) + ' Fix it in Alpaca, then tap Check again.' : 'Reading your balance. One moment.');
        return;
      }
      var did = el.getAttribute('data-beta-done'); // Gufo Beta: "I'm in" (account) and "Done" (margin) count the step done
      if (did === 'account' || did === 'margin') { var change = {}; change[did] = 1; setSetup(change); }
      setupNext();
      return;
    }
    if (BETA && el.hasAttribute('data-engine')) { engineSaid(el.getAttribute('data-engine')); return; }
    // Gufo Beta (Build 40): a checklist row (Overview, All set, Home) opens its step (paintChecklist).
    if (BETA && el.hasAttribute('data-setup-step')) { startSetupWalk(el.getAttribute('data-setup-step')); return; }
    if (el.hasAttribute('data-go')) {
      var to = el.getAttribute('data-go');
      // Gufo Beta: How's "Sounds good" goes to the Overview of the setup steps (Connect is step 3 there).
      if (BETA && to === 'connect' && current === 'how') to = BETA_OVERVIEW;
      // After setup, the Connect step's Continue goes back to Performance (Done is a setup-only screen).
      navigate(state.onboarded && to === 'done' ? 'performance' : to);
      return;
    }
    if (el.hasAttribute('data-tab')) { navigate(el.getAttribute('data-tab')); return; }
    if (el.hasAttribute('data-account')) { pickAccount(el.getAttribute('data-account')); return; }

    switch (el.id) {
      case 'back': goBack(); break;
      case 'alpaca-yes': confirmSetup(); break;
      case 'alpaca-connect': connectAlpaca(); break;
      case 'snap-connect': if (DEMO_ON) openDemoLink(); else linkSnapTrade(); break;
      case 'beta-snap-connect': if (BETA) linkSnapTrade(); break; // Gufo Beta step 3
      case 'beta-recheck': recheckLink(); break; // step 3, red: unlink, then link again for a fresh reading
      case 'beta-handoff-open': if (BETA) reopenKeyPage(); break; // step 4: "Page didn't open? Open it here"
      case 'keypage-browser': if (BETA) keyPageInBrowser(); break; // Build 57: the panel's "Trouble?"
      case 'beta-change-invite': navigate('welcome'); break;
      case 'demo-link-simulate': simulateDemoLink(); break;
      case 'snap-change-invite': navigate('welcome'); break;
      case 'finish': finishOnboarding(); break;
      case 'replay': replayIntro(); break;
      case 'perf-link': navigate('connect'); break;
      case 'perf-relink': relinking = true; navigate('connect'); break;
      case 'perf-refresh': case 'perf-retry': loadPerformance(); break;
      case 'perf-more': perf.showAllOrders = true; paintPerformance(); break;
      case 'perf-more-trades': perf.showAllTrades = true; paintPerformance(); break;
      case 'perf-link-another': case 'home-link-another': linkAnother(); break;
      case 'about-setup': if (BETA) startSetupWalk(BETA_OVERVIEW); break; // Gufo Beta: the Overview, then the steps again (Home's Setup card went in Build 56)
      case 'beta-overview-start': if (BETA) startSetupWalk(firstUnfinished()); break; // the Overview's "Let's start"
      case 'home-finish-setup': case 'done-finish-setup': if (BETA) startSetupWalk(firstUnfinished()); break;
      case 'beta-alerts-switch': toggleAlerts(); break; // Gufo Beta step 5 (on: permission inside this tap)
      case 'beta-alerts-test': sendTestAlert(); break;
      case 'beta-alerts-yes': alertsArrived(true); break;
      case 'beta-alerts-notyet': alertsArrived(false); break;
      case 'perf-stop': openStopTracking(); break;
      case 'home-unlink': if (BETA) openStopTracking(unlinkTarget()); break; // Gufo Trader (Build 56)
      case 'invite-page': openInvitePage(); break; // Gufo Trader (Build 56): the owner's Invite page
      case 'invite-qr-again': makeInviteQr(); break;
      case 'stop-confirm': confirmStopTracking(); break;
      case 'alerts-on': turnOnAlerts(); break; // asks for permission inside this tap (iOS requires it)
      case 'alerts-switch': toggleAlerts(); break; // GG-22: the stable switch (on: permission inside this tap)
      case 'alerts-test': sendTestAlert(); break;
      case 'alerts-off': turnOffAlerts(); break;
      case 'alerts-preview': previewAlert(); break;
      default: break;
    }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && openSheetEl) closeSheet();
    // A chart row is a button (role="button"): Enter or Space opens it.
    var t = event.target;
    if ((event.key === 'Enter' || event.key === ' ') && t && t.hasAttribute && t.hasAttribute('data-chart-id')) {
      event.preventDefault();
      openChartRow(t);
    }
  });

  window.addEventListener('hashchange', function () {
    var was = current;
    navigate(routeFromHash());
    // A trade alert tapped while Performance is already open: fetch again (the new fill) and then pulse it.
    if (pendingTrades && was === 'performance' && current === 'performance') loadPerformance();
  });

  // A trade alert tapped while the Gufo is open: sw.js brings this window forward and sends where to go.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (event) {
      var d = event.data;
      if (!d || d.type !== 'GUFO_OPEN' || typeof d.url !== 'string') return;
      openAlertUrl(d.url);
    });
  }
  // Opened or back in front: the badge is read.
  document.addEventListener('visibilitychange', function () { if (!document.hidden) alertsSeen(); });
  // Step 4's key check (Build 55): never in the background. Back in front on step 4: check now (after the 15 s gap) and,
  // if the key page was opened this visit, keep checking for 2 more minutes.
  document.addEventListener('visibilitychange', function () {
    if (!BETA || !STATUS_ON) return;
    if (document.hidden) { stopIntake(); return; }
    if (current !== 'engine') return;
    if (intake.opened) watchIntake();
    askIntake();
    paintSetup();
  });
  window.addEventListener('focus', alertsSeen);

  // Swiped back from SnapTrade to a page iOS kept in memory: the button must not stay stuck on "Opening...".
  window.addEventListener('pageshow', function (event) {
    if (event.persisted && snapBusy) setSnapBusy(false);
  });

  scroller.addEventListener('scroll', function () {
    topbar.classList.toggle('is-scrolled', scroller.scrollTop > 4);
  }, { passive: true });

  /* ---------- Start ---------- */

  var startRoute = routeFromHash() || (state.onboarded ? 'home' : state.step);
  var signInResult = null;
  if (alpacaReturn) {
    signInResult = finishAlpacaReturn(alpacaReturn);
    alpacaReturn = null;
    if (signInResult && !state.onboarded) startRoute = 'connect'; // show the result where they left
  } else {
    dropStalePendingSignIn();
  }
  var snapStatus = null;
  if (snapReturn) {
    if (SNAP_ON) {
      snapStatus = snapReturn.status;
      snapView = 'checking';
      // Show the result where they left: the Connect step (during setup, or reached from Performance after it).
      startRoute = 'connect';
      // Back from linking again while an older link is still saved: until the check says "linked", the Connect
      // step must not show the old account as if it were the new one.
      relinking = !!(state.paperLinked && state.account);
      // Gufo Beta, after setup: back as step 3 of a walk through the steps (Home's "Finish setup"), not Performance's.
      if (BETA && state.onboarded) setupRevisit = takeWalk();
    }
    snapReturn = null;
  }
  navigate(startRoute);
  if (addressInvite) takeAddressInvite(addressInvite); // Gufo Trader: a code handed over by the welcome page
  else if (BETA) takePendingInvite(); // Gufo Trader (Build 61): the code the welcome page left in this site's storage
  addressInvite = '';
  if (BETA) {
    // Build 61: back to the front on the first slide with no code yet (she opened the app before the welcome page)?
    document.addEventListener('visibilitychange', function () { if (!document.hidden) takePendingInvite(); });
  }
  // GG-22/23: is this Sam's own code? (the charts list answers only it). Decides the Trade alerts switch on Home; on
  // Performance the same call also brings the chart links. Asked once at start, then after each Performance load.
  if (CHARTS_ON && state.onboarded && state.paperLinked && startRoute !== 'performance') loadCharts();
  else if (state.onboarded) askOwner(); // Gufo Trader: About's owner check, for a phone set up before Build 54
  alertsSeen();
  if (signInResult === 'linked') announce("Paper account linked. Prototype: the Gufo can't place trades yet.");
  else if (signInResult === 'failed') announce("Alpaca didn't link the account. Try again?");
  if (snapStatus !== null) {
    announce('Checking the link with SnapTrade.');
    checkSnapAccounts(snapStatus, 0);
  }
})();
