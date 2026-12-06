# Tools

All of these are read-only and need no key. They read HyperLiquid's public market data. Markets are named like the exchange names
them: `BTC`, `ETH`, `SOL` on the main venue, and `venue:TICKER` on builder venues (`xyz:NVDA`, `xyz:SP500`, `xyz:SILVER`).
`node sectors.js` lists what exists.

Common flags: `--no-color`, and `--json` where noted.

## sectors.js: the whole board

```bash
node sectors.js                  # sector table, leaders and laggards
node sectors.js --sector semis   # every market in one sector
node sectors.js --json
```

<p align="center"><img src="img/sectors.png" alt="sectors.js" width="92%"></p>

| Column | Meaning |
|---|---|
| 24h | Volume-weighted change of the sector |
| ~2h | The same for its three biggest markets over the last two hourly candles |
| breadth | Markets up / total. Wide breadth is a theme; one name alone is a story |
| open int | Open interest in dollars |
| funding/yr | What longs pay shorts per year at the current rate (negative: shorts pay longs) |

## scan.js: what is moving hardest

```bash
node scan.js [--top 15] [--json]
```

<p align="center"><img src="img/scan.png" alt="scan.js" width="92%"></p>

`heat` = the last hour's range as a multiple of that market's normal hourly range. `in 24h range` = where price sits between the
24-hour low (0%) and high (100%).

## mom.js: momentum

```bash
node mom.js BTC                 # board for 5m / 15m / 1h / 4h and a candle chart in the terminal
node mom.js xyz:NVDA --tf 5m    # chart another timeframe (default 15m)
node mom.js BTC --png           # also write out/BTC-mom.html (shot.js makes the PNG)
node mom.js --hunt [--top 12]   # rank the most traded markets, long and short
```

<p align="center"><img src="img/hunt.png" alt="mom.js --hunt" width="92%"></p>
<p align="center"><img src="img/mom-text.png" alt="mom.js on one market, in the terminal" width="92%"></p>
<p align="center"><img src="img/chart-momentum.png" alt="mom.js chart" width="92%"></p>

The leg is the last 8 candles. For each timeframe:

| Column | Meaning |
|---|---|
| push | Net move of the leg, counted in normal-size candles. + up, - down |
| clean | Net move / total distance travelled. 100% is a straight line, 0% is chop |
| expand | Range of the last 3 candles against the 20 before the leg |
| vol | Volume of the last 3 candles against the same 20 |
| dip | The worst move against the leg while it ran: the stop you needed to stay in |
| paid | What the leg paid on margin at max leverage |

## levels.js: zones and stop cost

```bash
node levels.js BTC
node levels.js xyz:NVDA --budget 20   # budget = the most margin, in %, you accept losing at the stop
node levels.js ETH --json
```

<p align="center"><img src="img/levels.png" alt="levels.js" width="92%"></p>

Zones are clusters of candle tops and bottoms across 5m to 1d. `score` weighs the hits by timeframe (daily counts most) and by how
recent they are. For each zone: the stop just past it, how far that is in percent of price, and what it costs in percent of margin
at half and max leverage. `OVER` = more than your budget. `LIQ` = the position is liquidated before the stop triggers.

## vol3d.js: 3-D volume terrain

```bash
node vol3d.js BTC                 # last 24h from 5m candles -> out/BTC-3d.html (interactive)
node vol3d.js xyz:NVDA --hours 48
node shot.js out/BTC-3d.html      # -> out/BTC-3d.png
```

<p align="center"><img src="img/chart-terrain.png" alt="vol3d.js" width="92%"></p>

Floor = time (left to right) by price (front to back). Height = volume traded at that price in that half hour. Ridges are walls.
Valleys are air pockets. The side panel lists the walls and air pockets with their distance from price.

## track.js: chop, trend or turning

```bash
node track.js BTC                    # read-out and a cone for the next candles
node track.js BTC --tf 5m --png      # also write out/BTC-track.html
node track.js BTC --backtest         # replay its rules on history, after fees
node track.js --backtest-all
```

<p align="center"><img src="img/track-text.png" alt="track.js read-out" width="92%"></p>
<p align="center"><img src="img/chart-tracker.png" alt="track.js chart" width="92%"></p>

Three motion models run at once and the data votes: **hover** (chop), **cruise** (trend), **maneuver** (turn, breakout, news).
`lock` is how sure the filter is. `surprise` is how far the last candle landed from where it expected, in sigmas. It measures the
current motion; it does not predict the next.

## scope.js: everything on one market

```bash
node scope.js xyz:SP500        # momentum, levels and tracker read-outs, plus three PNGs and the interactive 3-D file in out/
node scope.js BTC --no-png     # text only
```

## pos.js: positions

```bash
node pos.js                 # positions, P&L, stops and targets, account
node pos.js --watch 10      # refresh every 10 seconds
node pos.js --json
```

## review.js: look back at a closed trade

![Trade review](img/review.png)

```bash
node review.js --png                      # the last closed trade
node review.js --coin ETH --n 2 --png     # the ETH trade before the last one
node review.js --list --days 60           # closed trades and their numbers
node review.js --coin ETH --note "16:44 asked about flipping long, stayed short" --png
```

Draws a finished trade from your HyperLiquid fills and past orders: where you got in, where the stop and the target sat (a step
for every time one was moved), where it closed and why (stopped, target hit, closed by hand, liquidated), and the candles after
the close. Below the chart: the result after fees, the best and worst point while it was open, and what the same position would
show where price went next. Read-only.

- `--note "HH:MM text"` marks a moment on the chart with the price and the position's profit or loss at that minute. Times are
  UTC; repeat the flag for more. Use it for what was said or decided along the way.
- Leverage, margin and account size come from the plan in `journal.jsonl`. For a trade placed somewhere else, pass `--lev N`.
- Old trades are drawn with larger candles, because HyperLiquid keeps about 5000 candles of each size.
- It reports what happened. It does not say what should have been done.

Writes `out/<coin>-review.html`, and `out/<coin>-review.png` with `--png`.

## journal.js: every trade, from plan to result

```bash
node journal.js                      # write any missing results, then show the last 30 days
node journal.js --days 90 --coin ETH
node journal.js note "stop was 0.12% from entry, too tight for a 15m swing"    # the lesson, on the last closed trade
node journal.js thesis "fading the 1450 zone" --n 2                             # the reason, on an older trade
```

`journal.jsonl` is the record of your trading. The order engine writes a line every time an order is sent or changed, with the
full plan and the reason you gave (`fire ... --thesis "why"`). A stop-out or a target fill happens on the exchange with no command
run, so `journal.js` reads your HyperLiquid fills and writes one result line per finished trade:

- how it ended (stopped, target hit, closed by hand, liquidated), entry and exit, price P&L, fees and net;
- the plan next to it: planned stop, target and dollars at risk, and the result in R;
- how far a loss went past the planned loss, split into fees and the fill past the stop price;
- whether the stop or target was moved, and the best and worst point while the trade was open;
- the reason for the trade and the lesson afterwards, in your words.

It runs by itself from `pos.js` and after `fire` and `flat`, so a trade is written down the next time you look at the account.
Trades placed on gdex.pro are recorded too, without a plan. The file only ever grows; nothing in it is rewritten.

The file is on this machine only and is never committed. Copy it somewhere safe if you want to keep it.

## stats.js: your scorecard

```bash
node stats.js               # last 30 days
node stats.js --days 7
```

A trade is one round trip in a market, flat to flat, built from your HyperLiquid fills. Result = closed P&L minus fees. It shows
your win rate next to the break-even win rate at your own average win and loss.

## replay.js: do level setups work?

```bash
node replay.js                    # a basket of markets, 15m candles
node replay.js BTC xyz:NVDA --rr 3
```

Replays two setups (fade a zone, break out of a zone) on history, with and without the tracker as a filter, after fees. Results so
far are in [`research/FINDINGS.md`](../research/FINDINGS.md): nothing statistically solid.

## shot.js: chart file to PNG

```bash
node shot.js out/BTC-3d.html out/BTC-mom.html
```

Needs `npm run charts` once.

## statusline.js

A one-line account summary for the Claude Code status line. See [CLAUDE-CODE.md](CLAUDE-CODE.md).

## Rate limits

HyperLiquid's public API answers nothing when it gets a burst of requests. The tools retry for a few seconds. If one still gives
up it says so in one line; wait about 10 seconds and run it again.

## preview.js — see the trade before you send it

![Trade preview](img/preview.png)

Draws the trade on the chart: entry, stop, target and liquidation, a green box for what it pays and a red box for what it costs,
with dollars, percent of margin and percent of account at each level. Read-only; nothing is ever placed from here.

```
node preview.js --coin HYPE --side short --stop 63.08 --tp-px 61.40 --lev 10 --png
node preview.js --coin HYPE --side short --entry 62.70 --stop 63.08 --tp-px 61.40 --path 62.9,62.2,62.6,61.2 --png
```

- It takes the same trade flags as `degen.js plan`, so the size, fees and outcomes are the ones `fire` would use.
- `--entry PX` previews a price you have not reached yet ("what if I get in at 62.70"). To place that order, use `--limit PX` with `fire`.
- `--path a,b,c` is the list of prices you think it swings through after entry. The preview walks them in order, shows the profit or
  loss at every turn, and ends where the stop or the target is touched first. Without `--path` it draws two example swings.
- The hours shown are the soonest the path could happen at the recent pace. It shows what the trade pays, not where price will go.

Writes `out/<coin>-preview.html`, and `out/<coin>-preview.png` with `--png`.
