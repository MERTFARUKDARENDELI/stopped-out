import { replayAll, thin, type Position, type Source } from "./analyze.ts";
import { createMarket } from "./market.ts";
import type { Lot } from "./positions.ts";
import { HAIRCUT, confirmed, type Market, type Print } from "./replay.ts";

const MINUTE = 60;
const HOUR = 3_600;

export type TradeSource = Pick<Source, "topPool" | "tokenSymbols" | "candles" | "poolTrades">;

export interface Trade {
  mint: string;
  /** unix seconds */
  boughtAt: number;
  /** Left out while the token is still held. */
  soldAt?: number;
  usd: number;
}

/** A buy nobody made: the visitor gives a token, a time and an amount. It uses real prices. */
export interface TriedTrade extends Omit<Position, "buyTx" | "chainCheck" | "status"> {
  status: "sold" | "open";
  /** Somebody's real trade, whose price we used for the buy. */
  entryTx: string;
  soldAt?: string;
  exitTx?: string;
}

export class TradeError extends Error {
  readonly code: "no_pool" | "no_price_then";
  constructor(code: TradeError["code"]) {
    super(code);
    this.name = "TradeError";
    this.code = code;
  }
}

const iso = (t: number) => new Date(t * 1000).toISOString();

type Where = { market: Market; pool: string; mint: string };

async function real({ market, pool, mint }: Where, from: number, to: number): Promise<Print[]> {
  const { prints } = await market.trades(pool, mint, from, to);
  const prices = prints.map((p) => p.price).sort((a, b) => a - b);
  return confirmed(prints, prices[Math.floor(prices.length / 2)]);
}

/** The newest real trade of the last hour. A pool's price does not move between trades. */
const lastBefore = async (w: Where, time: number) => (await real(w, time - HOUR, time)).at(-1);

/** The price somebody could trade at: the first real trade of that minute, or the last one before it. */
async function tradeAt(w: Where, time: number): Promise<Print> {
  const [first] = await real(w, time, time + MINUTE - 1);
  if (first) return first;
  const last = await lastBefore(w, time - 1);
  if (!last) throw new TradeError("no_price_then");
  return { ...last, time };
}

export async function tryTrade(o: Trade & { source: TradeSource; now: number }): Promise<TriedTrade> {
  const { source, mint, now } = o;
  const pool = await source.topPool(mint);
  if (!pool) throw new TradeError("no_pool");
  const market = createMarket(source);
  const where = { market, pool, mint };

  const entry = await tradeAt(where, o.boughtAt);
  const exit = o.soldAt === undefined ? undefined : await tradeAt(where, Math.max(o.soldAt, entry.time));
  const amount = o.usd / entry.price;
  const lot: Lot = {
    mint,
    pool,
    buyTx: entry.tx,
    boughtAt: entry.time,
    amount,
    costUsd: o.usd,
    price: entry.price,
    sells: exit ? [{ tx: exit.tx, time: exit.time, amount, usd: amount * exit.price * (1 - HAIRCUT) }] : [],
    open: exit ? 0 : amount,
  };

  const { candles } = await market.coarse(pool, mint, entry.time, exit?.time ?? now);
  const priceNow = exit ? undefined : ((await lastBefore(where, now))?.price ?? candles.at(-1)?.[4]);
  const perStop = await replayAll(lot, market, { now, priceNow });
  const symbol = await source
    .tokenSymbols([mint])
    .then((names) => names.get(mint))
    .catch(() => undefined);

  return {
    symbol: symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`,
    mint,
    pool,
    status: exit ? "sold" : "open",
    boughtAt: iso(entry.time),
    entryTx: entry.tx,
    soldAt: exit && iso(exit.time),
    exitTx: exit?.tx,
    amount,
    entryPrice: entry.price,
    costUsd: o.usd,
    actualUsd: exit ? lot.sells[0].usd : priceNow === undefined ? null : amount * priceNow * (1 - HAIRCUT),
    candles: thin(candles, 120),
    perStop,
  };
}
