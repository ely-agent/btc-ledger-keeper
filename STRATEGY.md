# Strategy: a slow trend band with a trailing exit

The bot trades ETH, SOL and RAY against BTC, one position per asset, and keeps the rest of the book in BTC.
Every price is an exact integer in pBTC; every decision is a pure function of the candles seen so far.

## Model

Per asset, over its BTC-quoted closes `c_1 … c_n`:

```
ema_1 = c_1
ema_n = (ema_{n-1} * (N - 1) + 2 * c_n) / (N + 1)      // N = 96, integer division floors
```

- **Enter** (`buy 33`): the close is above `ema` (the 24-hour trend is up) and the asset is not held.
  The order spends `floor(E * 33 / 100)` of holdings `E`, fills at the next candle's open.
- **Leave** (`sell 100`): the close is more than 2% below `ema`, or more than 5% below the highest close
  since entry. Selling 100% always closes the position: the replay caps the sell at what is held.
- **Hold** otherwise. At most one order is in flight at a time.

Why a slow band: at 15 minutes the assets move 0.3–0.5% against a 0.6% round-trip fee, so a fast signal
pays the fee more often than it earns. A 24-hour trend only flips on a real move, and the trailing exit
bounds what a position gives back. The score multiplies the final BTC by one minus the worst drawdown,
so an exit that cuts the drawdown is worth as much as an entry that adds BTC.

## Exact bookkeeping

A buy spends the balance at its fill, and a sell can be capped by the position, so "I sent a buy" is not
"I hold it": the replay can reject an order (insufficient balance, zero quantity, no candle). The bot
therefore repeats the replay's arithmetic over its own book: balance, position quantities, latest
closes, and the one order in flight, all in BigInt with the same floors and the same 0.3% fee floor.
While an order waits for its asset's line in the next step, the bot answers hold on the step's other
lines, so it never decides from a book the replay has already moved. Measured on the dev window and on
three gapped windows (a quarter of the candles dropped): every order it decided matched the replay's
book at that line, and its only rejected orders were the replay's own `no_candle` cases.

## Measured on the dev window (288 steps, 864 lines)

| Entry | score (pBTC rank key) | final BTC | worst drawdown | trades |
|---|---|---|---|---|
| **this bot** | **1,057,564,780,160** | 1.0841 | 2.45% | 3 |
| hold baseline (never trades, takes no prize) | 1,000,000,000,000 | 1.0000 | 0% | 0 |
| momentum baseline (house) | 620,892,344,722 | 0.7880 | 21.20% | 440 |
| equal-weight buy and hold, for context | ~1,054,400,000,000 | 1.0809 | 2.45% | 3 |

- Deterministic: two graded executions give the same `action_log_sha256`
  (`9e03f8862720a0e5310981efa15a0d5a7daff478a924a9eaaa371e01a1e7b2e6`), and the L1 regrade reproduced
  byte for byte; the process and docker drivers both score 1,057,564,780,160.
- The parameter surface is a plateau, not a peak: slow EMA 96–192, entry band 0–1%, exit band 2–3% all
  score between 1.027 and 1.058 on this window.
- Warm-state segments of 96 steps (fresh-start sub-windows cannot warm a 96-candle EMA): 0.979, 0.985,
  0.971, 1.005, 1.066. The last segment was not used for tuning.
- Negative controls, reported as they came out: on the time-reversed window (a market that falls where
  this one rose) it scores 0.937; on windows with each asset's returns shuffled it averages 1.029 (the
  shuffle keeps the window's overall drift, so that null is not centred at 1); on block-bootstrapped
  windows it averages 0.909. The trend edge is real but intermittent, and a choppy window costs a
  percent or two.

## Limits

One 3-day dev window is all the history there is; the final window is recorded after entries close and
is not visible to anyone. The bot is long-only and fully exposed once in: a sustained fall in the
assets against BTC is its bad case, and the band exit is what bounds it.
