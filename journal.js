#!/usr/bin/env node
/**
 * JOURNAL — every trade from plan to result, in one file (journal.jsonl, on this machine only, never in git).
 *
 * The order engine writes a line when an order is sent or changed. A stop-out or a target fill happens on the exchange with
 * no command run, so this tool closes the loop: it reads your HyperLiquid fills and writes one `result` line per finished
 * trade, next to the plan it came from. It runs by itself from pos.js and after fire and flat. Read-only on the exchange.
 *
 *   node journal.js                          # write any missing results, then show the last 30 days
 *   node journal.js --days 90 | --all        # further back; --all includes trades marked as tests
 *   node journal.js --coin ETH | --json
 *   node journal.js note "stop was 0.12% from entry: too tight for a 15m swing"     # the lesson, on the last closed trade
 *   node journal.js note "..." --n 2         # on an older one (n as numbered in the list); --coin ETH = the last ETH trade
 *   node journal.js thesis "fading the 1450 zone" [--n N]                            # the reason, for a trade sent without one
 *   node journal.js sync                     # only write missing results
 *
 * A result holds: entry and exit, how it ended, price P&L, fees and net, the planned stop, target and risk, how far the
 * loss went past the plan (fees, slippage past the stop), R, the best and worst point while open, the thesis and the lesson.
 */
'use strict';
const fs = require('node:fs');
const { bail, trips, readJournal, planFor, JOURNAL } = require('./lib.js');
const R = require('./review.js');
const { fmt, usd, dur, stamp } = R;

const r2 = (v) => Number(Number(v).toFixed(2));
const HOW = { stop: 'STOPPED', target: 'TARGET HIT', liquidated: 'LIQUIDATED', closed: 'CLOSED BY HAND' };
const idOf = (t) => `${t.coin}@${t.t0}`;

/** One finished trade as a journal line: what happened, next to what was planned. `j` is the journal line of the order, or null. */
function resultFor(t, j, prot, kind, m, now = Date.now()) {
  const dir = t.side === 'long' ? 1 : -1; const plan = j ? j.plan : null;
  const closes = t.evs.filter((f) => !f.opens); const closedSz = closes.reduce((a, f) => a + f.sz, 0);
  const exit = closedSz ? closes.reduce((a, f) => a + f.px * f.sz, 0) / closedSz : t.entry;
  const lev = plan ? plan.lev : null; const margin = lev ? t.notional / lev : null;
  const equity = j && Number(j.equity) > 0 ? Number(j.equity) : plan && plan.brake && plan.brake.equity > 0 ? plan.brake.equity : null;
  const last = (list) => (list.length ? list[list.length - 1].px : null); const moves = (list) => list.filter((s, k) => k && s.px !== list[k - 1].px).length;
  const finalStop = last(prot.stop); const risk = plan && plan.risk > 0 ? plan.risk : null;
  return {
    t: new Date(now).toISOString(), ok: true, action: 'result', id: idOf(t), coin: t.coin, side: t.side,
    opened: new Date(t.t0).toISOString(), closed: new Date(t.t1).toISOString(), heldMs: t.t1 - t.t0,
    entry: t.entry, exit, size: t.entrySz, notional: r2(t.notional), lev, margin: margin ? r2(margin) : null, how: kind,
    gross: r2(t.pnl), fees: r2(t.fees), net: r2(t.net), pctMargin: margin ? r2(t.net / margin * 100) : null, pctAccount: equity ? r2(t.net / equity * 100) : null, equityBefore: equity,
    planned: plan ? { at: j.t, orderType: plan.orderType, entry: plan.entry, stop: plan.stop, tp: plan.tp, risk: plan.risk, reward: plan.reward, rr: plan.rr } : null,
    finalStop, finalTp: last(prot.target), stopMoves: moves(prot.stop), targetMoves: moves(prot.target),
    R: risk ? r2(t.net / risk) : null,
    overPlan: risk && t.net < 0 ? r2(-t.net - risk) : null,                                              // dollars lost beyond the planned loss
    stopSlip: kind === 'stop' && finalStop != null ? r2(Math.max(0, -dir * (exit - finalStop) * closedSz)) : null, // of that, the fill past the stop price
    entrySlip: plan && plan.entry > 0 ? r2(dir * (t.entry - plan.entry) * t.entrySz) : null,                  // worse (+) or better (-) entry than planned
    best: m && m.best ? { px: m.best.px, usd: m.best.pnl } : null, worst: m && m.worst ? { px: m.worst.px, usd: m.worst.pnl } : null,
    thesis: (j && j.thesis) || '', test: /live test/i.test((j && j.thesis) || ''),
  };
}

/** Results newest first, one per trade, each with its lessons and (when added later) its thesis. */
function view(J) {
  const seen = new Set(); const out = [];
  for (const x of J) { if (x.action !== 'result' || seen.has(x.id)) continue; seen.add(x.id); out.push({ ...x, lessons: [] }); }
  const by = new Map(out.map((x) => [x.id, x]));
  for (const x of J) { const r = by.get(x.id); if (!r) continue; if (x.action === 'lesson') r.lessons.push(x.text); if (x.action === 'thesis') { r.thesis = x.text; r.test = /live test/i.test(x.text); } }
  return out.sort((a, b) => new Date(b.closed) - new Date(a.closed));
}

/** One line for another tool to print when a trade has just been written down. */
function line(r) {
  const parts = [`${r.coin} ${r.side} ${HOW[r.how]} ${usd(r.net)} after fees`];
  if (r.planned && r.planned.risk) parts.push(r.net < 0 ? `planned loss $${r.planned.risk.toFixed(2)}` + (r.overPlan > 0.005 ? `, $${r.overPlan.toFixed(2)} more than planned ($${r.fees.toFixed(2)} fees${r.stopSlip ? `, $${r.stopSlip.toFixed(2)} past the stop` : ''})` : '') : `${r.R >= 0 ? '+' : ''}${r.R}R on $${r.planned.risk.toFixed(2)} risked`);
  else parts.push('no plan in the journal');
  return parts.join(' · ');
}

/**
 * Write a result line for every finished trade that does not have one yet. Trades count from the first order in the journal
 * onward, including ones placed on gdex.pro (those have no plan). Returns the new lines. Never throws: on any failure it
 * writes nothing and the next run tries again.
 */
async function sync(opts = {}) {
  try {
    // pos.js passes its own address and fetch, so a look at positions never loads the order engine
    const D = opts.user && opts.hl ? null : require('./degen.js'); const hl = opts.hl || D.hl; const user = opts.user || D.readAddress(); if (!user) return [];
    const J = readJournal(opts.file); const first = J.find((x) => x.plan); if (!first) return [];
    const from = new Date(first.t).getTime() - 60e3; const done = new Set(J.filter((x) => x.action === 'result').map((x) => x.id));
    const fills = await hl({ type: 'userFillsByTime', user, startTime: Math.max(from, Date.now() - 90 * 86400e3) }); if (!Array.isArray(fills)) return [];
    const fresh = trips(fills, true).closed.filter((t) => t.whole && t.t0 >= from && !done.has(idOf(t))); if (!fresh.length) return [];
    const orders = await hl({ type: 'historicalOrders', user }); if (!Array.isArray(orders)) return []; // without them the stop and the way it ended are unknown: wait
    const out = [];
    for (const t of fresh) {
      const prot = R.protection(orders, t); const kind = R.exitKind(t, orders, prot); let m = null;
      const closes = t.evs.filter((f) => !f.opens); const sz = closes.reduce((a, f) => a + f.sz, 0); const exit = sz ? closes.reduce((a, f) => a + f.px * f.sz, 0) / sz : t.entry;
      try { const cf = await R.candlesFor(hl, t); if (cf) m = R.measure(t, cf.candles, cf.tfMs, null, null, exit); } catch { /* best and worst are left out */ }
      const rec = resultFor(t, planFor(t, J), prot, kind, m); fs.appendFileSync(opts.file || JOURNAL, JSON.stringify(rec) + '\n'); out.push(rec);
    }
    return out;
  } catch { return []; }
}

function parse(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i += 1) { if (!argv[i].startsWith('--')) { a._.push(argv[i]); continue; } const k = argv[i].slice(2); const v = argv[i + 1]; if (v == null || v.startsWith('--')) a[k] = true; else { a[k] = v; i += 1; } }
  return a;
}

async function main() {
  const args = parse(process.argv.slice(2)); const cmd = ['note', 'thesis', 'sync'].includes(args._[0]) ? args._.shift() : 'show';
  const COLOR = !args['no-color'] && !args.json && !process.env.NO_COLOR;
  const paint = (c) => (s) => (COLOR ? `\x1b[${c}m${s}\x1b[0m` : String(s));
  const C = { red: paint('1;31'), green: paint('1;32'), yellow: paint('1;33'), cyan: paint('1;36'), dim: paint('2'), bold: paint('1') };
  const fresh = await sync();
  if (cmd === 'sync') { console.log(args.json ? JSON.stringify(fresh, null, 1) : fresh.length ? fresh.map((r) => 'written: ' + line(r)).join('\n') : 'journal is up to date'); return; }
  const want = typeof args.coin === 'string' ? args.coin.toLowerCase() : null;
  let all = view(readJournal()).filter((r) => !want || r.coin.toLowerCase() === want || r.coin.toLowerCase().endsWith(':' + want));

  if (cmd === 'note' || cmd === 'thesis') {
    const text = args._.join(' ').trim(); if (!text) { console.log(`usage: journal.js ${cmd} "text" [--n N] [--coin X]`); process.exit(1); }
    const r = all[Math.max(1, Number(args.n) || 1) - 1]; if (!r) { console.log('No such closed trade in the journal. Run journal.js --all --days 90 to see the numbers.'); process.exit(1); }
    fs.appendFileSync(JOURNAL, JSON.stringify({ t: new Date().toISOString(), ok: true, action: cmd === 'note' ? 'lesson' : 'thesis', id: r.id, coin: r.coin, text }) + '\n');
    console.log(`${cmd === 'note' ? 'lesson' : 'thesis'} saved on ${r.coin} ${r.side}, closed ${stamp(new Date(r.closed).getTime(), true)} UTC (${usd(r.net)}): ${text}`); return;
  }

  // the numbers follow the unfiltered list, so `note --n N` always means the same trade
  all.forEach((r, k) => { r.n = k + 1; });
  const days = Number(args.days) > 0 ? Number(args.days) : 30; const since = Date.now() - days * 86400e3;
  const shown = all.filter((r) => new Date(r.closed).getTime() >= since && (args.all || !r.test)); const tests = all.filter((r) => new Date(r.closed).getTime() >= since && r.test).length;
  if (args.json) { console.log(JSON.stringify(shown, null, 1)); return; }
  const say = console.log; const col = (v) => (v >= 0 ? C.green : C.red);
  say(`\n${C.cyan('JOURNAL')}  ${C.dim(`last ${days} days${want ? ', ' + args.coin : ''}   ${JOURNAL}`)}`);
  if (fresh.length) for (const r of fresh) say(`  ${C.yellow('new:')} ${line(r)}`);
  if (!shown.length) { say(`\n  No finished trades written down yet${!args.all && tests ? ` (${tests} test trade(s) left out; --all to include)` : ''}. A trade is written when it closes.\n`); return; }
  const lost = shown.filter((r) => r.net < 0 && r.planned && r.planned.risk); const sum = (list, f) => list.reduce((a, r) => a + (f(r) || 0), 0);
  say(`\n  ${shown.length} trade${shown.length === 1 ? '' : 's'}   net ${col(sum(shown, (r) => r.net))(usd(sum(shown, (r) => r.net)))}   fees $${sum(shown, (r) => r.fees).toFixed(2)}   ${shown.filter((r) => r.net > 0).length} won, ${shown.filter((r) => r.net <= 0).length} lost`);
  if (lost.length) say(`  losing trades: planned to lose $${sum(lost, (r) => r.planned.risk).toFixed(2)}, lost $${(-sum(lost, (r) => r.net)).toFixed(2)}  ${C.dim(`(fees $${sum(lost, (r) => r.fees).toFixed(2)}, past the stop $${sum(lost, (r) => r.stopSlip).toFixed(2)})`)}`);
  for (const r of shown) {
    const p = r.planned; const dir = r.side === 'long' ? 1 : -1; const at = (px) => usd(dir * (px - r.entry) * r.size);
    say(`\n ${String(r.n).padStart(2)}  ${stamp(new Date(r.closed).getTime(), true)}  ${C.yellow(r.coin)}  ${(dir > 0 ? C.green : C.red)(r.side.toUpperCase())}${r.lev ? ' ' + r.lev + 'x' : ''}  ${col(r.net)(HOW[r.how] + ' ' + usd(r.net))}${r.R != null ? `  ${col(r.R)((r.R >= 0 ? '+' : '') + r.R + 'R')}` : ''}  ${C.dim('held ' + dur(r.heldMs) + (r.test ? '   test' : ''))}`);
    say(`      planned  ${p ? `in ${fmt(p.entry)}, stop ${fmt(p.stop)} (-$${Number(p.risk).toFixed(2)}), target ${fmt(p.tp)} (+$${Number(p.reward).toFixed(2)})` + (r.margin ? `, margin $${r.margin.toFixed(2)}` : '') : C.dim('no plan in the journal (placed somewhere else)')}`);
    say(`      actual   in ${fmt(r.entry)}, out ${fmt(r.exit)}: ${usd(r.gross)} on price, $${r.fees.toFixed(2)} fees${r.pctAccount != null ? `, ${r.pctAccount}% of the account` : ''}`
      + (r.stopMoves || r.targetMoves ? `; ${[r.stopMoves ? `stop moved ${r.stopMoves}x, last ${fmt(r.finalStop)}` : null, r.targetMoves ? `target moved ${r.targetMoves}x, last ${fmt(r.finalTp)}` : null].filter(Boolean).join(', ')}` : ''));
    if (r.overPlan > 0.005) say(`      ${C.red(`$${r.overPlan.toFixed(2)} more than the planned loss`)}: $${r.fees.toFixed(2)} fees${r.stopSlip ? `, $${r.stopSlip.toFixed(2)} filled past the stop` : ''}${r.finalStop != null && p && r.finalStop !== p.stop ? `, stop was moved to ${fmt(r.finalStop)} (${at(r.finalStop)} there)` : ''}`);
    if (r.best && r.worst) say(`      open     best about ${usd(r.best.usd)} at ${fmt(r.best.px)}, worst ${usd(r.worst.usd)} at ${fmt(r.worst.px)}`);
    say(`      why      ${r.thesis ? r.thesis : C.dim('not recorded   (journal.js thesis "..." --n ' + r.n + ')')}`);
    say(`      lesson   ${r.lessons.length ? r.lessons.join('  |  ') : C.dim('none yet       (journal.js note "..." --n ' + r.n + ')')}`);
  }
  if (!args.all && tests) say(C.dim(`\n  ${tests} test trade(s) left out (--all to include)`));
  say(C.dim('\n  The picture of any of these: review.js --coin X --png. The file stays on this machine; copy it somewhere safe to keep it.\n'));
}
if (require.main === module) main().catch(bail); else module.exports = { resultFor, view, line, sync, parse };
