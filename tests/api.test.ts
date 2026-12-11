import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/analyze/route.ts";
import { isWallet } from "../lib/address.ts";
import type { Position, Report } from "../lib/analyze.ts";
import { CoinGeckoError } from "../lib/coingecko.ts";
import { reportStream, type StreamEvent } from "../lib/stream.ts";

const read = async (body: ReadableStream | null): Promise<StreamEvent[]> =>
  (await new Response(body).text()).trim().split("\n").map((l) => JSON.parse(l));
const post = (body: unknown) =>
  POST(new Request("http://localhost/api/analyze", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));

afterEach(() => vi.unstubAllEnvs());

describe("isWallet", () => {
  it.each([
    ["HXE4XWynS1svvJV8bqNVVcoYq685fAH72Ne9F9Kwm7HF", true],
    ["11111111111111111111111111111111", true],
    ["", false],
    ["0x9642b23ed1e01df1092b92641051881a322f5d4e", false],
    ["HXE4XWynS1svvJV8bqNVVcoYq685fAH72Ne9F9Kwm7H0", false], // 0 is not base58
    ["zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", false], // longer than 32 bytes
    ["HXE4XWynS1svvJV8bqNVVcoYq685fAH72", false], // shorter than 32 bytes
    ["HXE4XWynS1svvJV8bqNVVcoYq685fAH72Ne9F9Kwm7HF/../x", false],
  ])("%s is %s", (address, valid) => expect(isWallet(address)).toBe(valid));
  it("refuses anything that is not text", () => expect(isWallet({ length: 44 })).toBe(false));
});

describe("reportStream", () => {
  const position = { mint: "A" } as Position;
  const report = { wallet: "W", positions: [position], summary: [] } as unknown as Report;

  it("sends the total, each position, then the report without repeating the positions", async () => {
    const events = await read(reportStream(async (on) => {
      on.total(1);
      on.position(position);
      return report;
    }));
    expect(events).toEqual([
      { type: "total", count: 1 },
      { type: "position", position },
      { type: "report", report: { wallet: "W", summary: [] } },
    ]);
  });
  it("tells a busy service apart from a failure and never repeats the error text", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const fail = (e: unknown) => read(reportStream(async () => { throw e; }));
    expect(await fail(new CoinGeckoError(429, "/secret-path", "slow down"))).toEqual([{ type: "error", error: "busy" }]);
    expect(await fail(new Error("secret"))).toEqual([{ type: "error", error: "failed" }]);
    quiet.mockRestore();
  });
  it("survives a reader who leaves early", async () => {
    let finish = () => {};
    const body = reportStream(async (on) => {
      await new Promise<void>((r) => (finish = r));
      on.position(position);
      return report;
    });
    await body.cancel();
    finish();
    await new Promise((r) => setTimeout(r));
  });
});

describe("POST /api/analyze", () => {
  it("streams the sample without any key", async () => {
    vi.stubEnv("COINGECKO_API_KEY", "");
    vi.stubEnv("HELIUS_API_KEY", "");
    const res = await post({ wallet: "sample" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const events = await read(res.body);
    const positions = events.filter((e) => e.type === "position");
    expect(events[0]).toEqual({ type: "total", count: positions.length });
    expect(positions.length).toBeGreaterThanOrEqual(10);
    for (const { position: p } of positions) {
      expect(Object.keys(p.perStop)).toHaveLength(10);
      expect(p.candles.length).toBeLessThanOrEqual(120);
      expect(p.buyTx).toBeTruthy();
    }
    expect(events.at(-1)).toMatchObject({ type: "report", report: { openNow: expect.any(Array), summary: expect.any(Array) } });
  });
  it.each([[{ wallet: "nope" }], [{}], ["not json"], ["null"]])("refuses %j", async (body) => {
    expect((await post(body)).status).toBe(400);
  });
  it("says so when the server has no keys", async () => {
    vi.stubEnv("COINGECKO_API_KEY", "");
    vi.stubEnv("HELIUS_API_KEY", "");
    const res = await post({ wallet: "HXE4XWynS1svvJV8bqNVVcoYq685fAH72Ne9F9Kwm7HF" });
    expect(res.status).toBe(503);
  });
});
