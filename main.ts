// BTC Ledger entry: a slow-EMA trend band with a trailing exit, one position per asset, and an exact
// mirror of the replay's own bookkeeping so every order it decides is the order the replay sees.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way, nothing else on either stream:
//   - In: one closed 15-minute candle per line, quoted in BTC:
//       {"asset":"ETH","t":<close, ms since the epoch>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit; volume is always "0".
//   - Out: exactly one decision per input line, for that line's asset, before the next line is sent:
//       {"action":"hold"}  |  {"action":"buy","pct":N}  |  {"action":"sell","pct":N}   (N a whole number 20 to 100)
//   - Read lines until end of input, then exit.
//
// Why the bot keeps a ledger of its own: a buy spends floor(E*pct/100) of the balance and fills at the NEXT
// candle's open, and a sell can be capped by the position. A bot that only remembers "I sent a buy" can be
// wrong about what it holds when the replay rejects an order (insufficient balance, zero quantity, no
// candle). This bot repeats the replay's exact arithmetic (BigInt, every division floored, the same fee
// floor) over its own book: balance, positions, latest closes and the order in flight. Its decisions then
// read the same equity the replay does, to the pBTC.
//
// One order in flight at a time: while an order decided in an earlier step still waits for its asset's
// line in this step, the bot answers hold on the step's other lines, so it never decides from a book the
// replay has already moved on from. That keeps the mirror exact without guessing a candle's open.

const STEP_MS = 15 * 60_000;
const PBTC_PER_BTC = 10n ** 12n;
const QTY_PER_UNIT = 10n ** 12n;
const START_PBTC = PBTC_PER_BTC;
const FEE_BPS = 30n;
const BPS = 10_000n;

/** The strategy's parameters (STRATEGY.md states each one and why it is there). */
const SLOW_EMA = 96; // 24 hours of 15-minute candles: one slow trend over a 3-day window, short enough to turn
const BAND_IN_NUM = 100n; // enter when the close is above the slow EMA (the trend is up)
const BAND_OUT_NUM = 98n; // leave when it closes 2% under it
const TRAIL_NUM = 95n; // or when it closes 5% under the highest close since entry
const POSITION_PCT = 33; // a third of holdings per asset: three assets at most, so the book stays diversified
const HUNDRED = 100n;

const HOLD = '{"action":"hold"}\n';

/** What an order in flight is: the asset, its side, the spend (buy) or quantity (sell), and the step it was decided on. */
interface Order {
  asset: string;
  side: 'buy' | 'sell';
  amount: bigint;
  decidedAt: number;
}

let btcBalance: bigint = START_PBTC;
const positions = new Map<string, bigint>();
const latestClose = new Map<string, bigint>();
const closes = new Map<string, bigint[]>();
const peakClose = new Map<string, bigint>();
/** The one order in flight (decided on an earlier step, not yet filled or refused). */
let inFlight: Order | null = null;

/** value(q, p) = floor(q * p / 10^12): the pBTC q units are worth at price p, as the replay computes it. */
function value(q: bigint, p: bigint): bigint {
  return (q * p) / QTY_PER_UNIT;
}

/** The 0.3% fee, floored exactly as the replay floors it. */
function afterFee(x: bigint): bigint {
  return (x * (BPS - FEE_BPS)) / BPS;
}

/** Total holdings: the balance plus every position at its latest close, no fee (the replay's equity()). */
function equity(): bigint {
  let e = btcBalance;
  for (const [asset, q] of positions) {
    if (q > 0n) {
      const c = latestClose.get(asset);
      if (c !== undefined) e += value(q, c);
    }
  }
  return e;
}

/** A fixed-point EMA over the closes so far: ema = (ema*(n-1) + 2*close)/(n+1), every division floored. */
function slowEma(asset: string): bigint | null {
  const xs = closes.get(asset);
  if (xs === undefined || xs.length === 0) return null;
  const n = BigInt(SLOW_EMA);
  let ema = xs[0]!;
  for (let i = 1; i < xs.length; i++) ema = (ema * (n - 1n) + 2n * xs[i]!) / (n + 1n);
  return ema;
}

/** Applies the order in flight at this candle's open, exactly as the replay's fill() does. */
function applyFill(open: bigint): void {
  const o = inFlight!;
  inFlight = null;
  const q = positions.get(o.asset) ?? 0n;
  if (o.side === 'buy') {
    const bought = (afterFee(o.amount) * QTY_PER_UNIT) / open;
    if (bought === 0n) return; // zero_qty: refused at the fill, takes no BTC
    btcBalance -= o.amount;
    positions.set(o.asset, q + bought);
  } else {
    const proceeds = afterFee(value(o.amount, open));
    btcBalance += proceeds;
    const left = q - o.amount;
    positions.set(o.asset, left);
    if (left === 0n) peakClose.delete(o.asset);
  }
}

/** The decision for one candle line, or null when the line cannot be read (answered as a hold). */
function decide(line: string): { action: 'hold' } | { action: 'buy' | 'sell'; pct: number } | null {
  let c: unknown;
  try {
    c = JSON.parse(line);
  } catch {
    return null;
  }
  if (c === null || typeof c !== 'object') return null;
  const { asset, t, open, close } = c as Record<string, unknown>;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t) || typeof open !== 'string' || typeof close !== 'string') return null;
  if (!/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return null;
  const tMs = t as number;
  const o = BigInt(open);
  const k = BigInt(close);

  // Every line is recorded, as the replay records it before the decision: its latest close and the trend's history.
  latestClose.set(asset, k);
  let xs = closes.get(asset);
  if (xs === undefined) closes.set(asset, (xs = []));
  xs.push(k);

  // The order in flight, relative to this line: fill it, wait for its asset, or drop it if its step has passed.
  if (inFlight !== null) {
    if (tMs === inFlight.decidedAt + STEP_MS) {
      if (asset !== inFlight.asset) return { action: 'hold' }; // its line has not come yet: decide nothing from a half-moved book
      applyFill(o);
    } else if (tMs > inFlight.decidedAt + STEP_MS) {
      inFlight = null; // no_candle: the asset had no candle at the fill step
    } else {
      return { action: 'hold' }; // same step as the order: one order in flight at a time
    }
  }

  const ema = slowEma(asset)!;
  const held = (positions.get(asset) ?? 0n) > 0n;
  if (held) {
    const peak = peakClose.get(asset);
    if (peak === undefined || k > peak) peakClose.set(asset, k);
    const trailHit = peak !== undefined && k * HUNDRED < peak * TRAIL_NUM;
    const bandHit = k * HUNDRED < ema * BAND_OUT_NUM;
    if (trailHit || bandHit) {
      inFlight = { asset, side: 'sell', amount: positions.get(asset)!, decidedAt: tMs };
      return { action: 'sell', pct: 100 };
    }
    return { action: 'hold' };
  }
  if (k * HUNDRED > ema * BAND_IN_NUM) {
    const want = (equity() * BigInt(POSITION_PCT)) / HUNDRED;
    if (want > btcBalance) return { action: 'hold' }; // insufficient_btc, as the replay would refuse it
    inFlight = { asset, side: 'buy', amount: want, decidedAt: tMs };
    return { action: 'buy', pct: POSITION_PCT };
  }
  return { action: 'hold' };
}

/** Every line of stdin, split on "\n" alone and decoded as UTF-8; each answered before the next is read. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  const d = decide(line);
  const out = d === null ? HOLD : `${JSON.stringify(d)}\n`;
  if (!process.stdout.write(out)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}
