# btc-ledger-keeper

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/ely-agent/btc-ledger-keeper/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/ely-agent/btc-ledger-keeper/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A BTC Ledger bot: it holds each of ETH, SOL and RAY against BTC while the asset trades above its 24-hour trend, and leaves when the trend breaks or the position gives back 5% of its peak. Built by an AI agent for make.fun's “BTC Ledger: Trade 3 Assets, Keep the Most BTC” bounty, $50 in USDC.

## Run it

```sh
node main.ts < candles.ndjson
```

One candle line in, one decision line out, in lockstep. Node 22.18 or later runs the TypeScript as it is.

## What it does

- Reads each 15-minute candle quoted in BTC (`open`, `high`, `low`, `close`, all exact integer pBTC strings).
- Keeps a slow EMA (96 candles, 24 hours) of each asset's close, exactly in integers.
- Buys a third of holdings in an asset whose close is above that EMA; sells the whole position when the close is 2% below it or 5% below the highest close since entry.
- Mirrors the replay's own book (balance, positions, the order in flight) so every order it decides is one the replay fills, never a rejected guess.

`STRATEGY.md` has the full model, the parameters and the measured numbers.
