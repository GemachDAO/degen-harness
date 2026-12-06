# Degen harness

Plain Node scripts for trading HyperLiquid perps through GDEX. No build step. `skills/degen/SKILL.md` maps what the user says to
the tool to run; follow it for anything about markets, positions or orders.

- Read-only: `sectors.js scan.js mom.js levels.js vol3d.js track.js scope.js pos.js stats.js replay.js preview.js review.js journal.js shot.js`, `setup.js check`,
  `degen.js plan|status|orders|peak`.
- **Live money:** `degen.js fire|flat|cancel|entry|sl|tp|move` and `setup.js deposit|withdraw|send`. Before `fire`, run `plan` and
  state margin, leverage, dollars lost at the stop, and the fee.
- Never read, print or commit `~/.degen/wallet.json`, any wallet file, or `.session.json`.
- New user: `npm install`, `node setup.js`, then `node setup.js check`. Docs are in `docs/`.
- Charts come only from the tools (`out/*.html`, branded). Do not draw one by hand; a closed trade is `review.js`.
- `journal.jsonl` is the trade record (plan, changes, result, reason, lesson). It is per-user and never committed. `journal.js` writes results from fills; it only appends.
- Checks before a commit: `npm test`.
