import { describe, expect, it } from "vitest";
import { CoinGeckoError, type ApiTrade, type Candle } from "../lib/coingecko.ts";
import { TradeError, tryTrade, type TradeSource } from "../lib/trade.ts";

const SOL = "So11111111111111111111111111111111111111112";
const NOW = 1_800_000_000;
const T = NOW - 20_000 - ((NOW - 20_000) % 60); // the start of a minute
const iso = (t: number) => new Date(t * 1000).toISOString();

/** Trades as [seconds after T, price]. */
function world(prints: [number, number][], o: { pools?: string[] | Error; tradedIn?: string; symbols?: Error } = {}) {
  const source: TradeSource = {
    pools: async () => {
      if (o.pools instanceof Error) throw o.pools;
      return o.pools ?? ["P"];
    },
    tokenSymbols: async () => {
      if (o.symbols) throw o.symbols;
      return new Map([["A", "WOJAK"]]);
    },
    candles: async (_p, _m, q) => {
      const size = q.timeframe === "hour" ? 3600 : q.aggregate * 60;
      const by = new Map<number, Candle>();
      for (const [t, p] of prints) {
        const b = Math.floor((T + t) / size) * size;
        const c = by.get(b) ?? [b, p, p, p, p, 1];
        by.set(b, [b, c[1], Math.max(c[2], p), Math.min(c[3], p), p, 1]);
      }
      return [...by.values()].filter((c) => c[0] < q.before);
    },
    poolTrades: async (p, from, to) => ({
      complete: true,
      // Newest first, as the API lists them.
      trades: (o.tradedIn && p !== o.tradedIn ? [] : prints)
        .map(([t, p], i): ApiTrade => ({
          pool_address: "P", block_timestamp: iso(T + t), tx_hash: `t${i}`, tx_from_address: "x", is_anomalous: false,
          from_token_address: "A", to_token_address: SOL, from_token_amount: "1", to_token_amount: "1",
          price_from_in_usd: String(p), price_to_in_usd: "100", volume_in_usd: "1",
        }))
        .filter((x) => Date.parse(x.block_timestamp) / 1000 >= from && Date.parse(x.block_timestamp) / 1000 <= to)
        .reverse(),
    }),
  };
  return (trade: { soldAt?: number; boughtAt?: number } = {}) =>
    tryTrade({ source, mint: "A", boughtAt: T, usd: 100, now: NOW, ...trade });
}
const crash: [number, number][] = [[5, 2], [20, 2], [400, 1.5], [405, 1.4], [900, 0.6], [901, 0.6]];

describe("tryTrade", () => {
  it("buys at a real trade of that minute and replays all ten stops", async () => {
    const r = await world(crash)();
    expect(r).toMatchObject({ symbol: "WOJAK", mint: "A", pool: "P", status: "open", boughtAt: iso(T + 5), entryTx: "t0", entryPrice: 2, costUsd: 100, amount: 50 });
    expect(Object.keys(r.perStop)).toHaveLength(10);
    expect(r.actualUsd).toBeCloseTo(50 * 0.6 * 0.99);
    const s = r.perStop["fixed-20"];
    expect(s).toMatchObject({ result: "saved", triggeredAt: iso(T + 400), fillTx: "t3" });
    expect(s.fillUsd).toBeCloseTo(50 * 1.4 * 0.99);
    expect(s.deltaUsd).toBeCloseTo(50 * 0.8 * 0.99);
    expect(s).toMatchObject({ fillPrice: 1.4, soldBeforeUsd: 0 });
  });
  it("says how many dollars traded in the seconds a stop sells into", async () => {
    // Each fake trade moves $1; the -40% stop is hit at +900 s, and two trades fall in its 10 seconds.
    expect((await world(crash)()).perStop["fixed-40"].windowUsd).toBe(2);
  });
  it("compares the stop with the sale when the buy was sold", async () => {
    const r = await world([...crash, [2000, 4], [2001, 4]])({ soldAt: T + 2000 });
    expect(r).toMatchObject({ status: "sold", soldAt: iso(T + 2000), exitTx: "t6" });
    expect(r.actualUsd).toBeCloseTo(50 * 4 * 0.99);
    expect(r.perStop["fixed-20"].result).toBe("too_early");
  });
  it("ignores a crash that came after the sale", async () => {
    const r = await world(crash)({ soldAt: T + 300 });
    expect(r.perStop["fixed-40"].result).toBe("untouched");
  });
  it("uses the last price before the buy when nothing traded in that minute", async () => {
    const r = await world([[-700, 2.5], [-600, 2], [900, 0.6], [901, 0.6]])();
    expect(r).toMatchObject({ entryPrice: 2, entryTx: "t1", boughtAt: iso(T) });
  });
  it("does not buy at a price its neighbours do not confirm", async () => {
    const r = await world([[5, 0.007], [10, 2], [15, 2], [20, 2], [900, 2]])();
    expect(r.entryPrice).toBe(2);
  });
  it("says so when the token did not trade around that time", async () => {
    await expect(world([[-5000, 2], [9000, 2]])()).rejects.toMatchObject({ code: "no_price_then" });
    await expect(world(crash)({ soldAt: T + 10_000 })).rejects.toBeInstanceOf(TradeError);
  });
  it("finds the buy in an older pool the token has moved out of", async () => {
    expect(await world(crash, { pools: ["new", "P"], tradedIn: "P" })()).toMatchObject({ pool: "P", entryTx: "t0" });
  });
  it("says so when the token has no pool", async () => {
    await expect(world(crash, { pools: [] })()).rejects.toMatchObject({ code: "no_pool" });
  });
  it("says the token has no pool when CoinGecko does not know it", async () => {
    const unknown = new CoinGeckoError(404, "/onchain/networks/solana/tokens/A/pools", "");
    await expect(world(crash, { pools: unknown })()).rejects.toMatchObject({ code: "no_pool" });
  });
  it("still fails when CoinGecko itself is down", async () => {
    const down = new CoinGeckoError(500, "/onchain/networks/solana/tokens/A/pools", "");
    await expect(world(crash, { pools: down })()).rejects.toBe(down);
  });
  it("shows the address when the name cannot be read", async () => {
    expect((await world(crash, { symbols: new Error("down") })()).symbol).toBe("A…A");
  });
});
