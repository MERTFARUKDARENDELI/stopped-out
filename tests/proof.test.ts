import { describe, expect, it } from "vitest";
import type { Position, Report } from "../lib/analyze.ts";
import { checkReport, sellError, summarizeSells } from "../lib/proof.ts";
import type { Market, Print } from "../lib/replay.ts";
import type { RawTx } from "../lib/solana.ts";

const T = 1_800_000_000;
const market = (prints: Print[], complete = true): Market => ({
  coarse: async () => ({ size: 300, candles: [] }),
  minutes: async () => [],
  trades: async (_p, _m, from, to) => ({ prints: prints.filter((p) => p.time >= from && p.time <= to), complete }),
});
const print = (time: number, price: number, tx = `t${time}`): Print => ({ time: T + time, price, tx });
const sell = { pool: "P", mint: "A", tx: "mine", time: T, amount: 10, usd: 9.9 };

describe("sellError", () => {
  it("is zero when the sale got what we would have guessed", async () => {
    expect(await sellError(sell, market([print(-5, 1), print(0, 0.97, "mine"), print(3, 1)]))).toBeCloseTo(0);
  });
  it("is negative when we would have guessed too little", async () => {
    // Worst price in the ten seconds after the trigger: 0.9. We guess 8.91, the sale made 9.9.
    expect(await sellError(sell, market([print(-5, 1), print(0, 0.97, "mine"), print(4, 0.9), print(6, 0.5)]))).toBeCloseTo(-10);
  });
  it("is positive when we would have guessed too much", async () => {
    expect(await sellError({ ...sell, usd: 9 }, market([print(-5, 1), print(0, 0.9, "mine")]))).toBeCloseTo(10);
  });
  it("never learns from the sale itself", async () => {
    expect(await sellError(sell, market([print(0, 0.97, "mine")]))).toBeNull();
  });
  it("gives nothing when the list of trades is cut short", async () => {
    expect(await sellError(sell, market([print(-5, 1)], false))).toBeNull();
  });
});

describe("summarizeSells", () => {
  it("gives the middle error and how often we were close", () => {
    expect(summarizeSells([-10, -1, 0.5, 1, 4])).toEqual({ count: 5, medianPct: 0.5, within2Pct: 60, within5Pct: 80 });
  });
  it("survives no sales", () => expect(summarizeSells([])).toEqual({ count: 0, medianPct: null, within2Pct: null, within5Pct: null }));
});

describe("checkReport", () => {
  const W = "wallet";
  const iso = (t: number) => new Date(t * 1000).toISOString();
  const fill = { result: "saved", deltaUsd: 5, fillUsd: 8, triggeredAt: iso(T + 60), fillTx: "fill" };
  const position = { symbol: "A", mint: "A", buyTx: "buy", boughtAt: iso(T), amount: 10, perStop: { "fixed-20": fill } };
  const report = { wallet: W, positions: [position], summary: [{ kind: "fixed", stop: 20, deltaUsd: 5, deltaAt2PctUsd: 5 - 8 / 99, deltaAt5PctUsd: 5 - (8 * 4) / 99 }] } as unknown as Report;
  const raw = (o: { time?: number; owner?: string; amount?: number; mint?: string; err?: unknown } = {}): RawTx => ({
    blockTime: o.time ?? T,
    transaction: { signatures: ["x"], message: { accountKeys: [{ pubkey: W }, { pubkey: "a" }] } },
    meta: {
      err: o.err ?? null, preBalances: [9e9, 0], postBalances: [8e9, 0], preTokenBalances: [],
      postTokenBalances: [{ accountIndex: 1, mint: o.mint ?? "A", owner: o.owner ?? W, uiTokenAmount: { amount: String((o.amount ?? 10) * 1e6), decimals: 6 } }],
    },
  });
  const check = (txs: Record<string, RawTx | null>, r = report) => checkReport(r, async (sig) => txs[sig] ?? null);
  const good = { buy: raw(), fill: raw({ time: T + 63, owner: "other" }) };

  it("passes when Solana agrees", async () => {
    expect(await check(good)).toEqual({ buys: 1, fills: 1, problems: [] });
  });
  it.each([
    ["the buy does not exist", { ...good, buy: null }],
    ["the wallet got another amount", { ...good, buy: raw({ amount: 9 }) }],
    ["the buy was at another time", { ...good, buy: raw({ time: T + 5 }) }],
    ["the stop's trade does not exist", { ...good, fill: null }],
    ["the stop's trade failed", { ...good, fill: raw({ time: T + 63, err: {} }) }],
    ["the stop's trade came too late", { ...good, fill: raw({ time: T + 71 }) }],
    ["the stop's trade was before the trigger", { ...good, fill: raw({ time: T + 59 }) }],
    ["the stop's trade was of another token", { ...good, fill: raw({ time: T + 63, mint: "B" }) }],
  ])("reports it when %s", async (_what, txs) => {
    expect((await check(txs)).problems).toHaveLength(1);
  });
  it("reports totals that do not add up", async () => {
    const wrong = { ...report, summary: [{ ...report.summary[0], deltaUsd: 6 }] } as Report;
    expect((await check(good, wrong)).problems).toHaveLength(1);
  });
  it("reports a 2% total that does not match the list of buys", async () => {
    const wrong = { ...report, summary: [{ ...report.summary[0], deltaAt2PctUsd: 5 }] } as Report;
    expect((await check(good, wrong)).problems).toEqual(["fixed 20%: the total with a 2% cost does not match the list of buys"]);
  });
  it("reports a 5% total that does not match the list of buys", async () => {
    const wrong = { ...report, summary: [{ ...report.summary[0], deltaAt5PctUsd: 5 }] } as Report;
    expect((await check(good, wrong)).problems).toEqual(["fixed 20%: the total with a 5% cost does not match the list of buys"]);
  });
  it("reports a stop whose dollars do not add up", async () => {
    const at = (actualUsd: number) => {
      const p = { ...position, actualUsd, perStop: { "fixed-20": { ...fill, soldBeforeUsd: 3 } } };
      return check(good, { ...report, positions: [p] } as unknown as Report);
    };
    expect((await at(6)).problems).toEqual([]); // 3 before the stop + 8 at the stop - 6 really = 5 more
    expect((await at(7)).problems).toHaveLength(1);
  });
  it("asks for each transaction once", async () => {
    const asked: string[] = [];
    const twice = { ...report, summary: [], positions: [position, position] as unknown as Position[] };
    await checkReport(twice, async (sig) => (asked.push(sig), good[sig as "buy"]));
    expect(asked.sort()).toEqual(["buy", "fill"]);
  });
});
