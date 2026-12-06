#!/usr/bin/env node
// Offline smoke test: nothing here touches the network, a wallet or money.   node test/smoke.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
let n = 0; const ok = (name) => { n += 1; console.log('  ok  ' + name); };

// 1. the SDK is installed and has every call the order engine and setup use
delete process.env.GDEX_SKILL_DIR;
const { loadSdk, walletPath, DEFAULT_WALLET } = require(path.join(root, 'lib.js'));
const { SDK, ethers } = loadSdk();
for (const m of ['hlCreateOrder', 'hlClosePosition', 'hlModifyOrder', 'hlAddPositionTpsl', 'hlCancelOrder', 'perpDeposit', 'perpWithdraw', 'transferToken', 'signInWithComputedData']) assert.strictEqual(typeof SDK.GdexSkill.prototype[m], 'function', 'SDK is missing ' + m);
for (const f of ['generateEvmWallet', 'generateGdexSessionKeyPair', 'generateGdexNonce', 'buildGdexSignInMessage', 'buildGdexSignInComputedData']) assert.strictEqual(typeof SDK[f], 'function', 'SDK is missing ' + f);
assert.ok(SDK.GDEX_API_KEY_PRIMARY, 'SDK has no shared API key'); assert.strictEqual(typeof ethers.Wallet, 'function');
ok('GDEX SDK has every call the harness uses');

// 2. wallet path order: DEGEN_WALLET, GCLAW_WALLET, then the default
const keep = { a: process.env.DEGEN_WALLET, b: process.env.GCLAW_WALLET };
process.env.DEGEN_WALLET = '/x/a.json'; process.env.GCLAW_WALLET = '/x/b.json'; assert.strictEqual(walletPath(), '/x/a.json');
delete process.env.DEGEN_WALLET; assert.strictEqual(walletPath(), '/x/b.json');
delete process.env.GCLAW_WALLET; assert.ok(walletPath().endsWith('wallet.json'));
if (keep.a) process.env.DEGEN_WALLET = keep.a; if (keep.b) process.env.GCLAW_WALLET = keep.b;
assert.ok(DEFAULT_WALLET.includes('.degen'));
ok('wallet path order');

// 3. a generated wallet is well formed (nothing is saved or sent)
const w = SDK.generateEvmWallet(); assert.match(w.address, /^0x[0-9a-fA-F]{40}$/); assert.match(w.privateKey, /^0x[0-9a-f]{64}$/i);
ok('wallet generation');

// 4. the skill file has the line the installer rewrites, and the installer writes a copy with this folder in it
const skill = fs.readFileSync(path.join(root, 'skills', 'degen', 'SKILL.md'), 'utf8');
assert.match(skill, /^HARNESS_DIR:/m); assert.match(skill, /^name: degen$/m);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'degen-smoke-'));
execFileSync(process.execPath, [path.join(root, 'setup.js'), 'claude'], { env: { ...process.env, CLAUDE_CONFIG_DIR: tmp }, stdio: 'pipe' });
assert.ok(fs.readFileSync(path.join(tmp, 'skills', 'degen', 'SKILL.md'), 'utf8').includes('HARNESS_DIR: ' + root));
ok('skill install');

// 5. no wallet: the order engine says how to make one instead of crashing
const env = { ...process.env, DEGEN_WALLET: path.join(tmp, 'none.json'), DEGEN_ADDRESS: '' };
let out = ''; try { out = execFileSync(process.execPath, [path.join(root, 'degen.js'), 'fire'], { env, stdio: 'pipe', encoding: 'utf8' }); } catch (e) { out = String(e.stdout || ''); }
assert.match(out, /setup\.js/); ok('missing wallet is explained');

// 6. every doc image the README and docs point at exists
for (const f of ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((x) => x.endsWith('.md')).map((x) => 'docs/' + x)]) {
  const text = fs.readFileSync(path.join(root, f), 'utf8');
  for (const m of text.matchAll(/(?:src="|\]\()((?:\.\.\/)?(?:docs\/)?(?:img\/)?[\w./-]+\.(?:png|md|js))[")#]/g)) {
    if (/^https?:/.test(m[1])) continue; const target = path.join(root, path.dirname(f), m[1]); assert.ok(fs.existsSync(target), `${f} points at a missing file: ${m[1]}`);
  }
}
ok('doc links and images exist');
// 7. trade preview: a path ends at the first touch of the stop or the target, and later points are ignored
{
  const { walk } = require(path.join(root, 'preview.js'));
  const p = { isLong: false, entry: 100, stop: 102, tp: 95, size: 10, margin: 100, feeEst: 1, netIfTarget: 49, netIfStopped: -21 };
  const a = walk(p, [101, 97, 94, 99], 500); assert.strictEqual(a.outcome.type, 'target'); assert.strictEqual(a.pts.length, 3); assert.strictEqual(a.pts[2].px, 95); assert.strictEqual(a.skipped, 1);
  assert.strictEqual(a.pts[0].pnl, -10); assert.strictEqual(a.worst, -10); assert.strictEqual(a.outcome.net, 49);
  const b = walk(p, [99, 103], 500); assert.strictEqual(b.outcome.type, 'stop'); assert.strictEqual(b.pts[1].px, 102); assert.strictEqual(b.outcome.net, -21);
  const c = walk({ ...p, isLong: true, stop: 98, tp: 105 }, [101, 99], null); assert.strictEqual(c.outcome.type, 'open'); assert.strictEqual(c.outcome.net, -11); assert.strictEqual(c.pts[0].pctAccount, null);
  ok('trade preview path maths');
}
// 8. trade review: round trips keep their fills, the stop and target steps come from the order history, and the measures are right
{
  const { trips } = require(path.join(root, 'lib.js'));
  const R = require(path.join(root, 'review.js'));
  const H = 3600e3; const t0 = Date.UTC(2026, 11, 5, 16, 12); const t1 = t0 + 70 * 60e3;
  const fills = [
    { coin: 'ETH', px: '1300', sz: '1', side: 'A', time: t0, startPosition: '0', closedPnl: '0', fee: '0.5', oid: 1 },
    { coin: 'ETH', px: '1330', sz: '1', side: 'B', time: t1, startPosition: '-1', closedPnl: '-30', fee: '0.5', oid: 3 },
    { coin: 'BTC', px: '60000', sz: '0.1', side: 'B', time: t1, startPosition: '0', closedPnl: '0', fee: '1', oid: 9 },
  ];
  const { closed, stillOpen } = trips(fills, true); assert.strictEqual(closed.length, 1); assert.strictEqual(stillOpen.length, 1);
  const t = closed[0]; assert.strictEqual(t.side, 'short'); assert.strictEqual(t.entry, 1300); assert.strictEqual(t.net, -31); assert.strictEqual(t.evs.length, 2); assert.ok(t.evs[0].opens && !t.evs[1].opens);
  assert.strictEqual(trips(fills).closed[0].evs, undefined);
  const ord = (oid, orderType, px, timestamp, status, statusTimestamp, isTrigger = true) => ({ order: { coin: 'ETH', oid, orderType, triggerPx: String(px), limitPx: String(px), timestamp, isTrigger, reduceOnly: true, tif: null }, status, statusTimestamp });
  const orders = [
    ord(2, 'Stop Market', 1340, t0, 'open', t0), ord(2, 'Stop Market', 1340, t0, 'canceled', t0 + 20 * 60e3),      // first stop, later moved
    ord(3, 'Stop Market', 1330, t0 + 20 * 60e3, 'open', t0 + 20 * 60e3), ord(3, 'Stop Market', 1330, t0 + 20 * 60e3, 'triggered', t1), ord(3, 'Stop Market', 0, t1, 'filled', t1, false),
    ord(4, 'Take Profit Market', 1210, t0, 'open', t0), ord(4, 'Take Profit Market', 1210, t0, 'siblingFilledCanceled', t1),
    ord(7, 'Stop Market', 1500, t0 - 9 * H, 'canceled', t0 - 8 * H),                                                   // an older trade's stop: ignored
    { order: { coin: 'BTC', oid: 8, orderType: 'Stop Market', triggerPx: '1', timestamp: t0, isTrigger: true, reduceOnly: true }, status: 'open', statusTimestamp: t0 },
  ];
  const p = R.protection(orders, t); assert.deepStrictEqual(p.stop.map((s) => s.px), [1340, 1330]); assert.strictEqual(p.stop[1].a, t0 + 20 * 60e3); assert.strictEqual(p.stop[1].b, t1);
  assert.deepStrictEqual(p.target.map((s) => s.px), [1210]); assert.strictEqual(R.exitKind(t, orders, p), 'stop');
  assert.strictEqual(R.exitKind({ ...t, evs: [t.evs[0], { ...t.evs[1], oid: 99 }] }, orders, p), 'closed');
  const tf = 15 * 60e3; const cs = [[-1, 1305, 1295], [0, 1302, 1290], [1, 1296, 1284], [2, 1310, 1292], [3, 1325, 1305], [4, 1328, 1318], [5, 1360, 1335], [6, 1338, 1299], [7, 1301, 1205]]
    .map(([k, h, l]) => ({ t: t0 - 12 * 60e3 + k * tf, o: l, h, l, c: h }));
  const m = R.measure(t, cs, tf, 1330, 1210, 1330);
  assert.strictEqual(m.best.px, 1284); assert.strictEqual(m.best.pnl, 16); assert.strictEqual(m.worst.px, 1330); assert.strictEqual(m.worst.pnl, -30);
  assert.strictEqual(m.after.worst.px, 1338); assert.strictEqual(m.after.backToEntryAt, cs[7].t); assert.strictEqual(m.after.targetAt, cs[8].t); assert.strictEqual(m.after.end.pnl, -1);
  assert.strictEqual(R.pickTf(4 * H).name, '5m'); assert.strictEqual(R.pickTf(30 * 86400e3).name, '1d');
  const win = [t0 - 2 * H, t1 + 2 * H];
  assert.strictEqual(R.parseNote('16:44 asked about flipping long', win, [t0, t1]).t, Date.UTC(2026, 11, 5, 16, 44));
  assert.strictEqual(R.parseNote('2026-12-05T17:05Z later', win, [t0, t1]).t, Date.UTC(2026, 11, 5, 17, 5));
  assert.ok(R.parseNote('no time here', win, [t0, t1]).error); assert.ok(R.parseNote('03:00 outside', win, [t0, t1]).error);
  assert.deepStrictEqual(R.parseArgs(['--coin', 'ETH', '--note', '16:44 a', '--png', '--note', '17:00 b']), { note: ['16:44 a', '17:00 b'], coin: 'ETH', png: true });
  for (const f of ['review.template.html', 'preview.template.html', 'mom.template.html', 'track.template.html', 'vol3d.template.html']) { const h = fs.readFileSync(path.join(root, f), 'utf8'); assert.ok(h.includes('/*LOGO*/') && h.includes('GEMACH'), f + ' has lost the Gemach header'); }
  ok('trade review maths and branded templates');
}
// 9. journal: a finished trade is written next to its plan, with the loss past the plan split into fees and slippage
{
  const { trips, planFor, readJournal } = require(path.join(root, 'lib.js'));
  const Jn = require(path.join(root, 'journal.js')); const R = require(path.join(root, 'review.js'));
  const t0 = Date.UTC(2026, 11, 6, 12, 40); const t1 = t0 + 3 * 60e3;
  const fills = [
    { coin: 'ETH', px: '1450', sz: '3', side: 'A', time: t0, startPosition: '0', closedPnl: '0', fee: '3.4', oid: 1 },
    { coin: 'ETH', px: '1452.7', sz: '3', side: 'B', time: t1, startPosition: '-3', closedPnl: '-8.1', fee: '3.4', oid: 3 },
    { coin: 'SOL', px: '60', sz: '1', side: 'A', time: t1, startPosition: '2', closedPnl: '1', fee: '0.1', oid: 5 }, { coin: 'SOL', px: '61', sz: '1', side: 'A', time: t1 + 1, startPosition: '1', closedPnl: '2', fee: '0.1', oid: 6 },
  ];
  const { closed } = trips(fills, true); const t = closed.find((x) => x.coin === 'ETH'); assert.strictEqual(t.whole, true);
  assert.strictEqual(closed.find((x) => x.coin === 'SOL').whole, false, 'a trade whose opening fill is outside the window is not whole');
  const file = path.join(tmp, 'journal.jsonl'); const plan = { coin: 'ETH', side: 'short', orderType: 'limit', entry: 1450, stop: 1451.7, tp: 1439, lev: 25, risk: 5.1, reward: 33, rr: 6.47 };
  fs.writeFileSync(file, [
    { t: new Date(t0 - 3 * 86400e3).toISOString(), ok: true, action: 'fire-limit', plan: { ...plan, side: 'long' }, thesis: 'other side' },
    { t: new Date(t0 - 2 * 86400e3).toISOString(), ok: true, action: 'fire-limit', plan, equity: 216.15, thesis: 'fading the 1450 zone' },
    { t: new Date(t0 - 9 * 86400e3).toISOString(), ok: true, action: 'fire', plan: { ...plan, stop: 1 }, thesis: 'too old' },
  ].map((x) => JSON.stringify(x)).join('\n') + '\nnot json\n');
  const J = readJournal(file); assert.strictEqual(J.length, 3); const j = planFor(t, J); assert.strictEqual(j.thesis, 'fading the 1450 zone');
  assert.strictEqual(planFor({ ...t, coin: 'BTC' }, J), null);
  const ord = (oid, orderType, px, status, ts) => ({ order: { coin: 'ETH', oid, orderType, triggerPx: String(px), limitPx: String(px), timestamp: t0 - 60e3, isTrigger: true, reduceOnly: true, tif: null }, status, statusTimestamp: ts });
  const orders = [ord(3, 'Stop Market', 1451.7, 'triggered', t1), ord(4, 'Take Profit Market', 1439, 'siblingFilledCanceled', t1)];
  const prot = R.protection(orders, t); const r = Jn.resultFor(t, j, prot, R.exitKind(t, orders, prot), { best: { px: 1442.8, pnl: 21.6 }, worst: { px: 1452.7, pnl: -8.1 } }, t1 + 1000);
  assert.strictEqual(r.action, 'result'); assert.strictEqual(r.id, 'ETH@' + t0); assert.strictEqual(r.how, 'stop'); assert.strictEqual(r.net, -14.9); assert.strictEqual(r.fees, 6.8);
  assert.strictEqual(r.planned.risk, 5.1); assert.strictEqual(r.overPlan, 9.8); assert.strictEqual(r.stopSlip, 3); assert.strictEqual(r.R, -2.92); assert.strictEqual(r.margin, 174); assert.strictEqual(r.pctAccount, -6.89);
  assert.strictEqual(r.finalStop, 1451.7); assert.strictEqual(r.stopMoves, 0); assert.strictEqual(r.entrySlip, 0); assert.strictEqual(r.thesis, 'fading the 1450 zone'); assert.strictEqual(r.plan, undefined, 'a result line must not look like an order to stats.js');
  assert.match(Jn.line(r), /STOPPED -\$14\.90 after fees · planned loss \$5\.10, \$9\.80 more than planned \(\$6\.80 fees, \$3\.00 past the stop\)/);
  const none = Jn.resultFor(t, null, { stop: [], target: [] }, 'closed', null); assert.strictEqual(none.planned, null); assert.strictEqual(none.R, null); assert.strictEqual(none.overPlan, null); assert.match(Jn.line(none), /no plan in the journal/);
  const v = Jn.view([...J, r, { ...r, t: 'dup' }, { action: 'lesson', id: r.id, text: 'stop too tight' }, { action: 'lesson', id: 'gone@1', text: 'x' }, { action: 'thesis', id: r.id, text: 'better reason' }]);
  assert.strictEqual(v.length, 1); assert.deepStrictEqual(v[0].lessons, ['stop too tight']); assert.strictEqual(v[0].thesis, 'better reason');
  assert.deepStrictEqual(Jn.parse(['note', 'too', 'tight', '--n', '2', '--all']), { _: ['note', 'too', 'tight'], n: '2', all: true });
  ok('journal: result against plan, lessons, plan matching');
}
console.log(`\n${n} checks passed`);
