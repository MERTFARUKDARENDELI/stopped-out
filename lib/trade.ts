import { replayAll, thin, type Position, type Source } from "./analyze.ts";
import { CoinGeckoError } from "./coingecko.ts";
import { createMarket } from "./market.ts";
import type { Lot } from "./positions.ts";
import { HAIRCUT, confirmed, type Market, type Print } from "./replay.ts";

const MINUTE = 60;
const HOUR = 3_600;
/** Pools searched for the price of a trade. */
const MAX_POOLS = 4;

export type TradeSource = Pick<Source, "pools" | "tokenSymbols" | "candles" | "poolTrades">;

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
  return confirmed((await market.trades(pool, mint, from, to)).prints);
}

/** The newest real trade of the last hour. A pool's price does not move between trades. */
const lastBefore = async (w: Where, time: number) => (await real(w, time - HOUR, time)).at(-1);

/** The price somebody could trade at: the first real trade of that minute, or the last one before it. */
async function tradeAt(w: Where, time: number): Promise<Print | undefined> {
  const [first] = await real(w, time, time + MINUTE - 1);
  if (first) return first;
  const last = await lastBefore(w, time - 1);
  return last && { ...last, time };
}

export async function tryTrade(o: Trade & { source: TradeSource; now: number }): Promise<TriedTrade> {
  const { source, mint, now } = o;
  // CoinGecko answers 404 for a token it does not list: that is "no pool", not an outage.
  const listed = await source.pools(mint).catch((e: unknown) => {
    if (e instanceof CoinGeckoError && e.status === 404) return [];
    throw e;
  });
  const today = listed.slice(0, MAX_POOLS);
  if (!today.length) throw new TradeError("no_pool");
  const market = createMarket(source);

  /** A token may have moved, so an old trade can be in a pool that is small today. */
  async function find(time: number) {
    for (const pool of today) {
      const print = await tradeAt({ market, pool, mint }, time);
      if (print) return { ...print, pool };
    }
    throw new TradeError("no_price_then");
  }
  const entry = await find(o.boughtAt);
  const exit = o.soldAt === undefined ? undefined : await find(Math.max(o.soldAt, entry.time));
  const { pool } = entry;
  const pools = [...new Set([pool, ...(exit ? [exit.pool] : []), ...today.slice(0, 2)])];
  const amount = o.usd / entry.price;
  const lot: Lot = {
    mint,
    pool,
    pools,
    buyTx: entry.tx,
    boughtAt: entry.time,
    amount,
    costUsd: o.usd,
    price: entry.price,
    sells: exit ? [{ tx: exit.tx, time: exit.time, amount, usd: amount * exit.price * (1 - HAIRCUT) }] : [],
    open: exit ? 0 : amount,
  };

  const { candles } = await market.coarse(pools, mint, entry.time, exit?.time ?? now);
  const priceNow = exit ? undefined : ((await lastBefore({ market, pool: today[0], mint }, now))?.price ?? candles.at(-1)?.[4]);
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
