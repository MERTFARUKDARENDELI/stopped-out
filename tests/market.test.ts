import { describe, expect, it } from "vitest";
import { CoinGeckoError, type ApiTrade, type Candle } from "../lib/coingecko.ts";
import { createMarket } from "../lib/market.ts";

const DAY = 86_400;
const T = 1_800_000_000;
type Opts = { timeframe?: string; aggregate: number; before: number; limit?: number };

function source(make: (o: Opts) => Candle[] = () => [[T, 1, 1, 1, 1, 1]], trades: Partial<ApiTrade>[] = []) {
  const asked: Opts[] = [];
  return {
    asked,
    candles: async (_p: string, _m: string, o: Opts) => { asked.push(o); return make(o); },
    poolTrades: async () => ({ trades: trades as ApiTrade[], complete: true }),
  };
}

describe("createMarket", () => {
  it.each([[2, "minute", 5], [8, "minute", 15], [40, "hour", 1]])("picks candle size for %i days", async (days, timeframe, aggregate) => {
    const s = source();
    await createMarket(s).coarse(["P"], "A", T, T + days * DAY);
    expect(s.asked[0]).toMatchObject({ timeframe, aggregate });
  });
  it("pages back until the whole range is covered", async () => {
    const s = source((o) => {
      const last = Math.floor((o.before - 1) / 3600) * 3600;
      return Array.from({ length: 1000 }, (_, i): Candle => [last - (999 - i) * 3600, 1, 1, 1, 1, 1]);
    });
    const { candles } = await createMarket(s).coarse(["P"], "A", T, T + 80 * DAY);
    expect(s.asked).toHaveLength(2);
    expect(candles[0][0]).toBeGreaterThanOrEqual(T - 3600);
    expect(new Set(candles.map((c) => c[0])).size).toBe(candles.length);
  });
  it("asks only once for the same range", async () => {
    const s = source();
    const m = createMarket(s);
    await Promise.all([m.minutes("P", "A", T, T + 299), m.minutes("P", "A", T, T + 299)]);
    expect(s.asked).toHaveLength(1);
  });
  it("gives the token's own price whether it was bought or sold, oldest first", async () => {
    const s = source(undefined, [
      { from_token_address: "A", to_token_address: "S", price_from_in_usd: "2", price_to_in_usd: "60", block_timestamp: "2027-01-15T08:00:09Z", tx_hash: "late" },
      { from_token_address: "S", to_token_address: "A", price_from_in_usd: "60", price_to_in_usd: "3", block_timestamp: "2027-01-15T08:00:01Z", tx_hash: "early" },
    ]);
    const { prints } = await createMarket(s).trades("P", "A", T, T + 60);
    expect(prints.map((p) => [p.tx, p.price])).toEqual([["early", 3], ["late", 2]]);
  });
  it("keeps the dollars each trade moved, and leaves them out when the API gives none", async () => {
    const s = source(undefined, [
      { from_token_address: "A", to_token_address: "S", price_from_in_usd: "2", volume_in_usd: "125.5", block_timestamp: "2027-01-15T08:00:09Z", tx_hash: "said" },
      { from_token_address: "A", to_token_address: "S", price_from_in_usd: "2", volume_in_usd: "", block_timestamp: "2027-01-15T08:00:05Z", tx_hash: "blank" },
    ]);
    const { prints } = await createMarket(s).trades("P", "A", T, T + 60);
    expect(prints.map((p) => [p.tx, p.usd])).toEqual([["blank", undefined], ["said", 125.5]]);
  });
  describe("a token traded in several pools", () => {
    const c = (time: number, close: number, volume: number): Candle => [time, close, close, close, close, volume];
    const pools: Record<string, Candle[] | Error> = {
      old: [c(T, 1, 900), c(T + 300, 2, 50)],
      new: [c(T + 300, 3, 800), c(T + 600, 4, 5)],
    };
    const market = (p = pools) => createMarket({ ...source(), candles: async (pool: string) => {
      const x = p[pool];
      if (x instanceof Error) throw x;
      return x;
    } });
    it("follows the pool where most of the trading happened", async () => {
      const r = await market().coarse(["old", "new"], "A", T, T + 900);
      expect(r.candles.map((x) => x[4])).toEqual([1, 3, 4]);
      expect(r.pools).toEqual(["old", "new", "new"]);
    });
    it("goes on without an extra pool CoinGecko does not know", async () => {
      const gone = { ...pools, new: new CoinGeckoError(404, "/x", "") };
      expect((await market(gone).coarse(["old", "new"], "A", T, T + 900)).candles).toHaveLength(2);
    });
    it("does not hide any other problem", async () => {
      await expect(market({ ...pools, new: new CoinGeckoError(500, "/x", "") }).coarse(["old", "new"], "A", T, T + 900)).rejects.toThrow();
      await expect(market({ ...pools, old: new CoinGeckoError(404, "/x", "") }).coarse(["old", "new"], "A", T, T + 900)).rejects.toThrow();
    });
  });
  it("reads enough pages for the busiest minutes", async () => {
    let pages = 0;
    const s = { ...source(), poolTrades: async (_p: string, _f: number, _t: number, _m?: string, max?: number) => { pages = max!; return { trades: [], complete: true }; } };
    await createMarket(s).trades("P", "A", T, T + 60);
    expect(pages).toBeGreaterThanOrEqual(10);
  });
});
