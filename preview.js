#!/usr/bin/env node
/**
 * PREVIEW — see a trade before it is sent. Read-only: nothing is ever placed from here.
 *
 *   node preview.js --coin HYPE --side short --stop 63.08 --tp-px 61.40 --lev 10 --png
 *   node preview.js --coin HYPE --side short --entry 62.70 --stop 63.08 --tp-px 61.40 --path 62.9,62.2,62.6,61.4 --png
 *   node preview.js --coin BTC --side long --sl 20 --tp 60 --margin 40 --no-png
 *
 * Takes the same trade flags as `degen.js plan` (so the numbers are the ones `fire` would use), plus:
 *   --entry PX      a "what if I get in at PX" price. Without it the entry is the market price now. (--limit PX means the same.)
 *   --path a,b,c    prices you think it swings through after entry, in order. The preview walks them and stops where the
 *                   stop or the target is touched first. Without --path it draws two example swings: one to the target, one to the stop.
 *   --tf 15m        candle size for the chart (5m, 15m, 1h, 4h)
 *   --png           also write out/<coin>-preview.png (needs Playwright);  the HTML is always written
 *
 * The picture shows what the trade pays at each price. It does not say which way price will go.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { bail } = require('./lib.js');
const D = require('./degen.js');

const argv = process.argv.slice(2);
const args = {}; for (let i = 0; i < argv.length; i += 1) { if (!argv[i].startsWith('--')) continue; const k = argv[i].slice(2); const v = argv[i + 1]; if (v == null || v.startsWith('--')) args[k] = true; else { args[k] = v; i += 1; } }
const COLOR = !args['no-color'] && !process.env.NO_COLOR;
const paint = (c) => (t) => (COLOR ? `\x1b[${c}m${t}\x1b[0m` : String(t));
const C = { red: paint('1;31'), green: paint('1;32'), yellow: paint('1;33'), cyan: paint('1;36'), dim: paint('2'), bold: paint('1') };
const fmt = (v) => (v >= 1000 ? v.toFixed(0) : v >= 10 ? v.toFixed(2) : v >= 0.1 ? v.toFixed(4) : v.toPrecision(4));
const usd = (v) => (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(2);
const pct = (v) => (v >= 0 ? '+' : '') + v.toFixed(0) + '%';
const TF = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 };

// Walk a list of prices from the entry. The trade ends at the first touch of the stop or the target; a leg can only reach one of them.
function walk(p, prices, equity) {
  const dir = p.isLong ? 1 : -1; const at = (px) => { const pnl = dir * (px - p.entry) * p.size; return { px, pnl: Number(pnl.toFixed(2)), pctMargin: Number((pnl / p.margin * 100).toFixed(1)), pctAccount: equity ? Number((pnl / equity * 100).toFixed(1)) : null }; };
  const pts = []; let prev = p.entry; let outcome = { type: 'open' }; let worst = 0;
  for (const raw of prices) {
    let px = raw; let hit = null;
    if (dir * (px - p.stop) <= 0) { px = p.stop; hit = 'stop'; } else if (dir * (px - p.tp) >= 0) { px = p.tp; hit = 'target'; }
    const pt = at(px); pt.legPct = Number((Math.abs(px - prev) / prev * 100).toFixed(2)); pt.asked = raw; pt.hit = hit; pts.push(pt); worst = Math.min(worst, pt.pnl); prev = px;
    if (hit) { outcome = { type: hit, net: hit === 'target' ? p.netIfTarget : p.netIfStopped }; break; }
  }
  if (outcome.type === 'open' && pts.length) { const last = pts[pts.length - 1]; outcome.net = Number((last.pnl - p.feeEst).toFixed(2)); outcome.px = last.px; }
  return { pts, outcome, worst: Number(worst.toFixed(2)), worstPctMargin: Number((worst / p.margin * 100).toFixed(1)), skipped: prices.length - pts.length };
}

async function main() {
  if (!args.coin || !args.side) { console.log('usage: preview.js --coin X --side long|short --stop PX --tp-px PX [--entry PX] [--lev half|max|N] [--margin N | --margin-pct N] [--path a,b,c] [--tf 15m] [--png]\n       (stops and targets also work as percent of margin: --sl 20 --tp 60)'); process.exit(1); }
  const tf = TF[args.tf] ? args.tf : '15m';
  const planArgs = { ...args, preview: true }; for (const k of ['path', 'tf', 'png', 'no-png', 'no-color', 'entry', 'json', 'no-account']) delete planArgs[k];
  if (args.entry != null) planArgs.limit = String(args.entry);
  const p = await D.plan(planArgs);
  let equity = null; if (!args['no-account']) try { equity = (await D.account(D.readAddress())).equity; } catch { /* no account on this machine: percent of account is left out */ }
  const dir = p.isLong ? 1 : -1; const liq = p.entry * (1 - dir * p.liqPct / 100);
  const notes = [...p.warnings.filter((w) => !/^limit entry:/.test(w))];
  if (p.orderType === 'limit') {
    const beyond = p.isLong ? p.entry >= p.mark : p.entry <= p.mark;
    notes.unshift(beyond
      ? `Entry ${fmt(p.entry)} is on the far side of the price now (${fmt(p.mark)}). A ${p.side} placed today would fill at about ${fmt(p.mark)}, not ${fmt(p.entry)}: this shows the trade as if you got in once price reaches ${fmt(p.entry)}.`
      : `Entry ${fmt(p.entry)} is a resting limit ${Math.abs(p.awayPct).toFixed(2)}% from the price now (${fmt(p.mark)}). Nothing is open until price gets there.`);
  }

  const raw = await D.hl({ type: 'candleSnapshot', req: { coin: p.coin, interval: tf, startTime: Date.now() - TF[tf] * 1000 * 96, endTime: Date.now() } });
  const candles = Array.isArray(raw) ? raw.map((x) => ({ t: x.t, o: +x.o, h: +x.h, l: +x.l, c: +x.c })) : [];
  if (!candles.length) throw new TypeError('no candles');
  const avgRange = candles.reduce((a, x) => a + (x.h - x.l), 0) / candles.length;
  // how many candles a leg takes if price moved straight at the recent pace: the soonest it could happen, not a forecast
  const legCandles = (from, to) => Math.max(1, Math.round(Math.abs(to - from) / avgRange));

  let zones = [];
  try { const lv = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'levels.js'), p.coin, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); zones = [...lv.above, ...lv.inside, ...lv.below].map((z) => ({ lo: z.lo, hi: z.hi, score: z.score, bold: z.tfs.includes('4h') || z.tfs.includes('1d') })); } catch { /* the chart still works without zones */ }

  const paths = [];
  const userPath = typeof args.path === 'string' ? args.path.split(',').map(Number).filter((v) => v > 0) : [];
  if (userPath.length) paths.push({ kind: 'user', name: 'your path', ...walk(p, userPath, equity) });
  else {
    paths.push({ kind: 'win', name: 'example: dips against you, then reaches the target', ...walk(p, [p.entry + (p.stop - p.entry) * 0.5, p.tp], equity) });
    paths.push({ kind: 'loss', name: 'example: goes your way first, then reverses to the stop', ...walk(p, [p.entry + (p.tp - p.entry) * 0.4, p.stop], equity) });
  }
  for (const w of paths) { let prev = p.entry; let total = 0; for (const pt of w.pts) { pt.candles = legCandles(prev, pt.px); total += pt.candles; prev = pt.px; } w.candles = total; w.hours = Number((total * TF[tf] / 3600).toFixed(1)); }

  const lvl = (px, net) => { const g = dir * (px - p.entry) * p.size; return { px, pnl: Number(g.toFixed(2)), net, pctMargin: Number((g / p.margin * 100).toFixed(1)), pctAccount: equity ? Number((g / equity * 100).toFixed(1)) : null, movePct: Number(((px / p.entry - 1) * 100).toFixed(2)) }; };
  const data = {
    coin: p.coin, side: p.side, isLong: p.isLong, lev: p.lev, maxLev: p.maxLev, tf, tfSecs: TF[tf], price: p.mark, entry: p.entry, orderType: p.orderType,
    stop: lvl(p.stop, p.netIfStopped), tp: lvl(p.tp, p.netIfTarget), liq: { px: liq, movePct: Number((-dir * p.liqPct).toFixed(2)) },
    margin: p.margin, notional: p.notional, size: p.size, equity, marginPctOfAccount: equity ? Number((p.margin / equity * 100).toFixed(0)) : null,
    rr: p.rr, feeEst: p.feeEst, feePerSidePct: p.feePerSidePct, breakevenWinPct: p.breakevenWinPct, notes, candles, zones, paths, avgRange,
    made: new Date().toISOString().slice(0, 16) + 'Z',
  };

  if (args.json) console.log(JSON.stringify({ ...data, candles: undefined, zones: undefined }, null, 1));
  else {
    const say = console.log; const sideC = p.isLong ? C.green : C.red;
    say(`\n${C.cyan('TRADE PREVIEW')}  ${C.yellow(p.coin)}  ${sideC(p.side.toUpperCase())} ${p.lev}x   ${C.dim(data.made + '   nothing is sent from here')}`);
    say(`  margin ${C.bold('$' + p.margin.toFixed(2))}${data.marginPctOfAccount != null ? ` (${data.marginPctOfAccount}% of the $${equity.toFixed(2)} account)` : ''}   position $${p.notional.toFixed(2)}   price now ${fmt(p.mark)}`);
    say(C.dim('\n  level         price     move   gross P&L   of margin   of account   after fees'));
    const mv = (v) => ((v >= 0 ? '+' : '') + v.toFixed(2) + '%').padStart(8);
    const row = (name, l, col) => say(`  ${name.padEnd(11)} ${col(fmt(l.px).padStart(8))} ${mv(l.movePct)}   ${col(usd(l.pnl).padStart(9))}   ${pct(l.pctMargin).padStart(9)}   ${(l.pctAccount != null ? pct(l.pctAccount) : '-').padStart(10)}   ${col(usd(l.net).padStart(10))}`);
    row('target', data.tp, C.green);
    say(`  ${'entry'.padEnd(11)} ${C.yellow(fmt(p.entry).padStart(8))}  ${C.dim(p.orderType === 'limit' ? 'at your price' : 'market, now')}`);
    row('stop', data.stop, C.red);
    say(`  ${'liquidation'.padEnd(11)} ${fmt(liq).padStart(8)} ${mv(data.liq.movePct)}   ${C.dim('about; the stop is ' + (p.stopPct / p.liqPct * 100).toFixed(0) + '% of the way there')}`);
    say(`\n  reward : risk ${C.bold(p.rr.toFixed(2))}   fees $${p.feeEst.toFixed(2)} round trip   needs to win ${p.breakevenWinPct}% of the time to break even`);
    for (const w of paths) {
      say(`\n${C.cyan(w.kind === 'user' ? 'YOUR PATH' : 'EXAMPLE')}  ${C.dim(w.name)}`);
      say(C.dim('    step      price     leg    P&L there   of margin   of account'));
      w.pts.forEach((pt, k) => { const col = pt.pnl >= 0 ? C.green : C.red; say(`    ${String(k + 1).padEnd(6)} ${fmt(pt.px).padStart(8)}  ${(pt.legPct.toFixed(2) + '%').padStart(6)}   ${col(usd(pt.pnl).padStart(9))}   ${pct(pt.pctMargin).padStart(7)}   ${(pt.pctAccount != null ? pct(pt.pctAccount) : '-').padStart(9)}${pt.hit ? '   ' + (pt.hit === 'target' ? C.green('TARGET HIT') : C.red('STOPPED OUT')) + (pt.asked !== pt.px ? C.dim(`  (you gave ${fmt(pt.asked)}; the order closes it at ${fmt(pt.px)})`) : '') : ''}`); });
      const o = w.outcome; const col = o.net >= 0 ? C.green : C.red;
      say(`    ${C.bold('ends:')} ${o.type === 'target' ? 'target hit' : o.type === 'stop' ? 'stopped out' : 'still open at ' + fmt(o.px)}, ${col(usd(o.net))} after fees.   Deepest point against you: ${usd(w.worst)} (${pct(w.worstPctMargin)} of margin).`);
      say(C.dim(`    At the recent pace (${fmt(avgRange)} per ${tf} candle) this takes at least ${w.candles} candles, about ${w.hours}h. Real swings take longer.`));
      if (w.skipped) say(C.dim(`    ${w.skipped} later point(s) ignored: the trade was already closed.`));
    }
    if (notes.length) { say(''); for (const n of notes) say(`  ${C.yellow('!')} ${n}`); }
  }

  const dirOut = path.join(__dirname, 'out'); fs.mkdirSync(dirOut, { recursive: true });
  const html = path.join(dirOut, `${p.coin.replace(':', '-')}-preview.html`);
  fs.writeFileSync(html, fs.readFileSync(path.join(__dirname, 'preview.template.html'), 'utf8').replace('/*DATA*/null', JSON.stringify(data)).replace('/*LOGO*/', fs.readFileSync(path.join(__dirname, 'brand', 'gemach-lion.svg'), 'utf8')));
  if (!args.json) console.log(`\n  chart: ${html}`);
  if (args.png) {
    let res = ''; try { res = execFileSync(process.execPath, [path.join(__dirname, 'shot.js'), html], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { res = String(e.stdout || e.message); }
    if (!args.json) console.log(/"png"/.test(res) && !/"errs":\["/.test(res) ? `  image: ${html.replace(/\.html$/, '.png')}` : `  image not made: ${res.trim().slice(0, 240)}`);
  }
  if (!args.json) console.log(C.dim('\n  This shows what the trade pays at each price. It does not predict the path. To place it: degen.js fire with the same trade flags (--entry becomes --limit).\n'));
}
if (require.main === module) main().catch(bail); else module.exports = { walk };
