import { describe, expect, it, vi } from "vitest";
import type { Position, Report } from "../lib/analyze.ts";
import { AT_ONCE, AT_ONCE_EACH, DAILY_CALLS, DAILY_LIMIT, TRADE_VISITOR_LIMIT, VISITOR_LIMIT, handleAnalyze, handleTrade, pickSampleTrade } from "../lib/handler.ts";
import { MemoryStore } from "../lib/store.ts";
import type { StreamEvent } from "../lib/stream.ts";
import { TradeError, type TriedTrade } from "../lib/trade.ts";

const W1 = "HXE4XWynS1svvJV8bqNVVcoYq685fAH72Ne9F9Kwm7HF";
const addresses = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".split("").map((c) => W1.slice(0, -1) + c);
const position = { mint: "A" } as Position;
const makeReport = (wallet: string, excluded: Report["excluded"] = []) =>
  ({ wallet, positions: [position], summary: [], openNow: [], excluded }) as unknown as Report;

function setup(o: { excluded?: Report["excluded"]; fails?: boolean } = {}) {
  const store = new MemoryStore();
  const ran: string[] = [];
  const ask = async (wallet: string, ip = "1.1.1.1") => {
    const res = await handleAnalyze(
      new Request("http://localhost/api/analyze", { method: "POST", body: JSON.stringify({ wallet }), headers: { "x-real-ip": ip } }),
      {
        store,
        run: async (w, on) => {
          ran.push(w);
          if (o.fails) throw new Error("x");
          on.total(1);
          on.position(position);
          return makeReport(w, o.excluded);
        },
      },
    );
    const text = await res.text();
    const events = res.ok ? text.trim().split("\n").map((l): StreamEvent => JSON.parse(l)) : [];
    return { status: res.status, events, body: text, headers: res.headers };
  };
  return { ask, ran, store };
}

describe("cache", () => {
  it("answers the same wallet again without new API calls", async () => {
    const { ask, ran } = setup();
    const a = await ask(W1);
    const b = await ask(W1, "2.2.2.2");
    expect(ran).toEqual([W1]);
    expect(b.events).toEqual(a.events);
  });
  it.each(["no_data", "unreadable"])("does not keep an analysis with gaps (%s)", async (reason) => {
    const { ask, ran } = setup({ excluded: [{ reason, count: 2 }] });
    await ask(W1);
    await ask(W1);
    expect(ran).toHaveLength(2);
  });
  it("does not keep a failure", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ask, ran } = setup({ fails: true });
    expect((await ask(W1)).events).toEqual([{ type: "error", error: "failed" }]);
    await ask(W1);
    expect(ran).toHaveLength(2);
    quiet.mockRestore();
  });
  it("ignores a broken entry", async () => {
    const { ask, ran, store } = setup();
    await ask(W1);
    for (const key of store.keys()) if (key.startsWith("report:")) await store.set(key, "{oops", 60);
    await ask(W1);
    expect(ran).toHaveLength(2);
  });
});

describe("limits", () => {
  it("stops one visitor without stopping the others", async () => {
    const { ask } = setup();
    for (let i = 0; i < VISITOR_LIMIT; i++) expect((await ask(addresses[i])).status).toBe(200);
    const no = await ask(addresses[VISITOR_LIMIT]);
    expect(no.status).toBe(429);
    expect(JSON.parse(no.body)).toEqual({ error: "too_many" });
    expect(Number(no.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await ask(addresses[VISITOR_LIMIT], "2.2.2.2")).status).toBe(200);
  });
  it("does not count answers from the cache or the sample", async () => {
    const { ask } = setup();
    for (let i = 0; i < VISITOR_LIMIT * 2; i++) {
      expect((await ask(W1)).status).toBe(200);
      expect((await ask("sample")).status).toBe(200);
    }
  });
  it("stops everyone at the daily limit, but the cache still answers", async () => {
    const { ask, store } = setup();
    const clearReports = () => {
      for (const key of store.keys()) if (key.startsWith("report:")) store.delete(key);
    };
    for (let i = 0; i < DAILY_LIMIT; i++) {
      // Every request a different visitor and, through a cleared cache, a new analysis.
      const r = await ask(addresses[i % 40], `9.9.${i % 250}.${Math.floor(i / 250)}`);
      expect(r.status).toBe(200);
      if (i % 40 === 39 && i < DAILY_LIMIT - 1) clearReports();
    }
    const last = addresses[(DAILY_LIMIT - 1) % 40];
    expect((await ask(last, "8.8.8.8")).status).toBe(200);
    const no = await ask(addresses[48], "8.8.8.9");
    expect(no.status).toBe(429);
    expect(JSON.parse(no.body)).toEqual({ error: "daily_limit" });
  });
  it("does not store a visitor's address", async () => {
    const { ask, store } = setup();
    await ask(W1, "203.0.113.77");
    expect([...store.keys()].join()).not.toContain("203.0.113.77");
  });
});

describe("many at once", () => {
  /** Analyses that go on until they are told to stop. */
  function slow() {
    const store = new MemoryStore();
    const open: (() => void)[] = [];
    let fail = false;
    const ask = (wallet: string, ip: string) =>
      handleAnalyze(
        new Request("http://localhost/api/analyze", { method: "POST", body: JSON.stringify({ wallet }), headers: { "x-real-ip": ip } }),
        {
          store,
          run: async (w) => {
            await new Promise<void>((done) => open.push(done));
            if (fail) throw new Error("x");
            return makeReport(w);
          },
        },
      );
    return { store, open, ask, failing: () => (fail = true) };
  }

  it("refuses more than it can finish in time, and says when to come back", async () => {
    const { ask, store } = slow();
    for (let i = 0; i < AT_ONCE; i++) expect((await ask(addresses[i], `1.1.1.${i}`)).status).toBe(200);
    const no = await ask(addresses[30], "2.2.2.2");
    expect(no.status).toBe(503);
    expect(await no.json()).toEqual({ error: "busy" });
    expect(Number(no.headers.get("retry-after"))).toBeGreaterThan(0);
    // A refusal costs the visitor nothing, and the sample never waits.
    expect(store.keys().filter((k) => k.startsWith("analyze:visitor:"))).toHaveLength(AT_ONCE);
    expect((await ask("sample", "2.2.2.2")).status).toBe(200);
  });
  it.each([false, true])("makes room when one ends (failed: %s)", async (failed) => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ask, open, failing } = slow();
    if (failed) failing();
    const first = await ask(addresses[0], "1.1.1.0");
    for (let i = 1; i < AT_ONCE; i++) await ask(addresses[i], `1.1.1.${i}`);
    for (let i = 0; i < 3; i++) expect((await ask(addresses[30], "2.2.2.2")).status).toBe(503);
    open[0]();
    await first.text();
    expect((await ask(addresses[30], "2.2.2.2")).status).toBe(200);
    expect((await ask(addresses[31], "3.3.3.3")).status).toBe(503);
    quiet.mockRestore();
  });
  it("does not let one visitor take every place", async () => {
    const { ask } = slow();
    for (let i = 0; i < AT_ONCE_EACH; i++) expect((await ask(addresses[i], "1.1.1.1")).status).toBe(200);
    expect((await ask(addresses[30], "1.1.1.1")).status).toBe(503);
    expect((await ask(addresses[30], "2.2.2.2")).status).toBe(200);
  });
  it("makes room when a visitor is over the limit", async () => {
    const { ask, open } = slow();
    for (let i = 0; i < VISITOR_LIMIT; i++) {
      const r = await ask(addresses[i], "1.1.1.1");
      open[i]();
      await r.text();
    }
    for (let i = 0; i < AT_ONCE * 2; i++) expect((await ask(addresses[40], "1.1.1.1")).status).toBe(429);
    expect((await ask(addresses[40], "2.2.2.2")).status).toBe(200);
  });
});

describe("one trade", () => {
  const MINT = "38LpejtCWvS7vcVaZThmhewdTSfaxVuJNgDFf75spump";
  const now = Math.floor(Date.now() / 1000);
  const good = { mint: MINT, boughtAt: now - 7_200, usd: 100 };
  function setup(o: { fails?: Error } = {}) {
    const store = new MemoryStore();
    const ran: unknown[] = [];
    const ask = async (body: unknown, ip = "1.1.1.1") => {
      const res = await handleTrade(
        new Request("http://localhost/api/trade", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "x-real-ip": ip } }),
        {
          store,
          run: async (t) => {
            ran.push(t);
            if (o.fails) throw o.fails;
            return { symbol: "X", mint: t.mint } as TriedTrade;
          },
        },
      );
      return { status: res.status, body: await res.json() };
    };
    return { ask, ran, store };
  }

  it("answers, and answers again from the cache", async () => {
    const { ask, ran } = setup();
    const a = await ask(good);
    expect(a).toEqual({ status: 200, body: { trade: { symbol: "X", mint: MINT } } });
    expect(await ask({ ...good, junk: "x" })).toEqual(a);
    expect(ran).toEqual([good]);
  });
  it.each([
    ["not json", "mint"],
    [{ ...good, mint: "nope" }, "mint"],
    [{ ...good, mint: "So11111111111111111111111111111111111111112" }, "mint"],
    [{ ...good, boughtAt: "yesterday" }, "boughtAt"],
    [{ ...good, boughtAt: now + 60 }, "boughtAt"],
    [{ ...good, boughtAt: now - 91 * 86_400 }, "boughtAt"],
    [{ ...good, boughtAt: good.boughtAt + 0.5 }, "boughtAt"],
    [{ ...good, soldAt: good.boughtAt }, "soldAt"],
    [{ ...good, soldAt: now + 60 }, "soldAt"],
    [{ ...good, usd: 0 }, "usd"],
    [{ ...good, usd: 1e9 }, "usd"],
    [{ ...good, usd: "100" }, "usd"],
  ])("refuses %j", async (body, field) => {
    const { ask, ran } = setup();
    expect(await ask(body)).toEqual({ status: 400, body: { error: "bad_trade", field } });
    expect(ran).toEqual([]);
  });
  it.each([
    [new TradeError("no_pool"), 404, "no_pool"],
    [new TradeError("no_price_then"), 404, "no_price_then"],
    [new Error("secret"), 502, "failed"],
  ])("explains %s without keeping it", async (fails, status, error) => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ask, ran } = setup({ fails });
    expect(await ask(good)).toEqual({ status, body: { error } });
    await ask(good);
    expect(ran).toHaveLength(2);
    quiet.mockRestore();
  });
  it("has its own limit for each visitor", async () => {
    const { ask } = setup();
    for (let i = 0; i < TRADE_VISITOR_LIMIT; i++) expect((await ask({ ...good, usd: i + 1 })).status).toBe(200);
    expect(await ask({ ...good, usd: 999 })).toEqual({ status: 429, body: { error: "too_many" } });
    expect((await ask({ ...good, usd: 999 }, "2.2.2.2")).status).toBe(200);
  });
  it("picks the sample trade by a rule, so a new sample needs no code change", () => {
    const buy = (symbol: string, status: Position["status"], costUsd: number, results: string[]) =>
      ({ symbol, status, costUsd, perStop: Object.fromEntries(results.map((result, i) => [`k${i}`, { result }])) }) as unknown as Position;
    const picked = pickSampleTrade([
      buy("OPEN", "open", 5, ["saved", "too_early", "untouched"]),
      buy("PLAIN", "sold", 10, ["untouched", "untouched"]),
      buy("BIG", "sold", 90, ["saved", "too_early", "untouched"]),
      buy("SMALL", "sold", 20, ["saved", "too_early", "untouched"]),
    ]);
    expect(picked?.symbol).toBe("SMALL");
    expect(pickSampleTrade([buy("OPEN", "open", 5, ["saved"])])).toBeUndefined();
  });
  it("shows a recorded trade without keys", async () => {
    const post = (body: unknown) => handleTrade(new Request("http://localhost/api/trade", { method: "POST", body: JSON.stringify(body) }), { store: new MemoryStore(), run: null });
    const { trade } = await (await post({ mint: "sample" })).json();
    expect(Object.keys(trade.perStop)).toHaveLength(10);
    expect(trade.entryTx).toBeTruthy();
    expect(trade).not.toHaveProperty("buyTx");
    expect((await post(good)).status).toBe(503);
  });
});

describe("daily call budget", () => {
  const trade = { mint: "38LpejtCWvS7vcVaZThmhewdTSfaxVuJNgDFf75spump", boughtAt: Math.floor(Date.now() / 1000) - 7_200, usd: 100 };
  const send = (body: unknown) => new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) });
  const trying = (store: MemoryStore, usd: number, spend: number, fails = false) =>
    handleTrade(send({ ...trade, usd }), {
      store,
      run: async (_t, spent) => {
        await spent(spend);
        if (fails) throw new TradeError("no_pool");
        return { mint: "X" } as TriedTrade;
      },
    });
  const analyzing = (store: MemoryStore) =>
    handleAnalyze(send({ wallet: W1 }), { store, run: async (w, _on, spent) => (await spent(1), makeReport(w)) });

  it("is shared by both endpoints, and failed work counts too", async () => {
    const store = new MemoryStore();
    expect((await trying(store, 1, DAILY_CALLS - 1, true)).status).toBe(404);
    expect((await trying(store, 2, 1)).status).toBe(200);
    const no = await trying(store, 3, 1);
    expect(no.status).toBe(429);
    expect(await no.json()).toEqual({ error: "daily_limit" });
    expect((await analyzing(store)).status).toBe(429);
    expect((await trying(store, 2, 1)).status).toBe(200); // from the cache
  });
});
