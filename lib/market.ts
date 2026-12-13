import { CoinGeckoError, type ApiTrade, type Candle, type CoinGecko } from "./coingecko.ts";
import type { Market } from "./replay.ts";

export type PriceSource = Pick<CoinGecko, "candles" | "poolTrades">;

const DAY = 86_400;
const PAGE = 1000;

/** Long holds start from bigger candles; the replay zooms in only where a stop may have been hit. */
function candleSize(span: number) {
  if (span <= 3 * DAY) return { timeframe: "minute", aggregate: 5, size: 300 } as const;
  if (span <= 10 * DAY) return { timeframe: "minute", aggregate: 15, size: 900 } as const;
  return { timeframe: "hour", aggregate: 1, size: 3600 } as const;
}

/** CoinGecko prices behind a cache, so ten stop rules cost no more calls than one. */
export function createMarket(source: PriceSource): Market {
  const cache = new Map<string, Promise<unknown>>();
  function once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let p = cache.get(key) as Promise<T> | undefined;
    if (!p) {
      p = load();
      cache.set(key, p);
      p.catch(() => cache.delete(key));
    }
    return p;
  }

  const onePool = (pool: string, mint: string, from: number, to: number) =>
    once(`c|${pool}|${mint}|${from}|${to}`, async () => {
      const { timeframe, aggregate, size } = candleSize(to - from);
      const seen = new Map<number, Candle>();
      let before = to + 1;
      for (let page = 0; page < 6; page++) {
        const got = await source.candles(pool, mint, { timeframe, aggregate, before, limit: PAGE });
        for (const c of got) if (c[0] + size > from && c[0] <= to) seen.set(c[0], c);
        if (got.length < PAGE || got[0][0] <= from) break;
        before = got[0][0];
      }
      return [...seen.values()];
    });

  return {
    // A token often trades in several pools, and moves from one to another. At every moment we
    // follow the pool where the most money changed hands.
    coarse: async (pools, mint, from, to) => {
      const lists = await Promise.all(
        pools.map((pool, i) =>
          onePool(pool, mint, from, to).catch((e) => {
            if (i > 0 && e instanceof CoinGeckoError && e.status === 404) return [];
            throw e;
          }),
        ),
      );
      const best = new Map<number, { candle: Candle; pool: string }>();
      for (const [i, list] of lists.entries()) {
        for (const candle of list) {
          const now = best.get(candle[0]);
          if (!now || candle[5] > now.candle[5]) best.set(candle[0], { candle, pool: pools[i] });
        }
      }
      const all = [...best.values()].sort((a, b) => a.candle[0] - b.candle[0]);
      return { size: candleSize(to - from).size, candles: all.map((x) => x.candle), pools: all.map((x) => x.pool) };
    },

    minutes: (pool, mint, from, to) =>
      once(`m|${pool}|${mint}|${from}|${to}`, async () => {
        const limit = Math.min(PAGE, Math.ceil((to - from + 1) / 60) + 1);
        const got = await source.candles(pool, mint, { timeframe: "minute", aggregate: 1, before: to + 1, limit });
        return got.filter((c) => c[0] + 60 > from && c[0] <= to);
      }),

    trades: (pool, mint, from, to) =>
      once(`t|${pool}|${mint}|${from}|${to}`, async () => {
        const { trades, complete } = await source.poolTrades(pool, from, to, mint, 10);
        const prints = trades
          .map((t: ApiTrade) => ({
            time: Math.floor(Date.parse(t.block_timestamp) / 1000),
            price: Number(t.to_token_address === mint ? t.price_to_in_usd : t.price_from_in_usd),
            tx: t.tx_hash,
            ...(Number(t.volume_in_usd) > 0 && { usd: Number(t.volume_in_usd) }),
          }))
          .filter((p) => p.price > 0)
          // The API lists newest first. Reversing keeps the order of trades in the same second.
          .reverse()
          .sort((a, b) => a.time - b.time);
        return { prints, complete };
      }),
  };
}
