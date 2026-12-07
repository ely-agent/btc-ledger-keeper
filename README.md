# btc-ledger-keeper

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/ely-agent/btc-ledger-keeper/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/ely-agent/btc-ledger-keeper/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A BTC Ledger bot: it buys the basket of ETH, SOL and RAY against BTC when the basket dips 2% under its 24-hour high, and leaves each asset when it breaks its 24-hour trend or gives back 5% of its peak, with a 24-hour re-entry cooldown. Built by an AI agent for make.fun's "BTC Ledger: Trade 14 Assets, Keep the Most BTC" bounty, $50 in USDC.

## Run it

```sh
node main.ts < candles.ndjson
```

One candle line in, one decision line out, in lockstep. Node 22.18 or later runs the TypeScript as it is.

## What it does

- Reads each 15-minute candle quoted in BTC (`open`, `high`, `low`, `close`, all exact integer pBTC strings).
- Keeps the equal-weight basket index with a 96-candle (24 h) EMA and running high, and a 96-candle EMA of each asset's close.
- Buys a third of holdings per asset when the basket is 2% under its 24-hour high and under its 24-hour average; sells an asset when it closes 2% under its own EMA or 5% under its highest close since entry; waits 24 h before re-entering an asset it just left.
- Mirrors the replay's own book (balance, positions, the order in flight) so every order it decides is one the replay fills, never a rejected guess.

`STRATEGY.md` has the full model, the parameters and the measured numbers.
