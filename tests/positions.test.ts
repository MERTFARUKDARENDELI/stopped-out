import { describe, expect, it } from "vitest";
import type { ApiTrade } from "../lib/coingecko.ts";
import { toFills, toLots, type Fill } from "../lib/positions.ts";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function trade(tx: string, from: [string, number], to: [string, number], usd: number): ApiTrade {
  return {
    pool_address: "pool",
    block_timestamp: "2026-12-01T00:00:00Z",
    tx_hash: tx,
    tx_from_address: "W",
    from_token_address: from[0],
    to_token_address: to[0],
    from_token_amount: String(from[1]),
    to_token_amount: String(to[1]),
    price_from_in_usd: "1",
    price_to_in_usd: "1",
    volume_in_usd: String(usd),
    is_anomalous: false,
  };
}
const fill = (side: "buy" | "sell", time: number, amount: number, usd: number): Fill => ({
  side, mint: "A", amount, usd, pool: "p", tx: `${side}${time}`, time,
});

describe("toFills", () => {
  it("reads a buy and a sell", () => {
    const f = toFills([trade("1", [SOL, 1], ["A", 100], 60), trade("2", ["A", 40], [USDC, 30], 30)]);
    expect(f.map((x) => [x.side, x.mint, x.amount, x.usd])).toEqual([
      ["buy", "A", 100, 60],
      ["sell", "A", 40, 30],
    ]);
  });
  it("counts a row CoinGecko lists twice once", () => {
    const b = trade("1", [SOL, 1], ["A", 100], 60);
    expect(toFills([b, b]).map((x) => [x.side, x.amount, x.usd])).toEqual([["buy", 100, 60]]);
  });
  it("ignores the middle token of a route", () => {
    const f = toFills([trade("1", [SOL, 1], ["B", 5], 60), trade("1", ["B", 5], ["A", 100], 60)]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ side: "buy", mint: "A", amount: 100 });
  });
  it("adds up a buy split over two pools", () => {
    const f = toFills([trade("1", [SOL, 1], ["A", 100], 60), trade("1", [SOL, 1], ["A", 90], 58)]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ amount: 190, usd: 118 });
  });
  it("treats token to token as a sell and a buy", () => {
    const f = toFills([trade("1", ["A", 10], ["B", 20], 50)]);
    expect(f.map((x) => `${x.side} ${x.mint}`).sort()).toEqual(["buy B", "sell A"]);
  });
  it("skips swaps between cash tokens", () => {
    expect(toFills([trade("1", [SOL, 1], [USDC, 60], 60)])).toEqual([]);
  });
});

describe("toLots", () => {
  it("sells the oldest lot first", () => {
    const { lots } = toLots([fill("buy", 1, 100, 10), fill("buy", 2, 100, 20), fill("sell", 3, 150, 60)]);
    expect(lots.map((l) => l.open)).toEqual([0, 50]);
    expect(lots[0].sells[0]).toMatchObject({ amount: 100, usd: 40 });
    expect(lots[1].sells[0]).toMatchObject({ amount: 50, usd: 20 });
  });
  it("reports a sell that has no visible buy", () => {
    const { lots, unmatchedSells } = toLots([fill("sell", 1, 10, 5)]);
    expect(lots).toEqual([]);
    expect(unmatchedSells).toHaveLength(1);
  });
  it("never uses a later buy to explain an earlier sell", () => {
    const { lots, unmatchedSells } = toLots([fill("sell", 1, 10, 5), fill("buy", 2, 10, 5)]);
    expect(lots[0].open).toBe(10);
    expect(unmatchedSells[0].amount).toBe(10);
  });
  it("loses no tokens: every bought and sold amount is accounted for", () => {
    const fills = [fill("buy", 1, 70, 7), fill("sell", 2, 30, 9), fill("buy", 3, 50, 4), fill("sell", 4, 110, 9)];
    const { lots, unmatchedSells } = toLots(fills);
    const sold = lots.flatMap((l) => l.sells).reduce((s, x) => s + x.amount, 0);
    const open = lots.reduce((s, l) => s + l.open, 0);
    expect(sold + open).toBeCloseTo(120);
    expect(sold + unmatchedSells.reduce((s, x) => s + x.amount, 0)).toBeCloseTo(140);
  });
});
