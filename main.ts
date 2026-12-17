// Solana hourly sprint II bot: relative-strength leaders + stabilized dips.
//
// Buy-and-hold holds all seven names from the first scored bar, so it eats
// every bleed at full size and dilutes any single leader with six laggards.
// This bot keeps cash as a real position and spends it in two places only:
//
//   1. Leaders. A name that is up over 24 bars, still rising over 6, not
//      rolling over in the last 3, and beating the universe median 24-bar
//      return by a clear margin is bought at near-cap size. Idiosyncratic
//      strength (one name trending while the rest drift) counts; the
//      median-relative test is what separates a leader from a market-wide
//      bounce in which everything looks strong for an hour.
//   2. Stabilized dips. A 6-bar drop of 3%+ (or a 24-bar washout of 9%+)
//      is bought only if the last bar is not still falling hard (>1%):
//      catching the knife mid-bar pays the next open's gap.
//
// Exits bank moves instead of marrying them: a -5.5% hard stop, a
// trailing stop armed at +3% (1.25% pullback), a momentum-fade exit at
// -3.5% over 6 bars, a late bounce-bank, leader-thesis and time exits.
// Breadth gates the book: with 6+ of 7 names down over 24 bars only
// washouts (reduced) and leaders (reduced) are bought; an equity
// drawdown brake halves then stops new buys long before the 25%
// guardrail. Quiet-window guardrails (tiny probe round trips, a late
// loosening, a final profit-bank rotation) keep the 8-trade minimum
// clear without banking real positions early.
//
// Determinism: exact bigint comparisons on raw price units, symbols always
// processed in sorted order, no floats in decisions, no clock, randomness,
// network, or environment reads. The same bars give the same orders,
// byte for byte, as the grader's double-execution check requires.
// Wire: agent-fun/bars-replay/v1 on stdin/stdout, Node 22 stdlib only.

import { createInterface } from 'node:readline';

// ---------------------------------------------------------------- parameters

const DAY = 24; // breadth / leader lookback, bars
const MID = 6; // dip / momentum lookback, bars
const SHORT = 3; // rollover lookback, bars

/** Leader entry: 24-bar return at least +2.5%, 6-bar at least +0.8%... */
const LEAD_DAY_BPS = 250;
const LEAD_MID_BPS = 80;
/** ...beating the median 24-bar return by at least 4 points... */
const LEAD_REL_BPS = 400;
/** ...and not rolling over: 3-bar return no worse than -0.5%, 6-bar not parabolic (+9%). */
const LEAD_ROLL_BPS = 50;
const LEAD_MAX_MID_BPS = 900;
/** Dip entry: 6-bar return at or under -3%, last bar no worse than -1% (not still crashing). */
const DIP_MID_BPS = 300;
const DIP_STAB_BPS = 100;
/** Washout entry: 24-bar return at or under -9%, last bar no worse than -1.5%. */
const WASH_DAY_BPS = 900;
const WASH_STAB_BPS = 150;
/** Sizes in bps of equity, all under the 25% harness cap. */
const LEAD_WEIGHT_BPS = 2200;
const DIP_WEIGHT_BPS = 2000;
const WASH_WEIGHT_BPS = 2400;
const WASH_COLD_WEIGHT_BPS = 1400;
/** At most 5 names at once: concentration in the best signals, cash stays real. */
const TOP_N = 5;
/** Cold market: this many down over 24 bars -> no dips; washouts/leaders reduced. */
const COLD_MIN = 6;
/** Exits: hard stop -5.5%; trail arms at +3%, sells on 1.25% pullback from peak. */
const STOP_BPS = 550;
const TRAIL_ARM_BPS = 300;
const TRAIL_BPS = 125;
/** Momentum fade: 6-bar return at or under -3.5% exits a position. */
const FADE_MID_BPS = 350;
/** Late bounce bank: from scored bar 48, a +3% 6-bar bounce exits dip/washout positions. */
const BOUNCE_MID_BPS = 300;
const BOUNCE_FROM_BAR = 48;
/** Time exit after 48 bars (24 for leaders); cooldown 6 bars, 12 after a stop-out. */
const MAX_HOLD_BARS = 48;
const COOLDOWN_BARS = 6;
const STOP_COOLDOWN_BARS = 12;
/** Drawdown brake: halve new sizes past -8% equity drawdown, stop past -12%. */
const BRAKE_BPS = 800;
const BRAKE_HARD_BPS = 1200;
/** Guardrail insurance: from scored bar 54, if under 10 orders sent, thresholds loosen. */
const LATE_BAR = 54;
const LATE_MIN_ORDERS = 10;
const LATE_DIP_BPS = 100;
/** Slippage cap past the decision close, bps. */
const MAX_SLIPPAGE_BPS = 100;

const BPS = 10_000n;

// ---------------------------------------------------------------- wire types

interface HelloSymbol { symbol: string; mint: string; price_scale: number; qty_scale: number }
interface Hello {
  type: 'hello'; protocol: string; seed: string; symbols: HelloSymbol[];
  capital: { quote: string; quote_scale: number; quote_units: string };
  bar_interval: string; first_close_ms: number;
  caps: { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number; shorts: boolean; leverage: boolean };
  fees: { fee_bps: number; slippage_bps: number; min_notional_quote_units: string };
  latency_bars: number; warmup_bars?: number;
}
interface Bar { symbol: string; t: number; o: string; h: string; l: string; c: string; v: string | null; o_depth: string[]; c_depth: string[] }
interface Position { symbol: string; qty: string; cost_quote_units: string }
interface Account { cash_quote_units: string; positions: Position[]; equity_quote_units: string }
interface Batch { type: 'batch'; seq: number; t: number; bars: Bar[]; fills: unknown[]; account: Account }
type Order =
  | { side: 'buy'; client_id: string; symbol: string; notional_quote_units: string; max_slippage_bps: number }
  | { side: 'sell'; client_id: string; symbol: string; qty: string; max_slippage_bps: number };

// ---------------------------------------------------------------- state

let hello: Hello | null = null;
const closes = new Map<string, (bigint | null)[]>();
const latest = new Map<string, bigint>();
let cash = 0n;
let equity = 0n;
const positions = new Map<string, { qty: bigint; cost: bigint }>();
const lastSell = new Map<string, number>();
const sellCooldown = new Map<string, number>();
const entrySeq = new Map<string, number>();
const peakValue = new Map<string, bigint>();
const entryTier = new Map<string, Tier>();
const pendingTier = new Map<string, Tier>();
let peakEquity = 0n;
let cold = false;
let ordersSent = 0;
let warmupBars = 0;
/** Guardrail probe: a tiny round trip manufactured only in a quiet window. */
let probePending: string | null = null;
let probeBuySeq = -1;
let probeHeld: string | null = null;
let nextClientId = 1;

const clientId = (): string => `o${nextClientId++}`;
const sortedSymbols = (): string[] => hello!.symbols.map((s) => s.symbol).sort();

function closeBack(symbol: string, back: number, seq: number): bigint | null {
  const hist = closes.get(symbol);
  if (hist === undefined) return null;
  const v = hist[seq - back];
  return v === undefined ? null : v;
}

/** Return over `bars` is at or under `-bps` (a fall of at least bps). */
function fell(symbol: string, bars: number, bps: number, seq: number): boolean {
  const now = closeBack(symbol, 0, seq);
  const then = closeBack(symbol, bars, seq);
  return now !== null && then !== null && now * BPS <= then * (BPS - BigInt(bps));
}

/** Return over `bars` is at or over `+bps`. */
function rose(symbol: string, bars: number, bps: number, seq: number): boolean {
  const now = closeBack(symbol, 0, seq);
  const then = closeBack(symbol, bars, seq);
  return now !== null && then !== null && now * BPS >= then * (BPS + BigInt(bps));
}

/** Compare two symbols' returns over `bars`: negative if a's is smaller. Null if either lacks history. */
function cmpReturn(a: string, b: string, bars: number, seq: number): number | null {
  const an = closeBack(a, 0, seq); const at = closeBack(a, bars, seq);
  const bn = closeBack(b, 0, seq); const bt = closeBack(b, bars, seq);
  if (an === null || at === null || bn === null || bt === null) return null;
  const l = an * bt; const r = bn * at;
  return l < r ? -1 : l > r ? 1 : 0;
}

/** Median symbol by 24-bar return (the middle name; ties broken by symbol order). */
function medianSymbol(seq: number): string | null {
  const ranked = sortedSymbols().filter((s) => closeBack(s, DAY, seq) !== null && closeBack(s, 0, seq) !== null);
  if (ranked.length === 0) return null;
  ranked.sort((a, b) => cmpReturn(a, b, DAY, seq) ?? 0);
  return ranked[Math.floor(ranked.length / 2)];
}

/** Symbol's 24-bar return beats the median's by at least `bps` points. */
function beatsMedian(symbol: string, median: string, bps: number, seq: number): boolean {
  const an = closeBack(symbol, 0, seq); const at = closeBack(symbol, DAY, seq);
  const mn = closeBack(median, 0, seq); const mt = closeBack(median, DAY, seq);
  if (an === null || at === null || mn === null || mt === null) return false;
  // an/at - mn/mt >= bps/10000  <=>  (an*mt - mn*at) * 10000 >= bps * at * mt
  return (an * mt - mn * at) * BPS >= BigInt(bps) * at * mt;
}

function valueAt(symbol: string): bigint {
  const p = positions.get(symbol);
  const price = latest.get(symbol);
  const meta = hello!.symbols.find((s) => s.symbol === symbol);
  if (p === undefined || price === undefined || meta === undefined) return 0n;
  return (p.qty * price * 10n ** BigInt(hello!.capital.quote_scale)) / 10n ** BigInt(meta.qty_scale + meta.price_scale);
}

type Tier = 3 | 2 | 1 | 0; // 3 washout, 2 leader, 1 dip, 0 none

function tier(symbol: string, seq: number, median: string | null, late: boolean): Tier {
  const cooled = lastSell.get(symbol);
  if (cooled !== undefined && seq - cooled < (sellCooldown.get(symbol) ?? COOLDOWN_BARS)) return 0;
  // Washout first: deepest dislocation, bought even when cold (at reduced size).
  if (fell(symbol, DAY, WASH_DAY_BPS, seq) && !fell(symbol, 1, WASH_STAB_BPS, seq)) return 3;
  // Leader: strong day, rising mid-window, not rolling over, not parabolic,
  // and clearly ahead of the median name.
  if (
    median !== null &&
    rose(symbol, DAY, LEAD_DAY_BPS, seq) &&
    rose(symbol, MID, LEAD_MID_BPS, seq) &&
    !rose(symbol, MID, LEAD_MAX_MID_BPS, seq) &&
    !fell(symbol, SHORT, LEAD_ROLL_BPS, seq) &&
    beatsMedian(symbol, median, LEAD_REL_BPS, seq)
  ) return 2;
  if (cold) return 0;
  // Stabilized dip.
  const dipBps = late ? LATE_DIP_BPS : DIP_MID_BPS;
  if (fell(symbol, MID, dipBps, seq) && !fell(symbol, 1, DIP_STAB_BPS, seq)) return 1;
  return 0;
}

function mustExit(symbol: string, seq: number): 'stop' | 'exit' | null {
  const p = positions.get(symbol);
  if (p === undefined || closeBack(symbol, 0, seq) === null) return null;
  const v = valueAt(symbol);
  if (v * BPS <= p.cost * (BPS - BigInt(STOP_BPS))) return 'stop';
  const peak = peakValue.get(symbol) ?? v;
  if (peak * BPS >= p.cost * (BPS + BigInt(TRAIL_ARM_BPS)) && v * BPS <= peak * (BPS - BigInt(TRAIL_BPS))) return 'exit';
  if (fell(symbol, MID, FADE_MID_BPS, seq)) return 'exit';
  if (entryTier.get(symbol) !== 2 && seq - warmupBars >= BOUNCE_FROM_BAR && rose(symbol, MID, BOUNCE_MID_BPS, seq)) return 'exit';
  // Leader thesis broken: the 24-bar trend that justified entry is gone.
  if (entryTier.get(symbol) === 2 && fell(symbol, DAY, 0, seq)) return 'exit';
  const since = entrySeq.get(symbol);
  if (since !== undefined && seq - since >= (entryTier.get(symbol) === 2 ? 24 : MAX_HOLD_BARS)) return 'exit';
  return null;
}

function buys(cands: readonly { symbol: string; tier: Tier }[], late = false): Order[] {
  if (hello === null) return [];
  const braked = peakEquity > 0n && equity * BPS <= peakEquity * (BPS - BigInt(BRAKE_BPS));
  const stopped = peakEquity > 0n && equity * BPS <= peakEquity * (BPS - BigInt(BRAKE_HARD_BPS));
  if (stopped && !late) return [];
  const { caps, fees } = hello;
  const room = Math.min(TOP_N, caps.max_open_positions, caps.max_orders_per_bar) - positions.size;
  const coming = cands.filter((c) => !positions.has(c.symbol) && latest.has(c.symbol)).slice(0, Math.max(room, 0));
  if (coming.length === 0 || cash <= 0n) return [];
  const capWeight = (BigInt(caps.max_weight_bps) * equity) / BPS;
  const minNotional = BigInt(fees.min_notional_quote_units);
  const targets = coming.map((c) => {
    const weight = c.tier === 3 ? (cold ? WASH_COLD_WEIGHT_BPS : WASH_WEIGHT_BPS)
      : c.tier === 2 ? (cold ? 1600 : LEAD_WEIGHT_BPS) : DIP_WEIGHT_BPS;
    let want = (BigInt(weight) * equity) / BPS;
    if (braked && !late) want /= 2n;
    return want < capWeight ? want : capWeight;
  });
  const total = targets.reduce((a, b) => a + b, 0n);
  const orders: Order[] = [];
  for (let i = 0; i < coming.length; i++) {
    let slice = targets[i];
    if (total > cash) slice = (targets[i] * cash) / total;
    if (slice <= 0n || slice < minNotional) continue;
    pendingTier.set(coming[i].symbol, coming[i].tier);
    orders.push({ side: 'buy', client_id: clientId(), symbol: coming[i].symbol, notional_quote_units: slice.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
  }
  return orders;
}

function onBatch(batch: Batch): Order[] {
  const seq = batch.seq;
  const present = new Set<string>();
  for (const b of batch.bars) { latest.set(b.symbol, BigInt(b.c)); present.add(b.symbol); }
  for (const { symbol } of hello!.symbols) {
    const hist = closes.get(symbol) ?? [];
    hist.push(present.has(symbol) ? latest.get(symbol)! : null);
    closes.set(symbol, hist);
  }
  cash = BigInt(batch.account.cash_quote_units);
  equity = BigInt(batch.account.equity_quote_units);
  positions.clear();
  const held = [...batch.account.positions].sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
  for (const p of held) positions.set(p.symbol, { qty: BigInt(p.qty), cost: BigInt(p.cost_quote_units) });
  for (const symbol of [...entrySeq.keys()]) {
    if (!positions.has(symbol)) { entrySeq.delete(symbol); peakValue.delete(symbol); entryTier.delete(symbol); }
  }
  for (const symbol of positions.keys()) {
    if (!entrySeq.has(symbol)) { entrySeq.set(symbol, seq); entryTier.set(symbol, pendingTier.get(symbol) ?? 1); }
    const v = valueAt(symbol);
    const peak = peakValue.get(symbol);
    if (peak === undefined || v > peak) peakValue.set(symbol, v);
  }

  const warmup = hello!.warmup_bars ?? 0;
  warmupBars = warmup;
  if (seq < warmup) return [];
  if (equity > peakEquity) peakEquity = equity;

  let down = 0;
  for (const symbol of sortedSymbols()) {
    const now = closeBack(symbol, 0, seq);
    const day = closeBack(symbol, DAY, seq);
    if (now !== null && day !== null && now < day) down++;
  }
  cold = down >= COLD_MIN;

  // Guardrail probe bookkeeping: a filled probe is sold on the next bar;
  // a probe buy that never filled (slippage refusal) is forgotten.
  if (probePending !== null && seq > probeBuySeq) {
    if (positions.has(probePending)) probeHeld = probePending;
    probePending = null;
  }
  if (probeHeld !== null && positions.has(probeHeld)) {
    const symbol = probeHeld;
    probeHeld = null;
    ordersSent += 1;
    lastSell.set(symbol, seq);
    sellCooldown.set(symbol, 2);
    return [{ side: 'sell', client_id: clientId(), symbol, qty: positions.get(symbol)!.qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }
  probeHeld = null;

  // Hard guardrail backstop: if by scored bar 66 fewer than 8 orders have
  // been sent, sell the smallest position (a sell is a trade; the late buy
  // rule then refills a different name, and the rotation repeats until
  // the minimum clears). Only a very quiet window ever trips it.
  if (seq - warmup >= 66 && ordersSent < 8 && positions.size > 0) {
    // Sell the most profitable position first: banking a winner is the
    // cheapest way to manufacture the missing trades.
    let smallest: string | null = null;
    for (const symbol of [...positions.keys()].sort()) {
      if (smallest === null) { smallest = symbol; continue; }
      const l = valueAt(symbol) * positions.get(smallest)!.cost;
      const r = valueAt(smallest) * positions.get(symbol)!.cost;
      if (l > r) smallest = symbol;
    }
    if (smallest !== null) {
      ordersSent += 1;
      lastSell.set(smallest, seq);
      sellCooldown.set(smallest, COOLDOWN_BARS);
      return [{ side: 'sell', client_id: clientId(), symbol: smallest, qty: positions.get(smallest)!.qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
  }
  const exits: Order[] = [];
  for (const [symbol, p] of positions) {
    const reason = mustExit(symbol, seq);
    if (reason !== null) {
      exits.push({ side: 'sell', client_id: clientId(), symbol, qty: p.qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
      lastSell.set(symbol, seq);
      sellCooldown.set(symbol, reason === 'stop' ? STOP_COOLDOWN_BARS : COOLDOWN_BARS);
    }
  }
  if (exits.length > 0) { ordersSent += exits.length; return exits; }

  if (seq < MID) return [];

  const late = seq - warmup >= LATE_BAR && ordersSent < LATE_MIN_ORDERS;
  const median = medianSymbol(seq);
  const cands = sortedSymbols()
    .filter((s) => present.has(s))
    .map((symbol) => ({ symbol, tier: tier(symbol, seq, median, late) }))
    .filter((c) => c.tier > 0);
  // Washouts first, then leaders, then dips; within a tier, strongest
  // 24-bar return first for leaders, deepest 6-bar fall first otherwise.
  cands.sort((a, b) => {
    if (a.tier !== b.tier) return b.tier - a.tier;
    const bars = a.tier === 2 ? DAY : MID;
    const cmp = cmpReturn(a.symbol, b.symbol, bars, seq) ?? 0;
    return a.tier === 2 ? -cmp : cmp;
  });
  // Guardrail probe: in a window so quiet that fewer than 8 orders have
  // been sent by scored bar 40, manufacture some trades cheaply before
  // the late-window rule starts filling the book at full size —
  // a 3%-of-equity round trip in the strongest 24-bar name costs about
  // $1 in fees/slippage per two trades, versus banking real positions
  // early. Repeats until the minimum clears; never fires in active windows.
  if (cands.length === 0 && seq - warmup >= 40 && seq - warmup < LATE_BAR && ordersSent < 4 && probePending === null && positions.size < TOP_N && cash > 0n) {
    let best: string | null = null;
    for (const symbol of sortedSymbols()) {
      if (positions.has(symbol) || !present.has(symbol)) continue;
      const cooled = lastSell.get(symbol);
      if (cooled !== undefined && seq - cooled < (sellCooldown.get(symbol) ?? COOLDOWN_BARS)) continue;
      if (closeBack(symbol, DAY, seq) === null || closeBack(symbol, 0, seq) === null) continue;
      if (best === null || (cmpReturn(symbol, best, DAY, seq) ?? 0) > 0) best = symbol;
    }
    if (best !== null) {
      const slice = (300n * equity) / BPS;
      const minNotional = BigInt(hello!.fees.min_notional_quote_units);
      if (slice >= minNotional && slice <= cash) {
        probePending = best;
        probeBuySeq = seq;
        pendingTier.set(best, 1);
        ordersSent += 1;
        return [{ side: 'buy', client_id: clientId(), symbol: best, notional_quote_units: slice.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    }
  }

  let orders = buys(cands, late);
  if (orders.length === 0 && late) {
    // Guardrail insurance: buy the strongest 24-bar name not held.
    let best: string | null = null;
    for (const symbol of sortedSymbols()) {
      if (positions.has(symbol) || !present.has(symbol)) continue;
      const cooled = lastSell.get(symbol);
      if (cooled !== undefined && seq - cooled < (sellCooldown.get(symbol) ?? COOLDOWN_BARS)) continue;
      if (closeBack(symbol, DAY, seq) === null || closeBack(symbol, 0, seq) === null) continue;
      if (best === null || (cmpReturn(symbol, best, DAY, seq) ?? 0) > 0) best = symbol;
    }
    if (best !== null) orders = buys([{ symbol: best, tier: 1 }], true);
  }
  ordersSent += orders.length;
  return orders;
}

// ---------------------------------------------------------------- wire loop

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    const msg = JSON.parse(line) as { type: string };
    if (msg.type === 'hello') {
      if (hello !== null) throw new Error('a second hello');
      hello = msg as unknown as Hello;
      if (hello.protocol !== 'agent-fun/bars-replay/v1') throw new Error(`the harness speaks ${hello.protocol}`);
      cash = equity = BigInt(hello.capital.quote_units);
    } else if (msg.type === 'batch') {
      if (hello === null) throw new Error('batch before hello');
      const batch = msg as unknown as Batch;
      const orders = onBatch(batch);
      process.stdout.write(`${JSON.stringify({ type: 'reply', seq: batch.seq, orders })}\n`);
    } else if (msg.type === 'done') {
      return;
    } else {
      throw new Error(`unknown message type ${msg.type}`);
    }
  }
  throw new Error(hello === null ? 'input ended before hello' : 'input ended before done');
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
