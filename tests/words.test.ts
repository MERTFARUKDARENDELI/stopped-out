import { describe, expect, it } from "vitest";
import type { Summary } from "../lib/analyze.ts";
import { RESULT_NAME, openNowLine, price, readLines, signedUsd, stopSale, tradeError, verdict } from "../components/words.ts";

const s = (o: Partial<Summary>): Summary => ({ kind: "fixed", stop: 20, deltaUsd: 0, deltaAt2PctUsd: 0, saved: 0, tooEarly: 0, untouched: 0, unknown: 0, ...o });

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

  it("writes tiny prices without an exponent", () => {
    expect(price(1.234e-10)).toBe("$0.0000000001234");
    expect(price(0.004983913)).toBe("$0.004984");
    expect(price(9.002922311045553e-5)).toBe("$0.00009003");
    expect(price(12.5)).toBe("$12.50");
  });

  it("names money from earlier sales so the total adds up", () => {
    expect(stopSale({ soldBeforeUsd: 6.398381 }, 27.630810, "")).toBe(
      "You had already got $6.40 from selling part of it. The stop would have sold the rest for $27.63: $34.03 in all.",
    );
    expect(stopSale({ soldBeforeUsd: 0 }, 36.53, "")).toBe("It would have sold for $36.53.");
  });

  it("gives the trade limit its own words", () => {
    expect(tradeError("too_many")).toBe("You have tried 30 trades this hour. Try later.");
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

describe("how much traded when a stop sold", async () => {
  const { thinSale, thinCount } = await import("../components/words.ts");
  it("warns when a stop's sale is bigger than everything traded in its 10 seconds", () => {
    expect(thinSale({ fillUsd: 88.54, windowUsd: 40.12 })).toBe(
      "This sale ($88.54) is bigger than everything traded in those 10 seconds ($40.12), so it would likely have got less.",
    );
  });
  it("says nothing when the market was big enough, or when we do not know", () => {
    expect(thinSale({ fillUsd: 10, windowUsd: 400 })).toBeNull();
    expect(thinSale({ fillUsd: 10 })).toBeNull();
  });
  it("counts the stop sales that were bigger than their market", () => {
    const perStop = (...xs: { fillUsd?: number; windowUsd?: number }[]) => Object.fromEntries(xs.map((x, i) => [`k${i}`, x]));
    expect(thinCount([perStop({ fillUsd: 50, windowUsd: 10 }, { fillUsd: 5, windowUsd: 10 }), perStop({ fillUsd: 5, windowUsd: 900 }, {})])).toBe(
      "1 of 3 stop sales is bigger than everything traded in its 10 seconds, so its price is the least certain.",
    );
    expect(thinCount([perStop({ fillUsd: 5, windowUsd: 10 })])).toBe("Every stop sale is smaller than what traded in its 10 seconds.");
    expect(thinCount([perStop({ fillUsd: 5 })])).toBeNull();
  });
});

describe("what the 1% changes, and the study in one line", async () => {
  const { costlier, STOP_SALE_RULE, studyLine, sampleLine } = await import("../components/words.ts");
  it("dates the sample from its own record", () => {
    expect(sampleLine("2026-12-11T19:13:35.000Z")).toBe("Sample wallet: a real wallet recorded on 11 Dec 2026.");
    expect(sampleLine("2026-12-13T00:30:00.000Z")).toBe("Sample wallet: a real wallet recorded on 13 Dec 2026.");
  });
  it("gives the total if each sale had cost 2%", () => {
    expect(costlier(s({ deltaUsd: -8.69, deltaAt2PctUsd: -13.28 }))).toBe("−$13.28 if each sale cost 2%");
    expect(costlier(s({ deltaUsd: 32.5, deltaAt2PctUsd: 23.15 }))).toBe("+$23.15 if each sale cost 2%");
  });
  it("adds the total at 5% when there is one", () => {
    expect(costlier(s({ deltaUsd: -8.69, deltaAt2PctUsd: -13.28, deltaAt5PctUsd: -27 }))).toBe("−$13.28 if each sale cost 2%, −$27.00 at 5%");
  });
  it("says nothing when the 2% total is missing or the same", () => {
    expect(costlier({ ...s({}), deltaAt2PctUsd: undefined } as unknown as Summary)).toBeNull();
    expect(costlier(s({ deltaUsd: 0, deltaAt2PctUsd: 0 }))).toBeNull();
  });
  it("states how a stop's sale is priced", () => {
    expect(STOP_SALE_RULE).toBe("A stop's sale is priced at the worst trade of the next 10 seconds, minus 1% for costs.");
  });
  it("puts the study's main result in one sentence, as shares of wallets", () => {
    expect(studyLine({ wallets: 300, rules: [{ kind: "fixed", stop: 20, helpedPct: 45.67, hurt: 111 }] })).toBe(
      "In our study of 300 Solana wallets that made 5 to 200 buys in a month, a fixed −20% stop would have left 46% of them with more money and 37% with less.",
    );
  });
  it("says nothing without a finished study", () => {
    expect(studyLine(null)).toBeNull();
    expect(studyLine({ wallets: 300, rules: [{ kind: "fixed", stop: 20, helpedPct: null, hurt: 0 }] })).toBeNull();
  });
});
