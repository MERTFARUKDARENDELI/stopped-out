import type { Candle } from "./coingecko.ts";
import type { Lot } from "./positions.ts";

/**
 * What a real sell loses to fees and price impact on top of the quoted trade price.
 * 1% is the median of 67 real sells we compared with their Solana records on 11 Dec 2026.
 */
export const HAIRCUT = 0.01;

/** A costlier sale, shown next to every total so a reader can see how much the 1% matters. */
export const COSTLIER = 0.02;

/** A stress test: our own pricing test misses real sales by more than 5% four times in ten. */
export const STRESS = 0.05;

/** What a stop would have added if its sale had cost `cost` instead of HAIRCUT. */
export function atCostlierSale(r: { deltaUsd: number; fillUsd?: number }, cost = COSTLIER): number {
  return r.deltaUsd - ((r.fillUsd ?? 0) * (cost - HAIRCUT)) / (1 - HAIRCUT);
}

/** A stop rarely fills at its own price, so we take the worst price of these seconds. */
const FILL_WINDOW = 10;
const MINUTE = 60;

/** Real trades sit next to each other. One this many times away from its neighbours is a data error. */
const SPIKE = 1.5;

/** Longest hold we read trade by trade when a pool has no candles. */
const SHORT_HOLD = 1800;

export interface Rule {
  kind: "fixed" | "trailing";
  /** Distance in percent: 20 means 20% below. */
  pct: number;
}

/** One real trade of the token. */
export interface Print {
  time: number;
  price: number;
  tx: string;
  /** Dollars this trade moved, when the API says. */
  usd?: number;
}

/** Where prices come from. All ranges are inclusive unix seconds; all lists are oldest first. */
export interface Market {
  /** `pools[i]` is where candle `i` comes from. */
  coarse(
    pools: string[],
    mint: string,
    from: number,
    to: number,
  ): Promise<{ size: number; candles: Candle[]; pools?: string[] }>;
  minutes(pool: string, mint: string, from: number, to: number): Promise<Candle[]>;
  trades(pool: string, mint: string, from: number, to: number): Promise<{ prints: Print[]; complete: boolean }>;
}

export interface Outcome {
  result: "saved" | "too_early" | "untouched" | "unknown";
  /** Dollars the stop would have added (or cost, if negative). */
  deltaUsd: number;
  /** Dollars the stop's sale brings in, for the tokens still left at that moment. */
  fillUsd?: number;
  /** The price of that sale for one token, before our 1%. */
  fillPrice?: number;
  /** Dollars the wallet had already got from selling some of the tokens before the stop. */
  soldBeforeUsd?: number;
  triggeredAt?: number;
  fillTx?: string;
  /** Dollars traded in the seconds the stop sells into. A sale bigger than this would likely have got less. */
  windowUsd?: number;
  /** Why the answer is "unknown". */
  why?: Why;
}

export type Why = "no_candles" | "too_many_trades" | "no_price_now";

const unknown = (why: Why): Outcome => ({ result: "unknown", deltaUsd: 0, why });
const UNTOUCHED: Outcome = { result: "untouched", deltaUsd: 0 };

type Trigger = { time: number; price: number; tx: string; windowUsd?: number };

const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];

/**
 * Drops prices the trades before and after do not confirm. A real crash stays, because the
 * trades after it are low too. `open` is the price before the first trade, when it is known.
 */
export function confirmed(prints: Print[], open = median(prints.map((p) => p.price))): Print[] {
  return prints.filter((p, i) => {
    const before = prints.slice(Math.max(0, i - 5), i).map((x) => x.price);
    const after = prints.slice(i + 1, i + 6).map((x) => x.price);
    const near = [before.length ? median(before) : open, ...(after.length ? [median(after)] : [])];
    return p.price >= Math.min(...near) / SPIKE && p.price <= Math.max(...near) * SPIKE;
  });
}

/** The market price at the buy. A quoted price far from the price really paid is not trusted. */
export function entryPrice(lot: Lot): number {
  const paid = lot.costUsd / lot.amount;
  const quoted = lot.price ?? paid;
  return quoted > paid * SPIKE || quoted < paid / SPIKE ? paid : quoted;
}

/**
 * Candles only point at moments worth checking. A stop counts as triggered when a real
 * trade at or below its level is found, in the order the trades happened.
 */
async function findTrigger(lot: Lot, rule: Rule, market: Market, end: number): Promise<Trigger | null | Why> {
  const entry = entryPrice(lot);
  const keep = 1 - rule.pct / 100;
  const trailing = rule.kind === "trailing";
  let peak = entry;
  /** Could the stop have been hit inside this candle? */
  const reaches = (c: Candle) => c[3] <= (trailing ? Math.max(peak, c[2]) : entry) * keep;

  /** Goes through trades in order, up to `last`, and stops at the first one that hits the level. */
  const walk = (prints: Print[], last: number): Trigger | null => {
    for (const p of prints) {
      if (p.time <= lot.boughtAt || p.time > last) continue;
      if (p.price <= (trailing ? peak : entry) * keep) return fillAfter(p, prints);
      peak = Math.max(peak, p.price);
    }
    return null;
  };

  const { size, candles, pools } = await market.coarse(lot.pools ?? [lot.pool], lot.mint, lot.boughtAt, end);
  if (!candles.length) {
    if (end - lot.boughtAt > SHORT_HOLD) return "no_candles";
    const { prints, complete } = await market.trades(lot.pool, lot.mint, lot.boughtAt, end);
    if (!complete) return "too_many_trades";
    if (!prints.length) return "no_candles";
    return walk(confirmed(prints, entry), end);
  }

  for (const [i, c] of candles.entries()) {
    const [start] = c;
    const pool = pools?.[i] ?? lot.pool;
    if (start + size <= lot.boughtAt || start > end) continue;
    const hasBuy = start <= lot.boughtAt;
    if (!hasBuy && !reaches(c)) {
      peak = Math.max(peak, c[2]);
      continue;
    }
    for (const m of await market.minutes(pool, lot.mint, start, start + size - 1)) {
      if (m[0] + MINUTE <= lot.boughtAt || m[0] > end) continue;
      const isBuyMinute = m[0] <= lot.boughtAt;
      // In the buy minute the candle also holds prices from before the buy.
      if (!reaches(m) && !(isBuyMinute && trailing)) {
        if (!isBuyMinute) peak = Math.max(peak, m[2]);
        continue;
      }
      const { prints, complete } = await market.trades(pool, lot.mint, m[0], m[0] + MINUTE + 30);
      if (!complete) return "too_many_trades";
      const hit = walk(confirmed(prints, m[1]), Math.min(end, m[0] + MINUTE - 1));
      if (hit) return hit;
    }
  }
  return null;
}

/** With no trade in the window the pool's price has not moved, so the trigger price stands. */
function fillAfter(hit: Print, known: Print[]): Trigger {
  const window = known.slice(known.indexOf(hit)).filter((p) => p.time <= hit.time + FILL_WINDOW);
  const worst = window.reduce((w, p) => (p.price < w.price ? { ...w, price: p.price, tx: p.tx } : w), { time: hit.time, price: hit.price, tx: hit.tx });
  // Only when every trade says what it moved; a partial sum would make the market look thinner than it was.
  const traded = window.every((p) => typeof p.usd === "number") ? window.reduce((s, p) => s + (p.usd ?? 0), 0) : undefined;
  return traded === undefined ? worst : { ...worst, windowUsd: traded };
}

/** Replays one buy with one stop rule and compares it with what really happened. */
export async function replay(
  lot: Lot,
  rule: Rule,
  market: Market,
  opts: { now: number; priceNow?: number },
): Promise<Outcome> {
  const end = lot.open > 0 ? opts.now : Math.max(...lot.sells.map((s) => s.time));
  const hit = await findTrigger(lot, rule, market, end);
  if (typeof hit === "string") return unknown(hit);
  if (!hit) return UNTOUCHED;

  const after = lot.sells.filter((s) => s.time > hit.time);
  const held = lot.open + after.reduce((s, x) => s + x.amount, 0);
  if (held / lot.amount < 1e-3) return UNTOUCHED;
  if (lot.open > 0 && opts.priceNow === undefined) return unknown("no_price_now");

  const fillUsd = held * hit.price * (1 - HAIRCUT);
  const soldBeforeUsd = lot.sells.filter((s) => s.time <= hit.time).reduce((s, x) => s + x.usd, 0);
  const real = after.reduce((s, x) => s + x.usd, 0) + lot.open * (opts.priceNow ?? 0) * (1 - HAIRCUT);
  const deltaUsd = fillUsd - real;
  return {
    result: deltaUsd >= 0 ? "saved" : "too_early",
    deltaUsd,
    fillUsd,
    fillPrice: hit.price,
    soldBeforeUsd,
    triggeredAt: hit.time,
    fillTx: hit.tx,
    ...(hit.windowUsd !== undefined && { windowUsd: hit.windowUsd }),
  };
}
