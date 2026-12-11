import { describe, expect, it } from "vitest";
import type { Summary } from "../lib/analyze.ts";
import { RESULT_NAME, openNowLine, readLines, signedUsd, verdict } from "../components/words.ts";

const s = (o: Partial<Summary>): Summary => ({ kind: "fixed", stop: 20, deltaUsd: 0, saved: 0, tooEarly: 0, untouched: 0, unknown: 0, ...o });

describe("page words", () => {
  it("uses the agreed names", () => {
    expect(RESULT_NAME).toEqual({ saved: "Saved you", too_early: "Sold too early", untouched: "Never touched", unknown: "Can't tell" });
  });

  it("says what a stop cost", () => {
    expect(verdict(s({ deltaUsd: -214.2, saved: 3, tooEarly: 8, untouched: 11 }))).toBe(
      "A −20% stop would have cost you $214.20. It saved you 3 times and sold too early 8 times; the price never reached it 11 times.",
    );
  });

  it("says what a trailing stop saved, and what we can't tell", () => {
    expect(verdict(s({ kind: "trailing", stop: 10, deltaUsd: 57.4, saved: 1, unknown: 2 }))).toBe(
      "A trailing −10% stop would have saved you $57.40. It saved you once. We can't tell for 2 buys.",
    );
  });

  it("does not make up a result when nothing is known", () => {
    expect(verdict(s({ unknown: 4 }))).toBe("We can't tell what a −20% stop would have done to these buys.");
  });

  it("calls a tiny difference no difference", () => {
    expect(verdict(s({ deltaUsd: 0.001, untouched: 5 }))).toBe(
      "A −20% stop would have made no difference in dollars. It never sold anything; the price never reached it 5 times.",
    );
    expect(signedUsd(-0.004)).toBe("$0.00");
    expect(signedUsd(-3.2)).toBe("−$3.20");
  });

  it("lists the stops an open token has fallen through", () => {
    expect(openNowLine([])).toBe("None of the stops would have sold it yet.");
    expect(openNowLine([10])).toBe("A −10% stop would already have sold it.");
    expect(openNowLine([10, 15, 20])).toBe("A −10%, −15% or −20% stop would already have sold it.");
  });

  it("reads JSON lines split anywhere", async () => {
    const text = '{"type":"total","count":2}\n{"type":"error","error":"busy"}\n';
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        const bytes = new TextEncoder().encode(text);
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    });
    const got = [];
    for await (const e of readLines(body)) got.push(e);
    expect(got).toEqual([{ type: "total", count: 2 }, { type: "error", error: "busy" }]);
  });
});

describe("stop line and stop errors", async () => {
  const { stopLine, stopError } = await import("../components/words.ts");
  const candles = [
    [0, 1, 1.2, 0.9, 1.1],
    [300, 1.1, 1.5, 1.0, 1.4],
    [600, 1.4, 1.4, 1.1, 1.2],
  ];
  it("keeps a fixed stop flat", () => {
    expect(stopLine(candles, 1, "fixed", 20).map((x) => +x.toFixed(6))).toEqual([0.8, 0.8, 0.8]);
  });
  it("moves a trailing stop up with the high so far, never down", () => {
    expect(stopLine(candles, 1, "trailing", 20).map((x) => +x.toFixed(6))).toEqual([0.8, 0.96, 1.2]);
  });
  it("says nothing when the visitor closed the wallet", () => {
    expect(stopError("cancelled")).toBeNull();
    expect(stopError("unsure")).toContain("before trying again");
  });
});
