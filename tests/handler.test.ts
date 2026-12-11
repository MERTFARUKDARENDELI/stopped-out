import { describe, expect, it, vi } from "vitest";
import type { Position, Report } from "../lib/analyze.ts";
import { DAILY_LIMIT, VISITOR_LIMIT, handleAnalyze } from "../lib/handler.ts";
import { MemoryStore } from "../lib/store.ts";
import type { StreamEvent } from "../lib/stream.ts";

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
