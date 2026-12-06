// Shared by degen.js and setup.js: where the GDEX SDK and the wallet file are found. No secrets are read or printed here.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_WALLET = path.join(os.homedir(), '.degen', 'wallet.json');
// Order: DEGEN_WALLET, GCLAW_WALLET (gdesk's name for it), ~/.degen/wallet.json, then a legacy file next to this folder.
function walletPath() {
  if (process.env.DEGEN_WALLET) return process.env.DEGEN_WALLET;
  if (process.env.GCLAW_WALLET) return process.env.GCLAW_WALLET;
  const legacy = path.join(__dirname, '..', 'gdex-test-wallet.json');
  if (!fs.existsSync(DEFAULT_WALLET) && fs.existsSync(legacy)) return legacy;
  return DEFAULT_WALLET;
}
// Order: GDEX_SKILL_DIR (a built checkout), the npm package installed here, then a built checkout next to this folder.
function loadSdk() {
  const tried = [];
  const fromDir = (dir) => ({ SDK: require(path.join(dir, 'dist')), ethers: require(path.join(dir, 'node_modules', 'ethers')).ethers, from: dir });
  if (process.env.GDEX_SKILL_DIR) return fromDir(process.env.GDEX_SKILL_DIR);
  try { return { SDK: require('@gemachdao/gdex-skill'), ethers: require('ethers').ethers, from: 'node_modules' }; } catch (e) { tried.push(String(e.message).split('\n')[0]); }
  try { return fromDir(path.join(__dirname, '..', 'gdex-skill')); } catch (e) { tried.push(String(e.message).split('\n')[0]); }
  throw new Error('GDEX SDK not found. Run "npm install" in ' + __dirname + ' (or set GDEX_SKILL_DIR to a built checkout). ' + tried.join(' | '));
}
// One plain line instead of a stack trace. The usual cause is HyperLiquid's public API answering nothing during a burst.
function bail(e) {
  const first = String((e && e.message) || e).split('\n')[0];
  if (e instanceof TypeError || /fetch failed|rate limit|did not answer/i.test(first)) console.error('Could not finish: HyperLiquid did not answer (its public API rate-limits bursts). Wait about 10 seconds and run it again.  [' + first + ']');
  else console.error(process.env.DEGEN_DEBUG ? String((e && e.stack) || e) : 'Error: ' + first + '   (set DEGEN_DEBUG=1 for the full trace)');
  process.exit(1);
}
/** Group HyperLiquid fills into round trips per market (flat -> flat). With keep, each trip also carries its fills as `evs`. */
function trips(fills, keep = false) {
  const open = new Map(); const out = [];
  for (const f of [...fills].sort((a, b) => a.time - b.time)) {
    const sz = Number(f.sz) * (f.side === 'B' ? 1 : -1); const start = Number(f.startPosition); const end = start + sz;
    let t = open.get(f.coin);
    if (!t) { t = { coin: f.coin, t0: f.time, side: sz > 0 ? 'long' : 'short', entryNotional: 0, entrySz: 0, pnl: 0, fees: 0, fills: 0, maxSz: 0, whole: Math.abs(start) < 1e-12 }; if (keep) t.evs = []; open.set(f.coin, t); }
    const opens = Math.abs(end) > Math.abs(start);
    if (opens) { t.entryNotional += Number(f.px) * Math.abs(sz); t.entrySz += Math.abs(sz); }
    if (keep) t.evs.push({ time: f.time, px: Number(f.px), sz: Math.abs(sz), opens, oid: f.oid, pnl: Number(f.closedPnl || 0), liquidation: !!f.liquidation });
    t.pnl += Number(f.closedPnl || 0); t.fees += Number(f.fee || 0); t.fills += 1; t.maxSz = Math.max(t.maxSz, Math.abs(end), Math.abs(start)); t.t1 = f.time;
    if (Math.abs(end) < 1e-12) { t.net = t.pnl - t.fees; t.notional = t.entryNotional; t.entry = t.entrySz ? t.entryNotional / t.entrySz : 0; out.push(t); open.delete(f.coin); }
  }
  return { closed: out, stillOpen: [...open.values()] };
}
const JOURNAL = path.join(__dirname, 'journal.jsonl');
/** Every line of the journal, oldest first. A missing file is an empty journal. */
function readJournal(file = JOURNAL) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}
/**
 * The journal line of the order that opened a round trip: same market and side, placed within the week before the first fill.
 * A market order fills a few seconds before its journal line is written, so the line may be up to a minute after the fill.
 */
function planFor(t, J) {
  return J.filter((x) => x.plan && x.ok !== false && x.plan.coin === t.coin && x.plan.side === t.side && new Date(x.t).getTime() <= t.t0 + 60e3 && t.t0 - new Date(x.t).getTime() < 7 * 86400e3).pop() || null;
}
module.exports = { walletPath, loadSdk, bail, trips, readJournal, planFor, JOURNAL, DEFAULT_WALLET };
