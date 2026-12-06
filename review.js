#!/usr/bin/env node
/**
 * REVIEW — look back at a closed trade: where you got in, where the stop and target sat, where it closed, and what price
 * did afterwards. Read-only: built from your HyperLiquid fills and past orders, nothing is ever placed from here.
 *
 *   node review.js --png                       # the last closed trade
 *   node review.js --coin ETH --png            # the last closed trade in ETH
 *   node review.js --coin ETH --n 2 --png      # the one before that
 *   node review.js --list --days 60            # closed trades to pick from (number = --n)
 *   node review.js --coin ETH --note "16:44 asked about flipping long, stayed short" --note "17:05 ..." --png
 *
 *   --note "HH:MM text"   a moment to mark on the chart (UTC; a full 2026-12-05T16:44Z also works). Repeat for more.
 *   --lev N               leverage, when the journal has no plan for the trade (percent of margin needs it)
 *   --days N              how far back to look for trades (default 30)
 *   --png                 also write out/<coin>-review.png (needs Playwright);  the HTML is always written
 *   --json | --no-color
 *
 * The picture reports what happened. It does not say what should have been done.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { bail, trips } = require('./lib.js');

const TFS = [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600], ['4h', 14400], ['1d', 86400]];
const fmt = (v) => (v >= 1000 ? v.toFixed(v >= 10000 ? 0 : 1) : v >= 10 ? v.toFixed(2) : v >= 0.1 ? v.toFixed(4) : v.toPrecision(4));
const usd = (v) => (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(2);
const pct = (v) => { const s = v.toFixed(Math.abs(v) < 0.05 ? 2 : Math.abs(v) < 10 ? 1 : 0); return (Number(s) > 0 ? '+' : '') + (Number(s) === 0 ? '0' : s) + '%'; };
const dur = (ms) => (ms < 90e3 ? Math.round(ms / 1000) + 's' : ms < 2 * 3600e3 ? Math.round(ms / 60e3) + 'm' : ms < 48 * 3600e3 ? (ms / 3600e3).toFixed(1) + 'h' : (ms / 86400e3).toFixed(1) + 'd');
const stamp = (t, withDay) => { const s = new Date(t).toISOString(); return (withDay ? s.slice(5, 10) + ' ' : '') + s.slice(11, 16); };

/** Smallest candle size that shows the whole window in at most `max` candles. */
function pickTf(spanMs, max = 130) { for (const [name, secs] of TFS) if (spanMs / (secs * 1000) <= max) return { name, secs }; return { name: '1d', secs: 86400 }; }

/**
 * Where the stop and the target sat while the trade was open, from HyperLiquid's order history. Each move of a stop or
 * target is a new order, so the result is a list of { a, b, px } steps clipped to the trade.
 */
function protection(orders, t) {
  const byOid = new Map();
  for (const h of orders || []) {
    const o = h && h.order; if (!o || o.coin !== t.coin || !o.reduceOnly) continue;
    const trig = /^(Stop|Take Profit)/.test(o.orderType); const restingTp = o.orderType === 'Limit' && (o.tif === 'Gtc' || o.tif === 'Alo');
    if (!trig && !restingTp) continue;
    let r = byOid.get(o.oid); if (!r) { r = { oid: o.oid, kind: /^Stop/.test(o.orderType) ? 'stop' : 'target', from: o.timestamp, to: null, px: null }; byOid.set(o.oid, r); }
    r.from = Math.min(r.from, o.timestamp);
    const px = trig ? Number(o.triggerPx) : Number(o.limitPx); if (px > 0 && (o.isTrigger || restingTp)) r.px = px;
    if (h.status !== 'open') r.to = Math.max(r.to || 0, h.statusTimestamp);
  }
  const out = { stop: [], target: [] };
  for (const r of byOid.values()) {
    if (r.px == null || r.from >= t.t1 || (r.to != null && r.to <= t.t0)) continue;
    out[r.kind].push({ a: Math.max(r.from, t.t0), b: Math.min(r.to == null ? t.t1 : r.to, t.t1), px: r.px, oid: r.oid });
  }
  for (const k of ['stop', 'target']) out[k].sort((x, y) => x.a - y.a || x.b - y.b);
  return out;
}

/** How the trade ended: 'stop', 'target', 'liquidated', or 'closed' (by hand, at market). */
function exitKind(t, orders, prot) {
  if (t.evs.some((f) => f.liquidation)) return 'liquidated';
  const last = [...t.evs].reverse().find((f) => !f.opens); if (!last) return 'closed';
  const recs = (orders || []).filter((h) => h.order && h.order.oid === last.oid);
  if (recs.some((h) => /^Stop/.test(h.order.orderType))) return 'stop';
  if (recs.some((h) => /^Take Profit/.test(h.order.orderType)) || prot.target.some((s) => s.oid === last.oid)) return 'target';
  return 'closed';
}

/** Best and worst point while the trade was open, and what price did after it closed. Candle highs and lows, so "about". */
function measure(t, candles, tfMs, lastStop, lastTp, exit) {
  const dir = t.side === 'long' ? 1 : -1; const pnlAt = (px) => dir * (px - t.entry) * t.entrySz;
  const fav = (c) => (dir > 0 ? c.h : c.l); const adv = (c) => (dir > 0 ? c.l : c.h);
  const pick = (list, f, better) => { let best = null; for (const c of list) { const px = f(c); if (!best || better(px, best.px)) best = { px, t: c.t }; } if (best) { best.pnl = Number(pnlAt(best.px).toFixed(2)); best.movePct = Number(((best.px / t.entry - 1) * 100).toFixed(2)); } return best; };
  const more = (a, b) => dir * (a - b) > 0; const less = (a, b) => dir * (a - b) < 0;
  // the candles that hold the entry and the exit also hold prices from before and after the trade, so they are only
  // counted when the trade is shorter than three candles
  let inside = candles.filter((c) => c.t >= t.t0 && c.t + tfMs <= t.t1);
  if (inside.length < 3) inside = candles.filter((c) => c.t + tfMs > t.t0 && c.t <= t.t1);
  const after = candles.filter((c) => c.t > t.t1);
  if (exit > 0) inside = [...inside, { t: t.t1, h: exit, l: exit }]; // the close itself counts: a stop-out is at least as bad as the stop
  const firstAfter = (test) => { const c = after.find(test); return c ? c.t : null; };
  const last = candles[candles.length - 1];
  return {
    best: pick(inside, fav, more), worst: pick(inside, adv, less),
    after: after.length ? {
      candles: after.length, best: pick(after, fav, more), worst: pick(after, adv, less),
      targetAt: lastTp != null ? firstAfter((c) => dir * (fav(c) - lastTp) >= 0) : null,
      stopAt: lastStop != null ? firstAfter((c) => dir * (adv(c) - lastStop) <= 0) : null,
      backToEntryAt: firstAfter((c) => c.l <= t.entry && c.h >= t.entry),
      end: { px: last.c, t: last.t + tfMs, pnl: Number(pnlAt(last.c).toFixed(2)) },
    } : null,
  };
}

/** "HH:MM text" or "2026-12-05T16:44Z text" -> { t, text }. A bare HH:MM is the first such minute in the trade, else in the window. */
function parseNote(s, win, trade) {
  const m = /^\s*(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d)?Z?|\d{1,2}:\d\d)\s+(.+)$/.exec(String(s)); if (!m) return { error: `note "${s}" needs a time first: "16:44 what happened" (UTC)` };
  if (m[1].length > 5) { const t = Date.parse(m[1].replace(' ', 'T').replace(/Z?$/, 'Z')); return Number.isFinite(t) ? { t, text: m[2].trim() } : { error: `note "${s}": the time could not be read` }; }
  const [hh, mm] = m[1].split(':').map(Number); const cands = [];
  for (let d = Math.floor(win[0] / 86400e3) * 86400e3; d <= win[1]; d += 86400e3) cands.push(d + hh * 3600e3 + mm * 60e3);
  const t = cands.find((x) => x >= trade[0] && x <= trade[1]) ?? cands.find((x) => x >= win[0] && x <= win[1]);
  return t == null ? { error: `note "${s}": ${m[1]} UTC is outside the chart (${new Date(win[0]).toISOString().slice(0, 16)}Z to ${new Date(win[1]).toISOString().slice(0, 16)}Z)` } : { t, text: m[2].trim() };
}

function parseArgs(argv) {
  const args = { note: [] };
  for (let i = 0; i < argv.length; i += 1) { if (!argv[i].startsWith('--')) continue; const k = argv[i].slice(2); const v = argv[i + 1]; const val = v == null || v.startsWith('--') ? true : v; if (val !== true) i += 1; if (k === 'note') { if (val !== true) args.note.push(val); } else args[k] = val; }
  return args;
}
function journalPlan(t) {
  let J = []; try { J = fs.readFileSync(path.join(__dirname, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((j) => j && j.plan && j.ok !== false); } catch { /* no journal: the trade was not placed from this machine */ }
  // a market order fills a few seconds before its journal line is written, so the line may be up to a minute after the fill
  return J.filter((x) => x.plan.coin === t.coin && x.plan.side === t.side && new Date(x.t).getTime() <= t.t0 + 60e3 && t.t0 - new Date(x.t).getTime() < 7 * 86400e3).pop() || null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2)); const D = require('./degen.js');
  const COLOR = !args['no-color'] && !args.json && !process.env.NO_COLOR;
  const paint = (c) => (s) => (COLOR ? `\x1b[${c}m${s}\x1b[0m` : String(s));
  const C = { red: paint('1;31'), green: paint('1;32'), yellow: paint('1;33'), cyan: paint('1;36'), dim: paint('2'), bold: paint('1') };
  const user = D.readAddress(); if (!user) { console.log('no address: run setup.js, or set DEGEN_ADDRESS'); process.exit(1); }
  const days = Number(args.days) > 0 ? Number(args.days) : 30;
  const fills = await D.hl({ type: 'userFillsByTime', user, startTime: Date.now() - days * 86400e3 }); if (!Array.isArray(fills)) throw new TypeError('no fills');
  const want = typeof args.coin === 'string' ? args.coin.toLowerCase() : null;
  const closed = trips(fills, true).closed.filter((t) => !want || t.coin.toLowerCase() === want || t.coin.toLowerCase().endsWith(':' + want)).reverse();
  if (!closed.length) { console.log(`No closed trade${want ? ' in ' + args.coin : ''} in the last ${days} days. Try --days 90. An open position is shown by pos.js, not here.`); process.exit(1); }
  if (args.list) {
    if (args.json) { console.log(JSON.stringify(closed.map((t, k) => ({ n: k + 1, coin: t.coin, side: t.side, opened: new Date(t.t0).toISOString(), closed: new Date(t.t1).toISOString(), entry: t.entry, net: Number(t.net.toFixed(2)) })), null, 1)); return; }
    console.log(`\n${C.cyan('CLOSED TRADES')}  ${C.dim(`last ${days} days, newest first.  review.js --n N${want ? ' --coin ' + args.coin : ''} --png`)}\n`);
    console.log(C.dim('   n  closed (UTC)   market       side      entry    held        net'));
    closed.forEach((t, k) => console.log(`  ${String(k + 1).padStart(2)}  ${stamp(t.t1, true)}    ${t.coin.padEnd(12)} ${t.side.padEnd(6)} ${fmt(t.entry).padStart(9)}  ${dur(t.t1 - t.t0).padStart(6)}  ${(t.net >= 0 ? C.green : C.red)(usd(t.net).padStart(9))}`));
    console.log(''); return;
  }
  const n = Math.max(1, Number(args.n) || 1); const t = closed[n - 1];
  if (!t) { console.log(`Only ${closed.length} closed trade(s) in the last ${days} days. Run review.js --list.`); process.exit(1); }

  const orders = (await D.hl({ type: 'historicalOrders', user })) || [];
  const prot = protection(orders, t); const kind = exitKind(t, orders, prot);
  const lastStop = prot.stop.length ? prot.stop[prot.stop.length - 1].px : null; const lastTp = prot.target.length ? prot.target[prot.target.length - 1].px : null;
  const closes = t.evs.filter((f) => !f.opens); const closedSz = closes.reduce((a, f) => a + f.sz, 0);
  const exit = closedSz ? closes.reduce((a, f) => a + f.px * f.sz, 0) / closedSz : t.entry;

  // window: the trade, with room before it and (as far as time has passed) after it
  const held = t.t1 - t.t0; const padMs = Math.max(held * 0.8, 45 * 60e3);
  // HyperLiquid keeps about 5000 candles per size, so an old trade may have no small candles left: step up until it is covered
  let tf = pickTf(held + padMs * 2); let tfMs; let winA; let winB; let candles = [];
  for (let k = TFS.findIndex((x) => x[0] === tf.name); k < TFS.length; k += 1) {
    tf = { name: TFS[k][0], secs: TFS[k][1] }; tfMs = tf.secs * 1000; const pad = Math.max(padMs, tfMs * 12);
    winA = Math.floor((t.t0 - pad) / tfMs) * tfMs; winB = Math.min(Math.ceil((t.t1 + pad) / tfMs) * tfMs, Date.now());
    const raw = await D.hl({ type: 'candleSnapshot', req: { coin: t.coin, interval: tf.name, startTime: winA, endTime: winB } }).catch(() => null); // no answer for this size: try the next
    candles = Array.isArray(raw) ? raw.map((x) => ({ t: x.t, o: +x.o, h: +x.h, l: +x.l, c: +x.c })).filter((c) => c.t >= winA && c.t < winB) : [];
    if (candles.length && candles[0].t <= t.t0) break;
    candles = [];
  }
  if (!candles.length) throw new Error(`no candles for ${t.coin} around ${new Date(t.t0).toISOString().slice(0, 16)}Z. HyperLiquid has no price history for that market and time, or it did not answer: try once more.`);
  const m = measure(t, candles, tfMs, lastStop, lastTp, exit);

  const j = journalPlan(t); const lev = Number(args.lev) > 0 ? Number(args.lev) : j ? j.plan.lev : null;
  const margin = lev ? t.notional / lev : null; const ofMargin = (v) => (margin ? Number((v / margin * 100).toFixed(2)) : null);
  let equity = j && Number(j.equity) > 0 ? Number(j.equity) : j && j.plan.brake && j.plan.brake.equity > 0 ? j.plan.brake.equity : null; // the account value the plan was sized against
  if (equity == null && !args['no-account']) {
    try { // the account value recorded closest before the entry, when there is one within 12 hours
      const pf = await D.hl({ type: 'portfolio', user }); let best = null;
      for (const [period, v] of Array.isArray(pf) ? pf : []) { if (!['day', 'week', 'month', 'allTime'].includes(period)) continue; for (const [ts, val] of v.accountValueHistory || []) if (ts <= t.t0 && t.t0 - ts < 12 * 3600e3 && (!best || ts > best[0])) best = [ts, Number(val)]; }
      if (best && best[1] > 0) equity = best[1];
    } catch { /* percent of account is left out */ }
  }
  if (args['no-account']) equity = null;
  const ofAccount = (v) => (equity ? Number((v / equity * 100).toFixed(2)) : null);
  const dir = t.side === 'long' ? 1 : -1; const multiDay = new Date(winA).getUTCDate() !== new Date(winB).getUTCDate() || winB - winA > 86400e3;
  const at = (ts) => stamp(ts, multiDay); const pnlAt = (px) => dir * (px - t.entry) * t.entrySz;
  const priceAt = (ts) => { const c = candles.find((x) => ts >= x.t && ts < x.t + tfMs) || (ts < candles[0].t ? candles[0] : candles[candles.length - 1]); return c.c; };

  // numbered marks, in time order: entry, adds, partial closes, stop and target moves, your notes, exit
  const marks = []; const firstStop = prot.stop[0]; const firstTp = prot.target[0];
  const riskAtStop = firstStop ? pnlAt(firstStop.px) : null;
  marks.push({ t: t.t0, px: t.evs[0].px, kind: 'entry', head: `${t.side.toUpperCase()} ${Number(t.entrySz.toPrecision(6))} ${t.coin} at ${fmt(t.entry)}`,
    text: [lev ? `${lev}x, margin $${margin.toFixed(2)}` : null, firstStop ? `stop ${fmt(firstStop.px)} (${usd(riskAtStop)} there)` : 'no stop on record', firstTp ? `target ${fmt(firstTp.px)} (${usd(pnlAt(firstTp.px))} there)` : null].filter(Boolean).join(' · ') });
  const seen = new Set([t.evs[0].oid]);
  for (const f of t.evs.slice(1)) { if (!f.opens || seen.has(f.oid)) continue; seen.add(f.oid); marks.push({ t: f.time, px: f.px, kind: 'move', head: `Added at ${fmt(f.px)}`, text: 'position made bigger' }); }
  const lastClose = closes[closes.length - 1];
  for (const f of closes) { if (seen.has(f.oid) || (lastClose && f.oid === lastClose.oid)) continue; seen.add(f.oid); marks.push({ t: f.time, px: f.px, kind: 'move', head: `Part closed at ${fmt(f.px)}`, text: `${usd(closes.filter((x) => x.oid === f.oid).reduce((a, x) => a + x.pnl, 0))} before fees` }); }
  for (const [k, name] of [['stop', 'Stop'], ['target', 'Target']]) prot[k].forEach((s, i) => { if (!i || s.a - t.t0 < 5000 || s.px === prot[k][i - 1].px) return; marks.push({ t: s.a, px: priceAt(s.a), kind: 'move', head: `${name} moved ${fmt(prot[k][i - 1].px)} → ${fmt(s.px)}`, text: `${usd(pnlAt(s.px))} if hit there` }); });
  for (const s of args.note) { const r = parseNote(s, [winA, winB], [t.t0, t.t1]); if (r.error) { console.log(r.error); process.exit(1); }
    const px = priceAt(r.t); const open = r.t >= t.t0 && r.t <= t.t1; marks.push({ t: r.t, px, kind: 'note', head: r.text, text: `${t.coin} ${fmt(px)}` + (open ? ` · position at ${usd(pnlAt(px))}` : r.t < t.t0 ? ' · before the entry' : ' · after the close') }); }
  const endWord = { stop: 'STOPPED', target: 'TARGET HIT', liquidated: 'LIQUIDATED', closed: 'CLOSED' }[kind];
  marks.sort((a, b) => a.t - b.t);
  marks.push({ t: t.t1, px: lastClose ? lastClose.px : exit, kind: 'exit', head: `${endWord} at ${fmt(exit)}`, text: `${usd(t.pnl)} on price, $${t.fees.toFixed(2)} fees, ${usd(t.net)} net` + (margin ? ` · ${pct(ofMargin(t.net))} of margin` : '') });
  marks.forEach((x, k) => { x.n = k + 1; x.at = at(x.t); });

  // plain sentences: what happened, nothing about what should have been done
  const said = []; const a = m.after;
  said.push(`${{ stop: 'Stopped out', target: 'Target hit', liquidated: 'Liquidated', closed: 'Closed by hand' }[kind]} at ${fmt(exit)} after ${dur(held)}: ${usd(t.net)} after fees${margin ? `, ${pct(ofMargin(t.net))} of margin` : ''}${equity ? `, ${pct(ofAccount(t.net))} of the account` : ''}.`);
  if (m.best && m.worst) said.push(`While it was open the best point was about ${fmt(m.best.px)} (${usd(m.best.pnl)}) at ${at(m.best.t)} and the worst about ${fmt(m.worst.px)} (${usd(m.worst.pnl)}) at ${at(m.worst.t)}.`);
  if (a) {
    const span = dur(a.end.t - t.t1);
    said.push(`In the ${span} after the close price ranged from ${fmt(Math.min(a.best.px, a.worst.px))} to ${fmt(Math.max(a.best.px, a.worst.px))} and was last at ${fmt(a.end.px)}; the same position would be at ${usd(a.end.pnl)} there.`);
    if (kind !== 'target' && lastTp != null) said.push(a.targetAt ? `The target at ${fmt(lastTp)} was reached at ${at(a.targetAt)}, ${dur(a.targetAt - t.t1)} after the close.` : `The target at ${fmt(lastTp)} was not reached in that time.`);
    if (kind !== 'stop' && kind !== 'liquidated' && lastStop != null) said.push(a.stopAt ? `The stop at ${fmt(lastStop)} would have been hit at ${at(a.stopAt)}, ${dur(a.stopAt - t.t1)} after the close.` : `The stop at ${fmt(lastStop)} was not reached in that time.`);
    if ((kind === 'stop' || kind === 'liquidated') && a.backToEntryAt) said.push(`Price was back at the entry (${fmt(t.entry)}) at ${at(a.backToEntryAt)}, ${dur(a.backToEntryAt - t.t1)} after the close.`);
  } else said.push('The trade has only just closed: there is nothing after it to show yet.');
  if (!j) said.push('No plan for this trade in the journal on this machine' + (lev ? '' : ', so leverage is unknown and percent of margin is left out (pass --lev N)') + '.');

  const data = {
    coin: t.coin, side: t.side, isLong: dir > 0, lev, tf: tf.name, tfMs, t0: t.t0, t1: t.t1, winA, winB, multiDay, kind, endWord, held: dur(held),
    entry: t.entry, exit, size: t.entrySz, notional: t.notional, margin, gross: t.pnl, fees: t.fees, net: t.net, pctMargin: ofMargin(t.net), pctAccount: ofAccount(t.net),
    equityBefore: equity, equityAfter: equity ? equity + t.net : null, stop: prot.stop, target: prot.target, lastStop, lastTp,
    best: m.best && { ...m.best, pctMargin: ofMargin(m.best.pnl), at: at(m.best.t) }, worst: m.worst && { ...m.worst, pctMargin: ofMargin(m.worst.pnl), at: at(m.worst.t) },
    after: a && { ...a, span: dur(a.end.t - t.t1), best: { ...a.best, at: at(a.best.t) }, worst: { ...a.worst, at: at(a.worst.t) } },
    marks, said, candles, made: new Date().toISOString().slice(0, 16) + 'Z',
  };

  if (args.json) console.log(JSON.stringify({ ...data, candles: undefined }, null, 1));
  else {
    const say = console.log; const sideC = dir > 0 ? C.green : C.red; const resC = t.net >= 0 ? C.green : C.red;
    say(`\n${C.cyan('TRADE REVIEW')}  ${C.yellow(t.coin)}  ${sideC(t.side.toUpperCase())}${lev ? ' ' + lev + 'x' : ''}   ${resC(endWord + ' ' + usd(t.net))}   ${C.dim(new Date(t.t0).toISOString().slice(0, 16) + 'Z, held ' + dur(held))}`);
    say(`  entry ${C.bold(fmt(t.entry))} -> exit ${C.bold(fmt(exit))} (${pct((exit / t.entry - 1) * 100)})   position $${t.notional.toFixed(2)}${margin ? `   margin $${margin.toFixed(2)}` : ''}${equity ? `   account $${equity.toFixed(2)} -> $${(equity + t.net).toFixed(2)}` : ''}`);
    say(C.dim('\n   #  time (UTC)    what'));
    for (const x of marks) say(`  ${String(x.n).padStart(2)}  ${x.at.padEnd(12)}  ${(x.kind === 'note' ? C.cyan : x.kind === 'exit' ? resC : x.kind === 'entry' ? C.yellow : C.bold)(x.head)}  ${C.dim(x.text)}`);
    say(''); for (const s of said) say('  ' + s);
  }

  const dirOut = path.join(__dirname, 'out'); fs.mkdirSync(dirOut, { recursive: true });
  const html = path.join(dirOut, `${t.coin.replace(':', '-')}-review.html`);
  const safe = JSON.stringify(data).replace(/</g, '\\u003c'); // notes are free text: keep them from closing the script tag
  fs.writeFileSync(html, fs.readFileSync(path.join(__dirname, 'review.template.html'), 'utf8').replace('/*DATA*/null', () => safe).replace('/*LOGO*/', () => fs.readFileSync(path.join(__dirname, 'brand', 'gemach-lion.svg'), 'utf8')));
  if (!args.json) console.log(`\n  chart: ${html}`);
  if (args.png) {
    let res = ''; try { res = execFileSync(process.execPath, [path.join(__dirname, 'shot.js'), html], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { res = String(e.stdout || e.message); }
    if (!args.json) console.log(/"png"/.test(res) && !/"errs":\["/.test(res) ? `  image: ${html.replace(/\.html$/, '.png')}` : `  image not made: ${res.trim().slice(0, 240)}`);
  }
  if (!args.json) console.log(C.dim('\n  Built from your HyperLiquid fills and past orders. Best, worst and after-the-close prices are candle highs and lows.\n'));
}
if (require.main === module) main().catch(bail); else module.exports = { pickTf, protection, exitKind, measure, parseNote, parseArgs };
