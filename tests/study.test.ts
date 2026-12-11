import { describe, expect, it } from "vitest";
import type { Position } from "../lib/analyze.ts";
import type { RawTx } from "../lib/solana.ts";
import { buyersIn, pickSome, seeded, summarize, type StudyWallet } from "../lib/study.ts";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

describe("seeded", () => {
  const take = (seed: string) => Array.from({ length: 5 }, seeded(seed));
  it("gives the same numbers for the same seed", () => expect(take("a")).toEqual(take("a")));
  it("gives others for another seed", () => expect(take("a")).not.toEqual(take("b")));
  it("stays between 0 and 1 and spreads out", () => {
    const next = seeded("x");
    const xs = Array.from({ length: 10_000 }, next);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(xs.filter((x) => x < 0.25).length / 10_000).toBeCloseTo(0.25, 1);
  });
});

describe("pickSome", () => {
  const items = [1, 2, 3, 4, 5, 6, 7, 8];
  it("picks without repeats and leaves the list alone", () => {
    const got = pickSome(items, 5, seeded("a"));
    expect(new Set(got).size).toBe(5);
    expect(got.every((x) => items.includes(x))).toBe(true);
    expect(items).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it("gives everything when there is less than asked", () => expect(pickSome(items, 20, seeded("a")).sort()).toEqual(items));
  it("favours no item", () => {
    const next = seeded("fair");
    const seen = new Map<number, number>();
    for (let i = 0; i < 8_000; i++) for (const x of pickSome(items, 2, next)) seen.set(x, (seen.get(x) ?? 0) + 1);
    for (const n of seen.values()) expect(Math.abs(n / 2_000 - 1)).toBeLessThan(0.1);
  });
});

describe("buyersIn", () => {
  const tx = (o: { payer?: string; sol?: number; tokens?: [string, string, number][]; err?: unknown }): RawTx => {
    const payer = o.payer ?? "W";
    const at = (after: boolean) =>
      (o.tokens ?? []).map(([owner, mint, change], i) => ({
        accountIndex: i + 1, mint, owner, uiTokenAmount: { amount: String(1_000_000 + (after ? change : 0)), decimals: 0 },
      }));
    const n = 1 + (o.tokens?.length ?? 0);
    const pre = Array<number>(n).fill(5e9);
    return {
      blockTime: 1,
      transaction: { signatures: ["s"], message: { accountKeys: [{ pubkey: payer }, ...Array(n - 1).fill({ pubkey: "acc" })] } },
      meta: { err: o.err ?? null, preBalances: pre, postBalances: pre.map((x, i) => (i ? x : x + (o.sol ?? 0) * 1e9)), preTokenBalances: at(false), postTokenBalances: at(true) },
    };
  };
  it.each([
    ["paid SOL", tx({ sol: -1, tokens: [["W", "A", 5]] }), ["W"]],
    ["paid dollars", tx({ sol: -0.001, tokens: [["W", "A", 5], ["W", USDC, -5]] }), ["W"]],
    ["sold", tx({ sol: 1, tokens: [["W", "A", -5]] }), []],
    ["only bought dollars", tx({ sol: -1, tokens: [["W", USDC, 5]] }), []],
    ["got an airdrop and paid only the account rent", tx({ sol: -0.00205, tokens: [["W", "A", 5]] }), []],
    ["swapped one token for another", tx({ sol: -0.001, tokens: [["W", "A", 5], ["W", "B", -5]] }), []],
    ["failed", tx({ sol: -1, tokens: [["W", "A", 5]], err: { x: 1 } }), []],
    ["paid for somebody else", tx({ sol: -1, tokens: [["other", "A", 5]] }), []],
  ])("a wallet that %s", (_what, t, want) => expect(buyersIn([t])).toEqual(want));
  it("lists each wallet once", () => {
    const t = tx({ sol: -1, tokens: [["W", "A", 5]] });
    expect(buyersIn([t, t])).toEqual(["W"]);
  });
});

describe("summarize", () => {
  const buy = (deltaUsd: number, result: string, o: { costUsd?: number; mint?: string } = {}) => {
    const r = { result, deltaUsd };
    const names = ["fixed", "trailing"].flatMap((k) => [10, 15, 20, 30, 40].map((s) => `${k}-${s}`));
    return { mint: o.mint ?? "A", costUsd: o.costUsd ?? 100, perStop: Object.fromEntries(names.map((n) => [n, r])) } as unknown as Position;
  };
  const used = (...positions: Position[]): StudyWallet => ({ status: "used", positions, sellErrors: [{ tx: "a", pct: 1 }, { tx: "b", pct: -3 }], chain: { read: 5, matched: 4, corrected: 1 } });
  const wallets: StudyWallet[] = [
    used(buy(30, "saved"), buy(-10, "too_early", { mint: "B" })), // +20 of 200: helped, +10%
    used(buy(-40, "too_early"), buy(0, "untouched")), // hurt, -20%
    used(buy(0, "untouched")), // same, 0%
    used(buy(5, "saved", { costUsd: 50 }), buy(0, "unknown", { costUsd: 1e6 })), // helped, +10% of the known part
    used(buy(0, "unknown")), // cannot tell
    { status: "few" }, { status: "few" }, { status: "bot" }, { status: "thin" }, { status: "failed" },
  ];
  const s = summarize(wallets);
  const f20 = s.rules.find((r) => r.kind === "fixed" && r.stop === 20)!;

  it("counts every wallet that was looked at", () => {
    expect(s).toMatchObject({ screened: 10, few: 2, bot: 1, thin: 1, failed: 1, wallets: 5, buys: 8, tokens: 2 });
    expect(s.rules).toHaveLength(10);
  });
  it("counts wallets helped, hurt and unchanged, leaving out the ones it cannot tell", () => {
    expect(f20).toMatchObject({ helped: 2, hurt: 1, same: 1, cannotTell: 1 });
  });
  it("counts buys", () => expect(f20.buys).toEqual({ saved: 2, tooEarly: 2, untouched: 2, unknown: 2 }));
  it("gives the middle change, so one big wallet cannot decide it", () => expect(f20.medianChangePct).toBeCloseTo(5));
  it("gives the range the true share of helped wallets is likely in", () => {
    // Wilson score interval, 2 of 4.
    expect(f20.helpedPct).toBeCloseTo(50);
    expect(f20.helpedLow).toBeCloseTo(15.0, 0);
    expect(f20.helpedHigh).toBeCloseTo(85.0, 0);
  });
  it("never contains a wallet address or a transaction", () => {
    expect(JSON.stringify(s)).not.toMatch(/"(wallet|buyTx|mint)"/);
  });
  it("adds up how often Solana and our guesses agreed", () => {
    expect(s.chain).toEqual({ read: 25, matched: 20, corrected: 5 });
    expect(s.sells).toMatchObject({ count: 10, medianPct: -1 });
  });
  it("survives an empty study", () => expect(summarize([]).rules[0]).toMatchObject({ helped: 0, helpedPct: null, medianChangePct: null }));
});
