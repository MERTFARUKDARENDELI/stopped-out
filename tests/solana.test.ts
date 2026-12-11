import { describe, expect, it } from "vitest";
import type { ApiTrade } from "../lib/coingecko.ts";
import { SolanaRpc, chainFills, readTx, type ChainTx } from "../lib/solana.ts";

const W = "wallet";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

type Bal = { i: number; mint: string; owner?: string; amount: string; decimals?: number };
const bal = (b: Bal) => ({
  accountIndex: b.i, mint: b.mint, owner: b.owner ?? W,
  uiTokenAmount: { amount: b.amount, decimals: b.decimals ?? 6, uiAmountString: "" },
});
function raw(o: { pre: number[]; post: number[]; preT?: Bal[]; postT?: Bal[]; err?: unknown }) {
  return {
    blockTime: 1000,
    version: 1,
    transaction: { signatures: ["sig"], message: { accountKeys: [W, "a1", "a2"].map((pubkey) => ({ pubkey })) } },
    meta: {
      err: o.err ?? null, fee: 5000, preBalances: o.pre, postBalances: o.post,
      preTokenBalances: (o.preT ?? []).map(bal), postTokenBalances: (o.postT ?? []).map(bal),
    },
  };
}
const row = (from: string, to: string, usd: number, px: [number, number] = [1, 1]): ApiTrade => ({
  pool_address: "P", block_timestamp: "2026-12-01T00:00:00Z", tx_hash: "sig", tx_from_address: W,
  from_token_address: from, to_token_address: to, from_token_amount: "1", to_token_amount: "1",
  price_from_in_usd: String(px[0]), price_to_in_usd: String(px[1]), volume_in_usd: String(usd), is_anomalous: false,
});
const tx = (sol: number, tokens: Record<string, number>): ChainTx => ({ sig: "sig", time: 1000, sol, tokens });

describe("readTx", () => {
  it("reads what the wallet gained and paid", () => {
    const t = readTx(raw({ pre: [2e9, 0, 0], post: [1e9, 0, 0], postT: [{ i: 1, mint: "A", amount: "5000000" }] }), W);
    expect(t).toMatchObject({ sig: "sig", time: 1000, sol: -1, tokens: { A: 5 } });
  });
  it("does not count account rent as part of the price", () => {
    const t = readTx(raw({ pre: [2e9, 0, 0], post: [997_960_720, 2_039_280, 0], postT: [{ i: 1, mint: "A", amount: "5000000" }] }), W);
    expect(t!.sol).toBeCloseTo(-1, 9);
  });
  it("counts wrapped SOL once, as SOL", () => {
    const t = readTx(raw({
      pre: [1e9, 502_039_280, 0], post: [1e9, 2_039_280, 0],
      preT: [{ i: 1, mint: WSOL, amount: "500000000", decimals: 9 }],
      postT: [{ i: 1, mint: WSOL, amount: "0", decimals: 9 }],
    }), W);
    expect(t!.sol).toBeCloseTo(-0.5, 9);
    expect(t!.tokens).toEqual({});
  });
  it("ignores balances of other owners and of tokens that only passed through", () => {
    const t = readTx(raw({
      pre: [1e9, 0, 0], post: [1e9, 0, 0],
      preT: [{ i: 1, mint: "A", amount: "7" }, { i: 2, mint: "B", owner: "someone", amount: "0" }],
      postT: [{ i: 1, mint: "A", amount: "7" }, { i: 2, mint: "B", owner: "someone", amount: "9" }],
    }), W);
    expect(t!.tokens).toEqual({});
  });
  it("returns nothing for a failed transaction", () => {
    expect(readTx(raw({ pre: [1, 0, 0], post: [1, 0, 0], err: { x: 1 } }), W)).toBeNull();
  });
});

describe("chainFills", () => {
  it("prices a buy by the cash that left the wallet", () => {
    const { fills } = chainFills(tx(-1, { A: 100 }), [row(WSOL, "A", 55, [60, 0.55])], 60);
    expect(fills).toEqual([expect.objectContaining({ side: "buy", mint: "A", amount: 100, usd: 60, price: 0.55, pool: "P" })]);
  });
  it("prices a sell by the cash that came in", () => {
    const { fills } = chainFills(tx(-0.001, { A: -100, [USDC]: 40 }), [row("A", USDC, 41)], 60);
    expect(fills[0]).toMatchObject({ side: "sell", amount: 100 });
    expect(fills[0].usd).toBeCloseTo(39.94);
  });
  it("drops a route token the wallet never kept", () => {
    const { fills } = chainFills(tx(-1, { A: 100 }), [row(WSOL, "cbBTC", 60, [60, 4e4])], 60);
    expect(fills.map((f) => f.mint)).toEqual(["A"]);
  });
  it("uses CoinGecko's value when one token is swapped for another", () => {
    const { fills } = chainFills(tx(0, { A: -10, B: 20 }), [row("A", "B", 50, [5, 2.5])], 60);
    expect(fills.map((f) => [f.side, f.mint, f.usd])).toEqual([["sell", "A", 50], ["buy", "B", 50]]);
  });
  it("reports a token that arrived without a price", () => {
    const { fills, unpriced } = chainFills(tx(0, { A: 10 }), [], 60);
    expect(fills).toEqual([]);
    expect(unpriced).toEqual(["A"]);
  });
});

describe("SolanaRpc", () => {
  const setup = (responses: Response[]) => {
    const bodies: { params: [string, { maxSupportedTransactionVersion: number }] }[] = [];
    const rpc = new SolanaRpc({
      url: "https://rpc.example/?api-key=SECRET", minGapMs: 0, sleep: async () => {},
      fetch: (async (_u: string, i: RequestInit) => {
        bodies.push(JSON.parse(String(i.body)));
        return responses.shift()!;
      }) as unknown as typeof fetch,
    });
    return { rpc, bodies };
  };
  it("asks for version 1 transactions", async () => {
    const { rpc, bodies } = setup([Response.json({ result: null })]);
    await rpc.transaction("s");
    expect(bodies[0].params[1].maxSupportedTransactionVersion).toBe(1);
  });
  it("retries when rate limited", async () => {
    const { rpc } = setup([new Response("", { status: 429 }), Response.json({ result: { ok: 1 } })]);
    expect(await rpc.transaction("s")).toEqual({ ok: 1 });
  });
  it("never shows the key in an error", async () => {
    const { rpc } = setup([new Response("bad SECRET", { status: 401 })]);
    const e = await rpc.transaction("s").catch((x: Error) => x);
    expect(String(e)).toContain("401");
    expect(String(e)).not.toContain("SECRET");
  });
});

describe("block", () => {
  it("gives a block's transactions in the shape readTx expects", async () => {
    const meta = { err: null, preBalances: [], postBalances: [] };
    const rpc = new SolanaRpc({
      url: "https://rpc.example", minGapMs: 0,
      fetch: (async () => Response.json({
        result: { blockTime: 7, transactions: [{ transaction: { signatures: ["s"], accountKeys: [{ pubkey: W }] }, meta }] },
      })) as unknown as typeof fetch,
    });
    expect(await rpc.block(1)).toEqual([
      { blockTime: 7, transaction: { signatures: ["s"], message: { accountKeys: [{ pubkey: W }] } }, meta },
    ]);
  });
});

describe("tokenBalances", () => {
  it("adds up every account of both token programs", async () => {
    const acc = (mint: string, n: number) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { uiAmountString: String(n) } } } } } });
    const replies = [[acc("A", 2), acc("A", 3), acc("B", 0)], [acc("C", 7)]];
    const programs: string[] = [];
    const rpc = new SolanaRpc({
      url: "https://rpc.example", minGapMs: 0, sleep: async () => {},
      fetch: (async (_u: string, i: RequestInit) => {
        const b = JSON.parse(String(i.body));
        expect(b.method).toBe("getTokenAccountsByOwner");
        programs.push(b.params[1].programId);
        return Response.json({ result: { value: replies.shift() } });
      }) as unknown as typeof fetch,
    });
    expect([...(await rpc.tokenBalances(W))]).toEqual([["A", 5], ["C", 7]]);
    expect(new Set(programs).size).toBe(2);
  });
});

it("keeps one pace for every client that shares it", async () => {
  const waits: number[] = [];
  const pace = { next: 0 };
  const client = () =>
    new SolanaRpc({
      url: "http://x", minGapMs: 1_000, pace, sleep: async (ms) => void waits.push(ms),
      fetch: (async () => Response.json({ result: 1 })) as unknown as typeof fetch,
    });
  await Promise.all([client().slot(), client().slot(), client().slot()]);
  expect(waits.map((w) => Math.round(w / 1_000))).toEqual([1, 2]);
});

describe("balanceOf", () => {
  const rpc = (value: unknown[]) =>
    new SolanaRpc({ url: "http://x", minGapMs: 0, fetch: (async () => Response.json({ result: { value } })) as unknown as typeof fetch });
  const account = (amount: string) => ({ account: { data: { parsed: { info: { mint: "M", tokenAmount: { amount, decimals: 6, uiAmountString: "0" } } } } } });
  it("takes the biggest account, exactly", async () => {
    expect(await rpc([account("5"), account("9007199254740993")]).balanceOf("W", "M")).toEqual({ units: BigInt("9007199254740993"), decimals: 6 });
  });
  it("is zero without an account", async () => {
    expect(await rpc([]).balanceOf("W", "M")).toEqual({ units: BigInt(0), decimals: 0 });
  });
});
