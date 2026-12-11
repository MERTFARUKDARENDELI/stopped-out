import { describe, expect, it } from "vitest";
import { CoinGecko } from "../lib/coingecko.ts";

const KEY = "test-key-value";

function fake(responses: Response[]) {
  const urls: URL[] = [];
  const waits: number[] = [];
  const cg = new CoinGecko({
    apiKey: KEY,
    minGapMs: 0,
    sleep: async (ms) => void waits.push(ms),
    fetch: (async (u: URL) => {
      urls.push(u);
      return responses.shift() ?? new Response("no more responses", { status: 500 });
    }) as unknown as typeof fetch,
  });
  return { cg, urls, waits };
}
const page = (hash: string, next: string | null) =>
  Response.json({ data: [{ attributes: { tx_hash: hash } }], meta: { next_cursor: next } });

describe("CoinGecko client", () => {
  it("follows the cursor to the last page", async () => {
    const { cg, urls } = fake([page("a", "c2"), page("b", null)]);
    const r = await cg.walletTrades("W", { days: 30, now: 10_000_000 });
    expect(r.trades.map((t) => t.tx_hash)).toEqual(["a", "b"]);
    expect(r.complete).toBe(true);
    expect(urls[0].searchParams.has("cursor")).toBe(false);
    expect(urls[1].searchParams.get("cursor")).toBe("c2");
  });

  it("splits 90 days into windows that never overlap or pass 30 days", async () => {
    const { cg, urls } = fake([page("a", null), page("b", null), page("c", null)]);
    await cg.walletTrades("W", { days: 90, now: 10_000_000 });
    const w = urls.map((u) => [Number(u.searchParams.get("from")), Number(u.searchParams.get("to"))]);
    expect(w).toHaveLength(3);
    for (const [f, t] of w) expect(t - f).toBeLessThan(30 * 86_400);
    expect(w[0][0]).toBe(w[1][1] + 1);
    expect(w[1][0]).toBe(w[2][1] + 1);
  });

  it("says when the page limit cut the result short", async () => {
    const { cg } = fake([page("a", "more")]);
    const r = await cg.walletTrades("W", { days: 30, now: 10_000_000, maxPages: 1 });
    expect(r.complete).toBe(false);
  });

  it("waits as long as a 429 asks, then retries", async () => {
    const { cg, waits } = fake([
      new Response("slow", { status: 429, headers: { "retry-after": "7" } }),
      Response.json({ ok: 1 }),
    ]);
    await cg.get("/x");
    expect(waits).toContain(7000);
    expect(cg.calls).toBe(2);
  });

  it("lists a token's pools, biggest first", async () => {
    const cg = new CoinGecko({
      apiKey: "k", minGapMs: 0,
      fetch: (async () => Response.json({ data: [
        { attributes: { address: "small", reserve_in_usd: "5", volume_usd: { h24: "9" } } },
        { attributes: { address: "big", reserve_in_usd: "70", volume_usd: { h24: "1" } } },
        { attributes: { address: "unknown", reserve_in_usd: null } },
      ] })) as unknown as typeof fetch,
    });
    expect(await cg.pools("A")).toEqual(["big", "small", "unknown"]);
  });
  it("reads token names thirty at a time", async () => {
    const urls: string[] = [];
    const cg = new CoinGecko({
      apiKey: "k", minGapMs: 0, sleep: async () => {},
      fetch: (async (u: URL) => {
        urls.push(u.pathname);
        const mints = decodeURIComponent(u.pathname.split("/").at(-1)!).split(",");
        return Response.json({ data: mints.map((m) => ({ attributes: { address: m, symbol: `S${m}` } })) });
      }) as unknown as typeof fetch,
    });
    const r = await cg.tokenSymbols(Array.from({ length: 31 }, (_, i) => `m${i}`));
    expect(urls).toHaveLength(2);
    expect(r.get("m30")).toBe("Sm30");
  });
  it("stops at its call budget, so one odd wallet cannot eat the quota", async () => {
    let calls = 0;
    const cg = new CoinGecko({
      apiKey: "k", minGapMs: 0, sleep: async () => {}, maxCalls: 2,
      fetch: (async () => { calls++; return Response.json({}); }) as unknown as typeof fetch,
    });
    await cg.get("/a");
    await cg.get("/b");
    await expect(cg.get("/c")).rejects.toThrow("budget");
    expect(calls).toBe(2);
  });
  it("survives a connection that stays down for several tries", async () => {
    let tries = 0;
    const cg = new CoinGecko({
      apiKey: "k", minGapMs: 0, sleep: async () => {},
      fetch: (async () => {
        if (++tries <= 5) throw new TypeError("fetch failed");
        return Response.json({ ok: 1 });
      }) as unknown as typeof fetch,
    });
    expect(await cg.get("/ping")).toEqual({ ok: 1 });
  });
  it("does not retry a refusal and never shows the key or puts it in the URL", async () => {
    const { cg, urls } = fake([new Response(`bad key ${KEY}`, { status: 401 })]);
    const e = await cg.get("/x").catch((x: Error) => x);
    expect(String(e)).toContain("401");
    expect(String(e)).not.toContain(KEY);
    expect(String(urls[0])).not.toContain(KEY);
    expect(cg.calls).toBe(1);
  });
});

it("keeps one pace for every client that shares it", async () => {
  const waits: number[] = [];
  const pace = { next: 0 };
  const client = () =>
    new CoinGecko({
      apiKey: KEY, minGapMs: 1_000, pace, sleep: async (ms) => void waits.push(ms),
      fetch: (async () => Response.json({})) as unknown as typeof fetch,
    });
  await Promise.all([client().get("/a"), client().get("/b"), client().get("/c")]);
  expect(waits.map((w) => Math.round(w / 1_000))).toEqual([1, 2]);
});

describe("price", () => {
  const answer = (usd: string | null) => Response.json({ data: { attributes: { token_prices: { M: usd } } } });
  it("reads the dollar price", async () => {
    const { cg, urls } = fake([answer("0.5")]);
    expect(await cg.price("M")).toBe(0.5);
    expect(urls[0].pathname).toBe("/api/v3/onchain/simple/networks/solana/token_price/M");
  });
  it("is null, never zero, without one", async () => {
    expect(await fake([answer(null)]).cg.price("M")).toBeNull();
  });
});
