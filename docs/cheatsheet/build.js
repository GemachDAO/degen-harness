#!/usr/bin/env node
// Build the cheat sheet PDF:  node docs/cheatsheet/build.js   ->  docs/Degen-Cheat-Sheet.pdf
// Needs Playwright (npm run charts) and a network connection for the web fonts.
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const root = path.join(__dirname, '..', '..');
const cache = path.join(root, '..', '.cache', 'ms-playwright');
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
function loadPlaywright() {
  for (const p of [process.env.DEGEN_PLAYWRIGHT, path.join(root, 'node_modules', 'playwright'), path.join(root, '..', 'gdesk', 'node_modules', 'playwright'), 'playwright'].filter(Boolean)) { try { return require(p); } catch { /* next */ } }
  console.error('Playwright not found. Run: npm run charts'); process.exit(1);
}
(async () => {
  const lion = fs.readFileSync(path.join(root, 'brand', 'gemach-lion.svg'), 'utf8').replace(/<\?xml[^>]*>\s*/, '');
  const html = fs.readFileSync(path.join(__dirname, 'cheatsheet.html'), 'utf8').split('{{LION}}').join(lion);
  const tmp = path.join(__dirname, '.build.html'); fs.writeFileSync(tmp, html);
  const out = path.join(root, 'docs', 'Degen-Cheat-Sheet.pdf');
  const { chromium } = loadPlaywright();
  const b = await chromium.launch({ args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 816, height: 1056 }, deviceScaleFactor: 2 });
  await p.goto('file://' + tmp, { waitUntil: 'networkidle' }); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(400);
  // report anything that spills out of a page, so a text edit cannot silently clip
  const spill = await p.evaluate(() => [...document.querySelectorAll('.page')].map((pg, i) => ({
    page: i + 1, overBy: pg.scrollHeight - pg.clientHeight,
    wideCode: [...pg.querySelectorAll('code, pre')].filter((e) => e.scrollWidth > e.clientWidth + 1).length,
  })));
  await p.pdf({ path: out, printBackground: true, preferCSSPageSize: true });
  if (process.argv.includes('--png')) await p.screenshot({ path: out.replace(/\.pdf$/, '.png'), fullPage: true });
  await b.close(); fs.unlinkSync(tmp);
  console.log(JSON.stringify({ ok: true, pdf: out, spill }));
})();
