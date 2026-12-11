import { describe, expect, it, vi } from "vitest";
import { MemoryStore, RedisStore, withFallback } from "../lib/store.ts";

describe("MemoryStore", () => {
  it("forgets a value when its time is up", async () => {
    let now = 0;
    const s = new MemoryStore(() => now);
    await s.set("k", "v", 10);
    now = 9_999;
    expect(await s.get("k")).toBe("v");
    now = 10_000;
    expect(await s.get("k")).toBeNull();
  });
  it("counts hits inside a window, and the window does not slide", async () => {
    let now = 0;
    const s = new MemoryStore(() => now);
    expect(await s.hit("k", 10)).toBe(1);
    now = 9_000;
    expect(await s.hit("k", 10)).toBe(2);
    now = 10_000;
    expect(await s.hit("k", 10)).toBe(1);
  });
  it("adds more than one at a time", async () => {
    const s = new MemoryStore();
    await s.hit("k", 10, 5);
    expect(await s.hit("k", 10, 2)).toBe(7);
  });
  it("does not grow without end", async () => {
    let now = 0;
    const s = new MemoryStore(() => now);
    for (let i = 0; i < 5_000; i++) await s.hit(`k${i}`, 1);
    now = 2_000;
    for (let i = 0; i < 1_000; i++) await s.hit(`z${i}`, 1);
    expect(s.size).toBeLessThanOrEqual(2_000);
  });
});

describe("places", () => {
  it("lets in no more than the limit, and each one leaves only its own place", async () => {
    const s = new MemoryStore();
    expect(await s.enter("k", "a", 2, 10)).toBe(true);
    expect(await s.enter("k", "b", 2, 10)).toBe(true);
    expect(await s.enter("k", "c", 2, 10)).toBe(false);
    await s.leave("k", "c");
    await s.leave("k", "zzz");
    expect(await s.enter("k", "c", 2, 10)).toBe(false);
    await s.leave("k", "a");
    expect(await s.enter("k", "c", 2, 10)).toBe(true);
  });
  it("gives a place back when its own time is up, not before", async () => {
    let now = 0;
    const s = new MemoryStore(() => now);
    await s.enter("k", "a", 2, 10);
    now = 9_000;
    await s.enter("k", "b", 2, 10);
    now = 10_000;
    expect(await s.enter("k", "c", 2, 10)).toBe(true);
    expect(await s.enter("k", "d", 2, 10)).toBe(false);
  });
});

describe("RedisStore", () => {
  const setup = (reply: unknown, status = 200) => {
    const calls: { url: string; auth: string; body: unknown }[] = [];
    const store = new RedisStore({
      url: "https://db.example/", token: "TOKEN",
      fetch: (async (url: string, i: RequestInit) => {
        calls.push({ url, auth: new Headers(i.headers).get("authorization")!, body: JSON.parse(String(i.body)) });
        return Response.json(reply, { status });
      }) as unknown as typeof fetch,
    });
    return { store, calls };
  };
  it("reads, writes with a time limit, and counts", async () => {
    const a = setup([{ result: "v" }]);
    expect(await a.store.get("k")).toBe("v");
    expect(a.calls[0]).toEqual({ url: "https://db.example/pipeline", auth: "Bearer TOKEN", body: [["GET", "k"]] });

    const b = setup([{ result: "OK" }]);
    await b.store.set("k", "v", 60);
    expect(b.calls[0].body).toEqual([["SET", "k", "v", "EX", 60]]);

    const c = setup([{ result: 3 }, { result: 0 }]);
    expect(await c.store.hit("k", 60)).toBe(3);
    expect(c.calls[0].body).toEqual([["INCRBY", "k", 1], ["EXPIRE", "k", 60, "NX"]]);
  });
  it("fails on an error answer without showing the token", async () => {
    for (const s of [setup({ error: "bad TOKEN" }, 401), setup([{ error: "bad TOKEN" }])]) {
      const e = await s.store.get("k").catch((x: Error) => x);
      expect(e).toBeInstanceOf(Error);
      expect(String(e)).not.toContain("TOKEN");
    }
  });
});

describe("withFallback", () => {
  it("keeps counting in memory when the database is down", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = async () => { throw new Error("x"); };
    const down = { get: broken, set: broken, hit: broken, enter: broken, leave: broken };
    const s = withFallback(down, new MemoryStore());
    expect(await s.hit("k", 10)).toBe(1);
    expect(await s.hit("k", 10)).toBe(2);
    await s.set("a", "b", 10);
    expect(await s.get("a")).toBe("b");
    expect(await s.enter("p", "x", 1, 10)).toBe(true);
    expect(await s.enter("p", "y", 1, 10)).toBe(false);
    quiet.mockRestore();
  });
});

it("logs why the database failed, and never which key", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const main = new RedisStore({
    url: "https://db.example", token: "TOKEN",
    fetch: (async () => Response.json([{ error: "NOPERM no access to key visitor:abc" }])) as unknown as typeof fetch,
  });
  await withFallback(main, new MemoryStore()).hit("visitor:abc", 10);
  expect(log.mock.calls).toEqual([["store failed:", "Redis refused a command: NOPERM"]]);
  log.mockRestore();
});

describe("places in Redis", () => {
  const setup = (count: number) => {
    const sent: (string | number)[][][] = [];
    const store = new RedisStore({
      url: "https://db.example", token: "TOKEN", now: () => 1_000_000,
      fetch: (async (_: string, i: RequestInit) => {
        const commands = JSON.parse(String(i.body)) as (string | number)[][];
        sent.push(commands);
        return Response.json(commands.map(([c]) => ({ result: c === "ZCARD" ? count : 1 })));
      }) as unknown as typeof fetch,
    });
    return { store, sent };
  };
  it("clears old places, takes one and counts", async () => {
    const { store, sent } = setup(2);
    expect(await store.enter("k", "a", 2, 10)).toBe(true);
    expect(sent).toEqual([[["ZREMRANGEBYSCORE", "k", "-inf", 990_000], ["ZADD", "k", 1_000_000, "a"], ["ZCARD", "k"], ["EXPIRE", "k", 10]]]);
  });
  it("gives the place back when there are too many", async () => {
    const { store, sent } = setup(3);
    expect(await store.enter("k", "a", 2, 10)).toBe(false);
    expect(sent[1]).toEqual([["ZREM", "k", "a"]]);
  });
});
