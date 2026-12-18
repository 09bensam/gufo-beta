/*
 * The Groovy Gufo: the trade record. Pairs a paper account's own FILLS into round-trip trades. Pure: no DOM, no
 * network, no storage. Loaded by index.html before app.js (window.GufoTrades) and by api-server/test/trades.test.js.
 *
 * A fill is {time (ISO), symbol, side, qty (filled, > 0), price (average fill price)}, as /api/performance sends them.
 * Per symbol, in time order, a round trip runs from flat to flat:
 *   - entering: SELL_SHORT / SELL / SELL_TO_OPEN while flat opens a SHORT; BUY / BUY_TO_OPEN opens a LONG;
 *     more fills in the same direction add to it (an entry filled in several orders is one trade);
 *   - exiting: fills in the other direction close it, first in first out (an exit in several orders is one trade);
 *     a fill bigger than what is open closes the trade and opens a new one with the rest, unless its side can only
 *     close (BUY_COVER, BUY_TO_CLOSE, SELL_TO_CLOSE), then the rest is set aside as unpaired;
 *   - an exit with no entry before it (the entry is older than the order history) is counted as unpaired, not traded.
 * Realized P&L per closed share: (exit − entry) for a long, (entry − exit) for a short. P&L % is against the entry
 * cost of the shares closed. A trade still open at the end is reported as open, with any part already closed counted
 * in realized P&L. Nothing is estimated: no fees are known, so none are taken off. The trade record shows each trade's
 * % of the account (pctOfAccount), not this % of the move (2026-12-14).
 */
(function (root) {
  'use strict';

  var EPS = 1e-9;
  var CLOSE_ONLY = ['BUY_COVER', 'BUY_TO_COVER', 'BUY_TO_CLOSE', 'SELL_TO_CLOSE'];
  var MARKET_TZ = 'America/New_York';

  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function cents(n) { return Math.round(n * 100) / 100; }
  function price4(n) { return Math.round(n * 10000) / 10000; }

  function direction(side) {
    if (/^BUY/.test(side)) return 1;
    if (/^SELL/.test(side)) return -1;
    return 0;
  }

  // "2026-12-04" for the US market's calendar day of a time (the strategy trades New York hours).
  var dayFormat = null;
  function marketDay(time) {
    var d = new Date(typeof time === 'number' ? time : Date.parse(time));
    if (isNaN(d.getTime())) return '';
    try {
      if (!dayFormat) dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: MARKET_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
      var parts = {};
      dayFormat.formatToParts(d).forEach(function (p) { parts[p.type] = p.value; });
      return parts.year + '-' + parts.month + '-' + parts.day;
    } catch (e) {
      return d.toISOString().slice(0, 10);
    }
  }

  function cleanFills(fills) {
    var out = [];
    (Array.isArray(fills) ? fills : []).forEach(function (f, i) {
      if (!f || typeof f !== 'object') return;
      var t = Date.parse(f.time);
      var qty = num(f.qty);
      var price = num(f.price);
      var side = typeof f.side === 'string' ? f.side.toUpperCase() : '';
      var symbol = typeof f.symbol === 'string' ? f.symbol : '';
      if (!isFinite(t) || !symbol || qty === null || qty <= 0 || price === null || price <= 0 || !direction(side)) return;
      out.push({ t: t, time: new Date(t).toISOString(), symbol: symbol, side: side, qty: qty, price: price, i: i });
    });
    out.sort(function (a, b) { return a.t - b.t || a.i - b.i; });
    return out;
  }

  function openTrade(f, dir, qty) {
    return {
      symbol: f.symbol, dir: dir, openedAt: f.time, closedAt: null,
      lots: [{ qty: qty, price: f.price }], openQty: qty,
      entryQty: qty, entryValue: qty * f.price, exitQty: 0, exitValue: 0,
      realized: 0, closedCost: 0, events: [], fills: 1
    };
  }

  // Close qty of trade at the fill's price, first in first out.
  function closeLots(trade, f, qty) {
    var left = qty;
    var pnl = 0;
    var cost = 0;
    while (left > EPS && trade.lots.length) {
      var lot = trade.lots[0];
      var m = Math.min(lot.qty, left);
      pnl += (f.price - lot.price) * m * trade.dir;
      cost += lot.price * m;
      lot.qty -= m;
      left -= m;
      if (lot.qty <= EPS) trade.lots.shift();
    }
    trade.openQty -= qty - left;
    if (trade.openQty < EPS) trade.openQty = 0;
    trade.realized += pnl;
    trade.closedCost += cost;
    trade.exitQty += qty - left;
    trade.exitValue += (qty - left) * f.price;
    trade.closedAt = f.time;
    trade.fills++;
    trade.events.push({ time: f.time, pnl: pnl });
    return qty - left;
  }

  function view(trade, open) {
    var entryPrice = trade.entryQty ? trade.entryValue / trade.entryQty : null;
    var exitPrice = trade.exitQty ? trade.exitValue / trade.exitQty : null;
    return {
      symbol: trade.symbol,
      side: trade.dir < 0 ? 'short' : 'long',
      open: open,
      openedAt: trade.openedAt,
      closedAt: open ? null : trade.closedAt,
      qty: price4(trade.entryQty),
      openQty: price4(trade.openQty),
      entryPrice: entryPrice === null ? null : price4(entryPrice),
      exitPrice: exitPrice === null ? null : price4(exitPrice),
      realizedPnl: cents(trade.realized),
      realizedPnlPct: trade.closedCost > EPS ? Math.round((trade.realized / trade.closedCost) * 10000) / 100 : null,
      fills: trade.fills,
      events: trade.events.map(function (e) { return { time: e.time, pnl: cents(e.pnl) }; })
    };
  }

  /**
   * @returns {{trades: Array, open: Array, unpaired: number, totals: {trades, wins, losses, winPct, realizedPnl}}}
   *   trades: closed round trips, newest first; open: trades still open, newest first.
   */
  function pair(fills) {
    var current = {};
    var closed = [];
    var unpaired = 0;
    cleanFills(fills).forEach(function (f) {
      var dir = direction(f.side);
      var qty = f.qty;
      var trade = current[f.symbol];
      if (trade && dir === trade.dir) {
        trade.lots.push({ qty: qty, price: f.price });
        trade.openQty += qty;
        trade.entryQty += qty;
        trade.entryValue += qty * f.price;
        trade.fills++;
        return;
      }
      if (trade) {
        qty -= closeLots(trade, f, Math.min(qty, trade.openQty));
        if (trade.openQty <= EPS) {
          closed.push(trade);
          delete current[f.symbol];
        }
        if (qty <= EPS) return;
      }
      if (CLOSE_ONLY.indexOf(f.side) !== -1) { unpaired++; return; } // an exit without its entry
      current[f.symbol] = openTrade(f, dir, qty);
    });

    var byNewest = function (a, b) { return Date.parse(b.closedAt || b.openedAt) - Date.parse(a.closedAt || a.openedAt); };
    var trades = closed.map(function (t) { return view(t, false); }).sort(byNewest);
    var open = Object.keys(current).map(function (k) { return view(current[k], true); }).sort(byNewest);
    var wins = trades.filter(function (t) { return t.realizedPnl > 0.004; }).length;
    var losses = trades.filter(function (t) { return t.realizedPnl < -0.004; }).length;
    var realized = closed.reduce(function (s, t) { return s + t.realized; }, 0) +
      Object.keys(current).reduce(function (s, k) { return s + current[k].realized; }, 0);
    return {
      trades: trades,
      open: open,
      unpaired: unpaired,
      totals: {
        trades: trades.length,
        wins: wins,
        losses: losses,
        winPct: trades.length ? Math.round((wins / trades.length) * 1000) / 10 : null,
        realizedPnl: cents(realized)
      }
    };
  }

  /**
   * Day P&L, or null when it can't be known honestly.
   *   1. From the trades: today's realized P&L (market day, New York) plus today's open P&L. Only when everything that
   *      bears on today started today: every trade closed today was opened today, every open trade was opened today,
   *      and every open position is one of those open trades (so its whole open P&L is today's).
   *   2. Otherwise, from SnapTrade's estimated value history (beta add-on): the last point minus the one before.
   *   3. Otherwise null: not shown.
   * @param {{record, positions: Array|null, unrealizedPnl: number|null, history: {points}|null, now: number}} input
   */
  function dayPnl(input) {
    var record = input.record;
    var today = marketDay(input.now);
    var positions = Array.isArray(input.positions) ? input.positions : null;
    if (record && positions && today) {
      var clean = true;
      var realized = 0;
      record.trades.concat(record.open).forEach(function (t) {
        t.events.forEach(function (e) {
          if (marketDay(e.time) !== today) return;
          realized += e.pnl;
          if (marketDay(t.openedAt) !== today) clean = false;
        });
      });
      var openToday = record.open.filter(function (t) { return marketDay(t.openedAt) === today; });
      if (openToday.length !== record.open.length) clean = false;
      var openSymbols = openToday.map(function (t) { return t.symbol; });
      positions.forEach(function (p) { if (!p || openSymbols.indexOf(p.symbol) === -1) clean = false; });
      var unrealized = positions.length ? num(input.unrealizedPnl) : 0;
      if (unrealized === null) clean = false;
      if (clean) return { value: cents(realized + unrealized), source: 'trades', day: today };
    }
    var points = input.history && Array.isArray(input.history.points) ? input.history.points.filter(function (p) {
      return p && typeof p.date === 'string' && num(p.value) !== null;
    }) : [];
    if (points.length >= 2) {
      var last = points[points.length - 1];
      var prev = points[points.length - 2];
      return { value: cents(last.value - prev.value), source: 'history', from: prev.date, to: last.date };
    }
    return null;
  }

  /**
   * A round trip's key: "SYMBOL@<entry time in ms>" (its first fill). Trade alerts (api-server push.js) send the key
   * of the FILL that triggered them, "SYMBOL@<fill time in ms>", which findTrade resolves to its round trip.
   */
  function tradeKey(trade) {
    return trade.symbol + '@' + Date.parse(trade.openedAt);
  }

  var KEY_SLACK_MS = 120000; // a fill time from another source (e.g. a bot signal) may differ by a little

  /**
   * The round trip a key points at: the trade of that symbol whose span (entry to exit; open trades: to now) holds the
   * key's time, within KEY_SLACK_MS; the closest one wins. null when none does (e.g. not synced yet).
   */
  function findTrade(record, key) {
    if (!record || typeof key !== 'string') return null;
    var at = key.lastIndexOf('@');
    var symbol = at > 0 ? key.slice(0, at) : '';
    var t = Number(key.slice(at + 1));
    if (!symbol || !isFinite(t)) return null;
    var best = null;
    var bestGap = Infinity;
    record.open.concat(record.trades).forEach(function (tr) {
      if (tr.symbol !== symbol) return;
      var from = Date.parse(tr.openedAt);
      var to = tr.open ? Infinity : Date.parse(tr.closedAt);
      var gap = t < from ? from - t : t > to ? t - to : 0;
      if (gap <= KEY_SLACK_MS && gap < bestGap) { best = tr; bestGap = gap; }
    });
    return best;
  }

  /**
   * "Since <run> started", from the trade record (Build 23): the realized P&L of every exit on or after `since` (a New
   * York date, 'YYYY-MM-DD'), plus the open P&L when it is known. Not SnapTrade's equity: on the free plan that is
   * refreshed about once a day, so it can still read the starting balance after trades have closed; the order history
   * (the record's source) is fresher.
   * @returns {{realized, open, total, trades}|null} open is null when not known (total then counts the closed part only)
   */
  function sinceStart(record, since, openPnl) {
    if (!record || typeof since !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return null;
    var realized = 0;
    var trades = 0;
    record.trades.concat(record.open).forEach(function (t) {
      var counted = false;
      (t.events || []).forEach(function (e) {
        var day = marketDay(e.time);
        if (day && day >= since) { realized += e.pnl; counted = true; }
      });
      if (counted && !t.open) trades++;
    });
    var open = num(openPnl);
    return { realized: cents(realized), open: open === null ? null : cents(open), total: cents(realized + (open || 0)), trades: trades };
  }

  /**
   * Each trade's result as a share of the ACCOUNT, not of the stock's move (Sam, 2026-12-14): its $ ÷ the account's
   * value at the start of the New York day it was entered (start-of-day equity), so a day's trades compare fairly.
   *   1. start known ({balance > 0, since}: config.js startingBalances, or Lab's sample start): start-of-day equity for day
   *      D = start.balance + the realized P&L of every exit in the record dated from start.since up to (not including)
   *      D. The strategy is flat overnight, so this is exact up to fees. A trade entered before start.since gets none.
   *   2. No start: from SnapTrade's equity and its as-of time (asOf.balances): equity − the realized P&L of exits from
   *      D's start up to the as-of time (+ any after the as-of time but before D, when D is later). None when a
   *      position was open at the as-of time (its open P&L would be in the equity), when a held position isn't in the
   *      record, or when equity, the as-of time or the positions are missing.
   *   Never against $0 or less: no % then. The $: a closed trade's (or a part-closed open trade's) realized P&L; an
   *   open trade with nothing closed yet: its position's open P&L (positions: the account's [{symbol, unrealizedPnl}]).
   * @returns {Object} tradeKey(trade) → % (2 decimals); a trade without one is left out.
   */
  function pctOfAccount(record, start, equity, asOf, positions) {
    var out = {};
    if (!record || !Array.isArray(record.trades) || !Array.isArray(record.open)) return out;
    var all = record.open.concat(record.trades);
    var events = [];
    all.forEach(function (t) {
      (t.events || []).forEach(function (e) {
        var ms = e ? Date.parse(e.time) : NaN;
        if (isFinite(ms) && num(e.pnl) !== null) events.push({ t: ms, day: marketDay(ms), pnl: e.pnl });
      });
    });
    var held = Array.isArray(positions) ? positions.filter(function (p) { return p && typeof p.symbol === 'string'; }) : null;
    var balance = start && typeof start === 'object' ? num(start.balance) : null;
    var since = start && typeof start === 'object' && typeof start.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(start.since) ? start.since : '';

    var dayStart;
    if (balance !== null && balance > 0 && since) {
      dayStart = function (day) {
        if (day < since) return null;
        return events.reduce(function (s, e) { return e.day >= since && e.day < day ? s + e.pnl : s; }, balance);
      };
    } else {
      var eq = num(equity);
      var asMs = typeof asOf === 'string' ? Date.parse(asOf) : NaN;
      var usable = eq !== null && isFinite(asMs) && held !== null;
      if (usable) {
        all.forEach(function (t) {
          var from = Date.parse(t.openedAt);
          var to = t.open ? Infinity : Date.parse(t.closedAt);
          if (!(from > asMs) && !(to <= asMs)) usable = false; // open at the as-of time (or its times are unknown)
        });
        held.forEach(function (p) {
          if (!record.open.some(function (t) { return t.symbol === p.symbol; })) usable = false; // held from before the record
        });
      }
      dayStart = !usable ? function () { return null; } : function (day) {
        return events.reduce(function (s, e) {
          if (e.t <= asMs && e.day >= day) return s - e.pnl; // in the equity, but on or after D's start
          if (e.t > asMs && e.day < day) return s + e.pnl; // not in the equity yet, but before D's start
          return s;
        }, eq);
      };
    }

    all.forEach(function (t) {
      var value = null;
      if (!t.open || t.openQty < t.qty) value = num(t.realizedPnl);
      else if (held) {
        var pos = held.filter(function (p) { return p.symbol === t.symbol; })[0];
        value = pos ? num(pos.unrealizedPnl) : null;
      }
      var day = marketDay(t.openedAt);
      if (value === null || !day) return;
      var base = dayStart(day);
      if (base === null || !isFinite(base) || base <= EPS) return;
      out[tradeKey(t)] = Math.round((value / base) * 10000) / 100;
    });
    return out;
  }

  var MATCH_SLACK_MS = 5 * 60 * 1000;

  /**
   * GG-23: which of the record's round trips have a chart. days: the server's /api/charts/list answer (bot-builder's
   * trades, per New York trading date). A round trip matches a chart by symbol and the New York date of its entry; with
   * more than one trade of that stock that day, by their order within the day (oldest first, the sender's k). If the
   * two sides count that day's trades differently, each takes the chart whose entry is nearest its own, within 5
   * minutes, or none. Only days sent for this account (account_tail = its last 4) when both are known.
   * @returns {Object} tradeKey(trade) → {date, id, tail?} (tail: the day's account_tail, upper case, when the server
   *   gave one: the chart is asked for that account, GG-26 phase B, since two accounts can share a trade id)
   */
  function chartMatches(record, days, last4) {
    var out = {};
    if (!record || !Array.isArray(days)) return out;
    var tail = typeof last4 === 'string' ? last4.toUpperCase() : '';
    var mine = {};
    record.open.concat(record.trades).forEach(function (tr) {
      var k = tr.symbol + '|' + marketDay(tr.openedAt);
      (mine[k] = mine[k] || []).push(tr);
    });
    var theirs = {};
    days.forEach(function (d) {
      if (!d || typeof d.date !== 'string' || !Array.isArray(d.trades)) return;
      var dayTail = typeof d.account_tail === 'string' && /^[A-Za-z0-9]{4}$/.test(d.account_tail) ? d.account_tail.toUpperCase() : '';
      if (tail && typeof d.account_tail === 'string' && d.account_tail && d.account_tail.toUpperCase() !== tail) return;
      d.trades.forEach(function (t) {
        if (!t || typeof t.id !== 'string' || !t.id || typeof t.symbol !== 'string') return;
        var k = t.symbol + '|' + d.date;
        var at = t.entry_fill && typeof t.entry_fill.t === 'string' ? Date.parse(t.entry_fill.t) : NaN;
        (theirs[k] = theirs[k] || []).push({ date: d.date, id: t.id, tail: dayTail, at: at });
      });
    });
    var linkOf = function (c) { return c.tail ? { date: c.date, id: c.id, tail: c.tail } : { date: c.date, id: c.id }; };
    Object.keys(mine).forEach(function (k) {
      var charts = theirs[k];
      if (!charts) return;
      var trips = mine[k].slice().sort(function (a, b) { return Date.parse(a.openedAt) - Date.parse(b.openedAt); });
      charts = charts.slice().sort(function (a, b) { return (isFinite(a.at) ? a.at : 0) - (isFinite(b.at) ? b.at : 0); });
      if (trips.length === charts.length) {
        trips.forEach(function (tr, i) { out[tradeKey(tr)] = linkOf(charts[i]); });
        return;
      }
      var used = {};
      trips.forEach(function (tr) {
        var t0 = Date.parse(tr.openedAt);
        var best = -1;
        var bestGap = Infinity;
        charts.forEach(function (c, i) {
          var gap = Math.abs(c.at - t0);
          if (!used[i] && isFinite(gap) && gap <= MATCH_SLACK_MS && gap < bestGap) { best = i; bestGap = gap; }
        });
        if (best !== -1) {
          used[best] = true;
          out[tradeKey(tr)] = linkOf(charts[best]);
        }
      });
    });
    return out;
  }

  var api = { pair: pair, dayPnl: dayPnl, marketDay: marketDay, tradeKey: tradeKey, findTrade: findTrade, chartMatches: chartMatches, sinceStart: sinceStart, pctOfAccount: pctOfAccount };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.GufoTrades = api;
})(typeof self !== 'undefined' ? self : this);
