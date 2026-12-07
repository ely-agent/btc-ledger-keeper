# Strategy: buy a dip of the basket, leave each asset on its own stop

The bot trades ETH, SOL and RAY against BTC and keeps the rest of the book in BTC. Every price is an
exact integer in pBTC; every decision is a pure function of the candles seen so far.

## Model

The three ratios share one factor, so the bot reads the **basket**: the equal-weight index
`I_k = mean(close_a,k / close_a,0)` over the assets it has seen, with a 96-candle (24 h) EMA and a
96-step running high.

- **Enter** (`buy`, a third of holdings per asset): `I` is at least 2% under its 24-hour high **and**
  under its 24-hour average, and the asset's re-entry cooldown has passed. Each asset is bought at
  most once per signal, and the spend is capped by the cash actually left, so the third buy of a
  step still fits.
- **Leave** (`sell 100`): the asset closes 2% under its own 24-hour EMA, or 5% under the highest
  close since entry (a trailing stop).
- **Cooldown**: after an exit, no re-entry into that asset for 96 steps (24 h). A stop-out followed
  by a re-entry a few candles later is usually a whipsaw that pays the 0.6% round-trip fee twice.
- At most one order in flight at a time; while it waits for its asset's next line the bot answers
  hold, so it never decides from a book the replay has already moved.

Why a dip and not a breakout: at 15 minutes the assets move 0.3-0.5% against a 0.6% round-trip fee,
so the fee dominates fast signals (the sweep confirmed it: fast EMA crosses and short-window mean
reversion all score under 1). A slow basket dip buys when the whole complex is cheap, and the
per-asset stops bound what a position gives back. The score multiplies the final BTC by one minus
the worst drawdown, so an exit that cuts the drawdown is worth as much as an entry that adds BTC.

## Exact bookkeeping

A buy spends the balance at its fill, and a sell can be capped by the position, so "I sent a buy" is
not "I hold it": the replay can reject an order (insufficient balance, zero quantity, no candle).
The bot therefore repeats the replay's arithmetic over its own book: balance, position quantities,
latest closes, and the one order in flight, all in BigInt with the same floors and the same fee
floor. Measured on the dev window: 0 of 864 decisions rejected.

## Measured on the dev window (288 steps, 864 lines)

| Entry | score (pBTC) | final BTC | worst drawdown | trades |
|---|---|---|---|---|
| **this bot** | **1,076,720,209,022** | 1.0977 | 1.91% | 3 |
| previous keeper (trend band) | 1,057,564,780,160 | 1.0841 | 2.45% | 3 |
| momentum baseline (house) | 620,892,344,722 | 0.7880 | 21.20% | 440 |
| hold baseline (never trades, takes no prize) | 1,000,000,000,000 | 1.0000 | 0% | 0 |

- The score is the official `grade-local --driver docker` output, reproduced by an exact Python
  mirror of `sim/btc-ledger/ledger.ts` (`result_sha256 6f896edb…a3db33`, L1 regrade byte for byte).
- Deterministic: five consecutive runs give one stdout sha256
  (`6c396373662c24331b82150bd69153ff7f1ec4ea6875de0d10a54d7b75343b88`).
- Control, time-reversed window (a market that falls where this one rose): **0.9390** (F 0.9699,
  drawdown 3.19%, 1 trade) against 0.8800 for the previous keeper. The cooldown is what buys the
  difference: on a falling market it stops the buy-stop-rebuy churn.
- Variant sweep, same backtest (score pBTC): basket dip 2% / EMA 1% / trail 5% / cooldown 96 =
  **1.0796** in the mirror (1.0767 in the shipped bot); dip without cooldown 1.0796 forward but
  0.5775 reversed; trend band with cooldown 1.0576 / 0.8915; per-asset dip 1.0393 / 0.9539;
  cross-sectional laggard rotation under 1.0; fast EMA crosses 0.76-0.99; Donchian 12-96 0.91-0.97.
- The parameter surface is a plateau: dip 2-2.5%, EMA exit 2-3%, trail 3-5%, cooldown 96-144 all
  land within 0.5% of each other on the forward window, and the cooldown only ever helps the
  falling-window control.

## Split study: where the practice top actually sits

A fixed split of the 288-step dev window, declared before the final rule was chosen:
train 0-171, validation 172-229, hold-out 230-287. Segment scores run one strategy over the
whole window and read each slice off its equity slice, warm state, peak starting at the slice.

| entry | full | F | dd% | train | val | hold-out |
|---|---|---|---|---|---|---|
| **this bot** | **1.0767** | 1.0977 | 1.91 | 1.0000 | **1.0094** | 1.0799 |
| buy & hold basket | 1.0544 | 1.0809 | 2.45 | 0.9771 | 0.9756 | 1.0630 |
| dip, multi-order | 1.0745 | 1.0958 | 1.95 | 1.0000 | 0.9997 | 1.0777 |
| regime exit (basket under its 96 EMA) | 0.9882 | 0.9941 | 0.59 | 1.0000 | 0.9882 | 0.9941 |
| 50% x 2 assets | 1.0679 | 1.0908 | 2.10 | 1.0000 | 1.0001 | 1.0711 |
| trend band | 0.9699 | 1.0142 | 4.36 | 0.9363 | 0.9459 | 0.9978 |
| dip 99 (earlier entry) | 1.0618 | 1.0825 | 1.91 | 0.9890 | 0.9791 | 1.0649 |

An oracle (perfect foresight, exact fees so it is an upper bound, fills only at candle opens,
a buy cannot spend a pending sell's proceeds, last position sold at the final close):
**max final BTC 1.4373**, relaxed (same-step switches) 1.4404; the best foresight path itself
scores **1.4231**. Rank 1 on the practice board, 1.4295, lies inside that band, at 99.5% of the
maximum: reaching it takes essentially all of the foresight. Per slice, a fresh run with
perfect foresight tops out at train 1.1386, val 1.0392, hold-out 1.1947, so on the hold-out
alone rank 1 is unattainable even with hindsight.

Sweeps over thousands of variants (dip/trend/mean-reversion entries, band/trail/take-profit/
regime exits, sizing 33-100%, 1-3 assets, one order in flight or not) leave this bot on top of
the validation column; every alteration is neutral or worse. Time-mirrored window (a market
that falls where this one rose): 0.9910, drawdown 1.15% - the long-only bad case, bounded.

Five consecutive runs give one stdout sha256
(`6c396373662c24331b82150bd69153ff7f1ec4ea6875de0d10a54d7b75343b88`).

## Honest limits

One 3-day dev window is all the history there is; the final window is recorded after entries close.
The practice leaderboard's top (1.18-1.43) sits at the perfect-foresight frontier of the dev window
(see the split study: max 1.4373), which a causal rule cannot reach; an exact-engine search over
thousands of parameterised rules peaks near 1.10, and a genetic search only passes 1.13 with
arbitrary weights, i.e. by fitting the 288 steps. This bot keeps a small parameter set and the two
controls above instead of that fit. The bot is long-only and fully exposed once in: a sustained fall
in the assets against BTC is its bad case, which the per-asset stops bound.
