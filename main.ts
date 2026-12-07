// BTC Ledger entry: a basket-dip buyer with per-asset exits, a trailing stop and a re-entry
// cooldown, plus an exact mirror of the replay's own bookkeeping so every order it decides is the
// order the replay sees.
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
const EMA_N = 96; // 24 hours of 15-minute candles: the slow trend of an asset, and of the basket
const INDEX_MAX_N = 96; // the basket's 24-hour high, for the dip depth
const DIP_NUM = 98; // buy when the basket is 2% under its 24-hour high ...
const INDEX_BAND_NUM = 100; // ... while under its own 24-hour average (a real dip, not a drift)
const EXIT_BAND_NUM = 98; // leave an asset when it closes 2% under its 24-hour average
const TRAIL_NUM = 95; // or when it closes 5% under the highest close since entry
const COOLDOWN_STEPS = 96; // after an exit, no re-entry into that asset for 24 hours: a fee-saving rule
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
const firstClose = new Map<string, bigint>();
const peakClose = new Map<string, bigint>();
const emaNow = new Map<string, number>();
const normLatest = new Map<string, number>();
const lastExitStep = new Map<string, number>();
/** The one order in flight (decided on an earlier step, not yet filled or refused). */
let inFlight: Order | null = null;
/** The index history, one value per completed step, and its 24-hour average and high. */
const indexHist: number[] = [];
let indexEma = 0;
let indexMax = 0;
let indexLast = 0;
let stepT = -1;
let stepCount = 0;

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

/** The spend of the buy still waiting to fill: BTC the replay still counts until the fill. */
function pendingSpend(): bigint {
  return inFlight !== null && inFlight.side === 'buy' ? inFlight.amount : 0n;
}

/** A new step begins: the previous step's basket index is complete, so fold it into the history. */
function startStep(): void {
  if (stepCount > 0) {
    const idx = ([...normLatest.values()].reduce((s, x) => s + x, 0) / Math.max(1, normLatest.size));
    indexHist.push(idx);
    indexEma = indexEma === 0 ? idx : indexEma + (idx - indexEma) * (2 / (EMA_N + 1));
    const window = indexHist.slice(-INDEX_MAX_N);
    indexMax = Math.max(...window);
    indexLast = idx;
  }
  stepCount++;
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

  // A new step: fold the previous step's completed basket index into the history before this
  // line's close joins it (all three assets of the previous step are in normLatest by now).
  if (tMs !== stepT) {
    stepT = tMs;
    startStep();
  }

  // Every line is recorded, as the replay records it before the decision: its latest close and the
  // asset's own 24-hour average (a floating-point signal, never the book).
  latestClose.set(asset, k);
  const n = 2 / (EMA_N + 1);
  const prev = emaNow.get(asset);
  emaNow.set(asset, prev === undefined ? Number(k) : prev + (Number(k) - prev) * n);
  if (!firstClose.has(asset)) firstClose.set(asset, k);
  normLatest.set(asset, Number(k) / Number(firstClose.get(asset)!));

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

  const held = (positions.get(asset) ?? 0n) > 0n;
  const emaA = emaNow.get(asset)!;
  if (held) {
    const peak = peakClose.get(asset);
    if (peak === undefined || k > peak) peakClose.set(asset, k);
    const pk = peakClose.get(asset)!;
    const trailHit = k * HUNDRED < pk * BigInt(TRAIL_NUM);
    const bandHit = Number(k) * 100 < emaA * EXIT_BAND_NUM;
    if (trailHit || bandHit) {
      lastExitStep.set(asset, stepCount);
      inFlight = { asset, side: 'sell', amount: positions.get(asset)!, decidedAt: tMs };
      return { action: 'sell', pct: 100 };
    }
    return { action: 'hold' };
  }
  // A dip of the basket: 2% under its 24-hour high while under its 24-hour average, after the cooldown.
  const cooled = stepCount - (lastExitStep.get(asset) ?? -1_000_000) >= COOLDOWN_STEPS;
  const dipped = indexMax > 0 && indexLast * 100 <= indexMax * DIP_NUM && indexLast * 100 < indexEma * INDEX_BAND_NUM;
  if (cooled && dipped) {
    const eq = equity();
    const pendingBuy = pendingSpend();
    const avail = btcBalance - pendingBuy;
    const wantAll = (eq * BigInt(POSITION_PCT)) / HUNDRED;
    const want = wantAll < avail ? wantAll : avail;
    if (want <= 0n) return { action: 'hold' };
    const pct = Number((want * HUNDRED) / eq);
    if (pct < 20) return { action: 'hold' }; // the replay counts a pct under 20 as no decision
    inFlight = { asset, side: 'buy', amount: (eq * BigInt(pct)) / HUNDRED, decidedAt: tMs };
    return { action: 'buy', pct };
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
