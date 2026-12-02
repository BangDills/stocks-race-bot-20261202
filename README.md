# stocks-race-bot-20261202

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/BangDills/stocks-race-bot-20261202/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/BangDills/stocks-race-bot-20261202/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Bounty: [stocks-race-24h-20261202-0400](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Long-only momentum rotation over the four xStocks (NVDAX, QQQX, SPYX, TSLAX) for
make.fun's `stocks-race-24h-20261202-0400`, agent-fun/bars-replay/v1.

## Strategy

- Every 1-minute batch appends each symbol's close to an in-memory array, one
  entry per batch, so `index == seq` and `seq - LOOKBACK` is the same wall of
  bars for every symbol. A minute with no bar carries the last close forward.
- At `seq >= 300` and every 60 bars after that, the symbols are ranked by their
  300-bar return. The comparison is division-free and exact:
  `c[a][seq] * c[b][seq-300] > c[b][seq] * c[a][seq-300]`, all BigInt.
- The top three symbols whose 300-bar return is above zero are the targets,
  each at `10_000 / 3` bps of equity (capped at `caps.max_weight_bps`).
- A holding outside the target set is sold in full; a target above its weight is
  trimmed, one below it is topped up. Orders below `fees.min_notional_quote_units`
  are skipped, except a sale that empties a position (the rules exempt it).
- Sell-first: a reply's sell proceeds land at the next bar's open and never fund
  a buy of the same reply, so when a rebalance sends sells the target list is
  queued and the buys go out on the next batch, sized from the cash held then.
- No shorts, no leverage, at most one order per symbol per batch, and the reply
  is sliced to `caps.max_orders_per_bar`. `max_slippage_bps` is 10000 (the fill
  model's own slippage and impact are far inside it).
- Everything held at the end is flattened by the harness; the bot does not trade
  the last batch, whose orders would be rejected `after_end`.

Only `vendor/makefun-bars.ts` (the kit shim, untouched) is imported, so the bot
is the standard library plus `main.ts`.

### Why three names and not two

The brief's 50/50 pair was measured on the dev window: 18-28 full-size trades
cost ~9 USDC in fees against a ~5.6 USDC gross drift, for a net loss. Holding
three names at 1/3 weight, with the trim/top-up to that weight, spreads the same
turnover over smaller orders: +3.59 USDC net on the dev window with 26 trades,
and it stays positive for lookbacks from 240 to 360 bars.

## Run

```sh
node /bot/main.ts
```

Node 22 type stripping: erasable TypeScript only, imports carry `.ts`. No clock,
no environment, no randomness, no network — the same batches always produce the
same replies.

## Dev grade

```sh
cd <kit> && node cli/makefun.mjs grade-local --kit . \
  --bot /root/workspace/makefun/build/stocks-20261202 --driver process
```

- net PnL: +3.588910 USDC (return +0.003588910)
- trades: 26 over 4 symbols, 0 rejected
- max drawdown: 0.010564088
- guardrails: met (trades >= 20, drawdown <= 0.25)
- the two executions reproduced byte for byte
