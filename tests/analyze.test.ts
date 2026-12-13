import { describe, expect, it } from "vitest";
import type { ApiTrade, Balance, Candle } from "../lib/coingecko.ts";
import { analyze, summarize, thin, type Position, type Source, type StopResult } from "../lib/analyze.ts";
import type { RawTx } from "../lib/solana.ts";

const W = "wallet";
const SOL = "So11111111111111111111111111111111111111112";
const NOW = 1_800_000_000;
const BUY = NOW - 20_000 + 30;
const iso = (t: number) => new Date(t * 1000).toISOString();

function trade(tx: string, time: number, from: string, to: string, fromAmt: number, toAmt: number, usd: number): ApiTrade {
  return {
    pool_address: "P", block_timestamp: iso(time), tx_hash: tx, tx_from_address: W, is_anomalous: false,
    from_token_address: from, to_token_address: to, from_token_amount: String(fromAmt), to_token_amount: String(toAmt),
    price_from_in_usd: String(usd / fromAmt), price_to_in_usd: String(usd / toAmt), volume_in_usd: String(usd),
  };
}
/** `sol` and `a` are what the wallet gained. */
function raw(sig: string, time: number, sol: number, a: number): RawTx {
  const held = { accountIndex: 1, mint: "A", owner: W };
  const amt = (n: number) => ({ ...held, uiTokenAmount: { amount: String(Math.round(n * 1e6)), decimals: 6 } });
  return {
    blockTime: time,
    transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: W }, { pubkey: "a1" }] } },
    meta: {
      err: null, preBalances: [100e9, 0], postBalances: [100e9 + sol * 1e9, 0],
      preTokenBalances: [amt(1000)], postTokenBalances: [amt(1000 + a)],
    },
  };
}
const prints: [number, number][] = [[60, 1], [400, 0.79], [405, 0.78], [900, 0.3]]; // after the buy
function world(o: { trades?: ApiTrade[]; chain?: Record<string, RawTx | null | Error>; balances?: Balance[]; held?: Map<string, number> | Error; names?: Map<string, string> | Error } = {}) {
  const asked: number[] = [];
  const base = BUY - 30;
  const source: Source = {
    walletTrades: async (_w, q) => {
      asked.push(q.days);
      return {
        trades: o.trades ?? [trade("b", BUY, SOL, "A", 1, 100, 100), trade("s", BUY + 900, "A", SOL, 100, 0.3, 30)],
        complete: true,
      };
    },
    balances: async () => o.balances ?? [],
    pools: async () => ["P2", "P3", "P4"],
    tokenSymbols: async () => {
      if (o.names instanceof Error) throw o.names;
      return o.names ?? new Map();
    },
    candles: async (_p, _m, q) => {
      const size = q.timeframe === "hour" ? 3600 : q.aggregate * 60;
      const by = new Map<number, Candle>();
      for (const [t, p] of prints) {
        const b = Math.floor((base + t) / size) * size;
        const c = by.get(b) ?? [b, p, p, p, p, 1];
        by.set(b, [b, c[1], Math.max(c[2], p), Math.min(c[3], p), p, 1]);
      }
      return [...by.values()].filter((c) => c[0] < q.before);
    },
    poolTrades: async (_p, from, to) => ({
      complete: true,
      trades: prints.map(([t, p], i) => ({ ...trade(`t${i}`, base + t, "A", SOL, 1, 1, p) }))
        .filter((x) => Date.parse(x.block_timestamp) / 1000 >= from && Date.parse(x.block_timestamp) / 1000 <= to),
    }),
  };
  const chain: Record<string, RawTx | null | Error> = o.chain ?? { b: raw("b", BUY, -1, 100), s: raw("s", BUY + 900, 0.3, -100) };
  const rpc = {
    transaction: async (sig: string) => {
      const r = chain[sig];
      if (r instanceof Error) throw r;
      return r ?? null;
    },
    tokenBalances: async () => {
      if (o.held instanceof Error) throw o.held;
      return o.held ?? new Map((o.balances ?? []).map((b) => [b.address, Number(b.balance)]));
    },
  };
  return { source, rpc, asked, run: () => analyze({ wallet: W, source, rpc, now: NOW }) };
}

describe("analyze", () => {
  it("replays a real buy from start to finish", async () => {
    const r = await world().run();
    expect(r.positions).toHaveLength(1);
    expect(r.positions[0]).toMatchObject({
      mint: "A", pool: "P", buyTx: "b", status: "sold", boughtAt: iso(BUY), chainCheck: "match",
    });
    expect(r.positions[0].costUsd).toBeCloseTo(100);
    expect(r.positions[0].actualUsd).toBeCloseTo(30);
    expect(r.positions[0].perStop["fixed-20"]).toMatchObject({ result: "saved", triggeredAt: iso(BUY - 30 + 400) });
    const s = r.summary.find((x) => x.kind === "fixed" && x.stop === 20)!;
    expect(s).toMatchObject({ saved: 1, tooEarly: 0, untouched: 0, unknown: 0 });
    expect(s.deltaUsd).toBeGreaterThan(40);
    expect(r.summary).toHaveLength(10);
  });
  it("counts a transaction once when CoinGecko lists its row twice", async () => {
    const b = trade("b", BUY, SOL, "A", 1, 100, 100);
    const once = await world().run();
    const twice = await world({ trades: [b, b, trade("s", BUY + 900, "A", SOL, 100, 0.3, 30)] }).run();
    expect(twice.positions).toHaveLength(1);
    expect(twice.positions[0]).toMatchObject({ amount: 100, chainCheck: "match" });
    expect(twice.positions[0].costUsd).toBeCloseTo(once.positions[0].costUsd);
    expect(twice.summary).toEqual(once.summary);
  });
  it("looks back 90 days when 30 days hold few buys", async () => {
    const w = world();
    await w.run();
    expect(w.asked).toEqual([30, 90]);
  });
  it("ignores a token the wallet never received, whatever CoinGecko's rows say", async () => {
    const r = await world({ chain: { b: raw("b", BUY, -1, 0), s: raw("s", BUY + 900, 0.3, 0) } }).run();
    expect(r.positions).toEqual([]);
  });
  it("trusts the chain for the amount and says so", async () => {
    const r = await world({ chain: { b: raw("b", BUY, -1, 80), s: raw("s", BUY + 900, 0.3, -80) } }).run();
    expect(r.positions[0].chainCheck).toBe("corrected");
  });
  it("counts transactions it could not read instead of guessing", async () => {
    const r = await world({ chain: { b: new Error("down"), s: raw("s", BUY + 900, 0.3, -100) } }).run();
    expect(r.positions).toEqual([]);
    expect(r.excluded).toContainEqual({ reason: "unreadable", count: 1 });
    expect(r.excluded).toContainEqual({ reason: "no_buy", count: 1 });
  });
  it("leaves out tokens that were moved elsewhere rather than sold", async () => {
    const r = await world({ chain: { b: raw("b", BUY, -1, 100), s: null }, balances: [] }).run();
    expect(r.positions).toEqual([]);
    expect(r.excluded).toContainEqual({ reason: "moved", count: 1 });
  });
  it("lists tokens still held and the stops they already fell through", async () => {
    const r = await world({
      trades: [trade("b", BUY, SOL, "A", 1, 100, 100)],
      balances: [{ address: "A", symbol: "ABC", balance: "100", price_usd: "0.3", value_usd: "30" }],
    }).run();
    expect(r.positions[0]).toMatchObject({ status: "open", symbol: "ABC" });
    expect(r.openNow).toEqual([expect.objectContaining({ symbol: "ABC", stopsHit: [10, 15, 20, 30, 40] })]);
    expect(r.openNow[0].nowUsd).toBeCloseTo(30);
    expect(r.openNow[0].changePct).toBeCloseTo(-70);
    expect(r.openNow[0].priceUsd).toBe(0.3);
  });
});

describe("checking ourselves on real sales", () => {
  it("compares each real sale with our guess, only when asked", async () => {
    const w = world();
    const r = await analyze({ wallet: W, source: w.source, rpc: w.rpc, now: NOW, checkSells: true });
    // The sale made $0.30 a token and so did the trade before it, so only our 1% cost is left.
    expect(r.sellErrors).toHaveLength(1);
    expect(r.sellErrors![0].pct).toBeCloseTo(-1);
    expect((await w.run()).sellErrors).toBeUndefined();
  });
});

describe("where prices come from", () => {
  it("looks at the pool of the buy, the pools the wallet sold in and today's two biggest", async () => {
    const w = world({ trades: [trade("b", BUY, SOL, "A", 1, 100, 100), { ...trade("s", BUY + 900, "A", SOL, 100, 0.3, 30), pool_address: "PX" }] });
    const asked = new Set<string>();
    const { candles } = w.source;
    w.source.candles = (p, ...a) => (asked.add(p), candles(p, ...a));
    await w.run();
    expect([...asked].sort()).toEqual(["P", "P2", "P3", "PX"]);
  });
});

describe("what the page needs", () => {
  it("lets the caller choose which buys to replay", async () => {
    const w = world();
    const r = await analyze({ wallet: W, source: w.source, rpc: w.rpc, now: NOW, choose: () => [] });
    expect(r.positions).toEqual([]);
    expect(r.excluded).toContainEqual({ reason: "over_limit", count: 1 });
  });
  it("names tokens that were sold", async () => {
    const r = await world({ names: new Map([["A", "WOJAK"]]) }).run();
    expect(r.positions[0].symbol).toBe("WOJAK");
  });
  it("shows the address when the name cannot be read", async () => {
    const r = await world({ names: new Error("down") }).run();
    expect(r.positions[0].symbol).toContain("…");
  });
  it("announces how many buys are coming before the first one", async () => {
    const w = world();
    const seen: string[] = [];
    await analyze({
      wallet: W, source: w.source, rpc: w.rpc, now: NOW,
      onTotal: (n) => seen.push(`total ${n}`), onPosition: (x) => seen.push(x.mint),
    });
    expect(seen).toEqual(["total 1", "A"]);
  });
});

describe("tokens still held", () => {
  const trades = [trade("b", BUY, SOL, "A", 1, 100, 100)];
  it("counts a dead token CoinGecko no longer lists, at its last traded price", async () => {
    const r = await world({ trades, balances: [], held: new Map([["A", 100]]) }).run();
    expect(r.positions[0].status).toBe("open");
    expect(r.positions[0].actualUsd).toBeCloseTo(100 * 0.3 * 0.99);
    expect(r.excluded).toEqual([]);
  });
  it("falls back to CoinGecko's balances when Solana cannot list them", async () => {
    const r = await world({
      trades, held: new Error("too many accounts"),
      balances: [{ address: "A", symbol: "ABC", balance: "100", price_usd: "0.3", value_usd: "30" }],
    }).run();
    expect(r.positions).toHaveLength(1);
  });
  it("shows the amount and price a reader needs to check it by hand", async () => {
    const r = await world().run();
    expect(r.positions[0]).toMatchObject({ amount: 100, entryPrice: 1 });
  });
});

describe("thin", () => {
  it("keeps the extremes when it merges candles", () => {
    const c: Candle[] = Array.from({ length: 10 }, (_, i) => [i, i, i + 5, i - 5, i + 1, 1]);
    const t = thin(c, 2);
    expect(t).toEqual([[0, 0, 9, -5, 5], [5, 5, 14, 0, 10]]);
  });
});

describe("summarize", () => {
  const everyStop = (r: StopResult) =>
    ({ perStop: Object.fromEntries(["fixed", "trailing"].flatMap((k) => [10, 15, 20, 30, 40].map((p) => [`${k}-${p}`, r]))) }) as unknown as Position;
  const fixed20 = (positions: Position[]) => summarize(positions).find((s) => s.kind === "fixed" && s.stop === 20)!;

  it("adds up each stop over the buys", () => {
    const s = fixed20([everyStop({ result: "saved", deltaUsd: 10, fillUsd: 99 }), everyStop({ result: "untouched", deltaUsd: 0 })]);
    expect(s).toMatchObject({ deltaUsd: 10, saved: 1, untouched: 1, tooEarly: 0, unknown: 0 });
  });
  it("says what the stops would have added if each sale had cost 2%, not 1%", () => {
    // $99 after our 1% is $100 before it, so a 2% cost brings $98: one dollar less.
    const s = fixed20([everyStop({ result: "saved", deltaUsd: 10, fillUsd: 99 }), everyStop({ result: "too_early", deltaUsd: -3, fillUsd: 49.5 })]);
    expect(s.deltaUsd).toBe(7);
    expect(s.deltaAt2PctUsd).toBeCloseTo(7 - 1 - 0.5, 9);
  });
  it("says what they would have added if each sale had cost 5%", () => {
    // $100 before our 1% brings $95 at 5%: four dollars less than $99; $50 brings $47.50.
    const s = fixed20([everyStop({ result: "saved", deltaUsd: 10, fillUsd: 99 }), everyStop({ result: "too_early", deltaUsd: -3, fillUsd: 49.5 })]);
    expect(s.deltaAt5PctUsd).toBeCloseTo(7 - 4 - 2, 9);
  });
  it("changes nothing for a stop the price never reached", () => {
    expect(fixed20([everyStop({ result: "untouched", deltaUsd: 0 })]).deltaAt2PctUsd).toBe(0);
  });
});
