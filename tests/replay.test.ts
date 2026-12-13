import { describe, expect, it } from "vitest";
import type { Candle } from "../lib/coingecko.ts";
import type { Lot } from "../lib/positions.ts";
import { HAIRCUT, confirmed, replay, type Market, type Print, type Rule } from "../lib/replay.ts";

const T0 = 1_800_000_000; // on a 5-minute boundary
const lot = (o: Partial<Lot> = {}): Lot => ({
  mint: "A", pool: "P", buyTx: "buy", boughtAt: T0 + 30, amount: 100, costUsd: 100, price: 1, sells: [], open: 100, ...o,
});
const sold = (time: number, usd: number, amount = 100) => ({ tx: `s${time}`, time, amount, usd });
const fixed = (pct: number): Rule => ({ kind: "fixed", pct });
const trailing = (pct: number): Rule => ({ kind: "trailing", pct });

/** A market built from prints, so candles and trades can never disagree. */
function market(prints: [number, number, string?, number?][], broken: Partial<Market> = {}): Market {
  const ps: Print[] = prints.map(([t, price, tx, usd], i) => ({ time: T0 + t, price, tx: tx ?? `t${i}`, ...(usd !== undefined && { usd }) }));
  const candles = (size: number, from: number, to: number): Candle[] => {
    const by = new Map<number, number[]>();
    for (const p of ps) {
      const b = Math.floor(p.time / size) * size;
      if (b + size > from && b <= to) by.set(b, [...(by.get(b) ?? []), p.price]);
    }
    return [...by].map(([b, v]) => [b, v[0], Math.max(...v), Math.min(...v), v.at(-1)!, 1]);
  };
  return {
    coarse: async (_p, _m, from, to) => ({ size: 300, candles: candles(300, from, to) }),
    minutes: async (_p, _m, from, to) => candles(60, from, to),
    trades: async (_p, _m, from, to) => ({ prints: ps.filter((p) => p.time >= from && p.time <= to), complete: true }),
    ...broken,
  };
}
const now = T0 + 10_000;
const net = (x: number) => x * (1 - HAIRCUT);

describe("a token that moved to another pool", () => {
  it("reads the trades of the pool it moved to", async () => {
    const asked: string[] = [];
    const m = market([[60, 1], [400, 0.5], [800, 0.1]]);
    const r = await replay(
      lot({ pools: ["P", "new"], open: 0, sells: [sold(T0 + 900, 10)] }), fixed(20),
      {
        ...m,
        coarse: async (p, ...a) => {
          const x = await m.coarse(p, ...a);
          return { ...x, pools: x.candles.map((c) => (c[0] < T0 + 300 ? p[0] : p[1])) };
        },
        trades: async (p, ...a) => (asked.push(p), m.trades(p, ...a)),
      },
      { now },
    );
    expect(r).toMatchObject({ result: "saved", triggeredAt: T0 + 400 });
    expect(asked).toEqual(["P", "new"].slice(-asked.length));
    expect(asked).toContain("new");
  });
});

describe("fixed stop", () => {
  it("is never touched while the price stays above it", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 95)] }), fixed(20), market([[60, 0.9], [400, 0.85]]), { now });
    expect(r.result).toBe("untouched");
    expect(r.deltaUsd).toBe(0);
  });
  it("saves money when the holder sold lower", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 30)] }), fixed(20), market([[60, 0.95], [400, 0.79], [405, 0.78], [800, 0.3]]), { now });
    expect(r).toMatchObject({ result: "saved", triggeredAt: T0 + 400, fillTx: "t2" });
    expect(r.fillUsd).toBeCloseTo(net(78));
    expect(r.deltaUsd).toBeCloseTo(net(78) - 30);
  });
  it("sells too early when the price came back", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 150)] }), fixed(20), market([[400, 0.79], [800, 1.5]]), { now });
    expect(r.result).toBe("too_early");
    expect(r.deltaUsd).toBeLessThan(0);
  });
  it("takes the worst price of the next 10 seconds, not the stop price", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 10)] }), fixed(20), market([[400, 0.8], [405, 0.6], [409, 0.7], [411, 0.2]]), { now });
    expect(r.fillUsd).toBeCloseTo(net(60));
  });
  it("says how many dollars traded in the 10 seconds the stop sells into", async () => {
    const m = market([[400, 0.8, "a", 30], [405, 0.6, "b", 20], [409, 0.7, "c", 10], [411, 0.2, "d", 999]]);
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 10)] }), fixed(20), m, { now });
    expect(r.windowUsd).toBe(60);
  });
  it("does not guess the traded dollars when a trade in those seconds has none", async () => {
    const m = market([[400, 0.8, "a", 30], [405, 0.6, "b"]]);
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 10)] }), fixed(20), m, { now });
    expect(r.windowUsd).toBeUndefined();
  });
  it("keeps the trigger price when nothing trades for 10 seconds, because a pool's price only moves with trades", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 10)] }), fixed(20), market([[400, 0.79], [460, 0.1]]), { now });
    expect(r.fillUsd).toBeCloseTo(net(79));
  });
  it("ignores prices from before the buy", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 95)] }), fixed(20), market([[5, 0.1], [60, 1], [400, 0.95]]), { now });
    expect(r.result).toBe("untouched");
  });
  it("sees a crash in the same minute as the buy", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 5)] }), fixed(20), market([[5, 1], [40, 0.5], [45, 0.4]]), { now });
    expect(r).toMatchObject({ result: "saved", triggeredAt: T0 + 40 });
  });
  it("ignores prices after the position was fully sold", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 300, 120)] }), fixed(20), market([[60, 1.1], [400, 0.1]]), { now });
    expect(r.result).toBe("untouched");
  });
  it("only replaces what was still held", async () => {
    const r = await replay(
      lot({ open: 0, sells: [sold(T0 + 200, 70, 50), sold(T0 + 900, 10, 50)] }),
      fixed(20), market([[100, 1.4], [400, 0.8]]), { now });
    expect(r.fillUsd).toBeCloseTo(net(40));
    expect(r.deltaUsd).toBeCloseTo(net(40) - 10);
    // The price of the trade it sells into, whatever part was left; and the $70 already taken.
    expect(r.fillPrice).toBe(0.8);
    expect(r.soldBeforeUsd).toBe(70);
    expect(r.soldBeforeUsd! + r.fillUsd! - 80).toBeCloseTo(r.deltaUsd);
  });
  it("values tokens still held at today's price", async () => {
    const r = await replay(lot(), fixed(20), market([[400, 0.8], [9000, 0.1]]), { now, priceNow: 0.1 });
    expect(r.deltaUsd).toBeCloseTo(net(80) - net(10));
  });
  it("cannot tell when tokens still held have no price", async () => {
    const r = await replay(lot(), fixed(20), market([[400, 0.8]]), { now });
    expect(r.result).toBe("unknown");
  });
  it("cannot tell when there are no candles", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 5)] }), fixed(20), market([]), { now });
    expect(r.result).toBe("unknown");
  });
  it("cannot tell when the trade list was cut short", async () => {
    const m = market([[400, 0.5]], { trades: async () => ({ prints: [], complete: false }) });
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 5)] }), fixed(20), m, { now });
    expect(r.result).toBe("unknown");
  });
  it("does not trust a candle low that no trade confirms", async () => {
    const m = market([[400, 0.5]], { trades: async () => ({ prints: [], complete: true }) });
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 95)] }), fixed(20), m, { now });
    expect(r.result).toBe("untouched");
  });
});

describe("trailing stop", () => {
  it("rises with the price", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 2000, 50)] }), trailing(20), market([[60, 1], [400, 2], [900, 1.59], [1500, 0.5]]), { now });
    expect(r).toMatchObject({ result: "saved", triggeredAt: T0 + 900 });
  });
  it("triggers inside one minute only in the order trades happened", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 190)] }), trailing(20), market([[360, 0.95], [370, 2], [380, 1.9]]), { now });
    expect(r.result).toBe("untouched");
  });
  it("starts at the buy price", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 20)] }), trailing(20), market([[5, 5], [400, 0.79], [800, 0.2]]), { now });
    expect(r).toMatchObject({ result: "saved", triggeredAt: T0 + 400 });
  });
});

describe("prices no other trade confirms", () => {
  it("does not let one broken price trigger a stop", async () => {
    const m = market([[360, 1], [365, 1.01], [370, 0.004], [375, 1.02], [380, 1]]);
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 100)] }), fixed(20), m, { now });
    expect(r.result).toBe("untouched");
  });
  it("does not let a broken price stand in for the fill", async () => {
    const m = market([[360, 0.79], [362, 0.004], [364, 0.78], [366, 0.77], [368, 0.77]]);
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 50)] }), fixed(20), m, { now });
    expect(r.fillUsd).toBeCloseTo(net(77));
  });
  it("still believes a real crash that stays down", async () => {
    const m = market([[360, 1], [365, 1], [370, 0.05], [375, 0.04], [380, 0.05]]);
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 900, 1)] }), fixed(20), m, { now });
    expect(r).toMatchObject({ result: "saved", triggeredAt: T0 + 370 });
  });
  it("drops a lone broken price using the minute's opening price", () => {
    const p = (price: number) => ({ time: T0, price, tx: "x" });
    expect(confirmed([p(0.004)], 1)).toEqual([]);
    expect(confirmed([p(0.9)], 1)).toHaveLength(1);
  });
  it("does not let a broken candle high lift a trailing stop", async () => {
    const good = market([[360, 1], [700, 0.95], [1000, 0.9]]);
    const m: Market = {
      ...good,
      coarse: async (a, b, f, t) => {
        const r = await good.coarse(a, b, f, t);
        return { ...r, candles: r.candles.map((c): Candle => (c[0] === T0 + 300 ? [c[0], 1, 50, 1, 1, 1] : c)) };
      },
    };
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 1200, 90)] }), trailing(40), m, { now });
    expect(r.result).toBe("untouched");
  });
  it("uses the price really paid when the quoted buy price makes no sense", async () => {
    const m = market([[400, 0.95], [420, 0.95]]);
    const r = await replay(lot({ price: 40, open: 0, sells: [sold(T0 + 900, 95)] }), fixed(20), m, { now });
    expect(r.result).toBe("untouched");
  });
});

describe("pools without candles", () => {
  const bare = (prints: [number, number][], o: Partial<Market> = {}) =>
    market(prints, { coarse: async () => ({ size: 300, candles: [] }), minutes: async () => [], ...o });
  it("reads the trades themselves when the hold was short", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 600, 40)] }), fixed(20), bare([[60, 1], [200, 0.79], [210, 0.78], [500, 0.5]]), { now });
    expect(r).toMatchObject({ result: "saved", triggeredAt: T0 + 200 });
  });
  it("says why it cannot tell when the hold was long", async () => {
    const r = await replay(lot({ open: 0, sells: [sold(T0 + 9000, 40)] }), fixed(20), bare([[60, 1]]), { now });
    expect(r).toMatchObject({ result: "unknown", why: "no_candles" });
  });
});
