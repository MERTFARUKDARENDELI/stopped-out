import type { Position } from "../lib/analyze.ts";
import { KIND_NAME, price, stopLine, type Kind } from "./words.ts";

const W = 600;
const H = 160;
const PAD = { top: 10, right: 8, bottom: 18, left: 8 };

/**
 * A small price chart of one buy: the price from the buy to the sale (or now), the buy price, the
 * picked stop, where the stop would have sold and where the real sale was.
 */
export function PriceChart({ p, kind, stop }: { p: Position; kind: Kind; stop: number }) {
  const candles = p.candles;
  if (candles.length < 2) return <p className="text-sm opacity-70">Not enough prices to draw.</p>;
  const r = p.perStop[`${kind}-${stop}`];
  const line = stopLine(candles, p.entryPrice, kind, stop);
  const fill = r?.fillPrice !== undefined && r.triggeredAt ? { t: Date.parse(r.triggeredAt) / 1000, price: r.fillPrice } : null;
  const end = p.actualUsd !== null && p.status !== "partly_sold" ? { t: candles.at(-1)![0], price: p.actualUsd / p.amount } : null;

  const t0 = candles[0][0];
  const t1 = Math.max(candles.at(-1)![0], fill?.t ?? 0);
  const prices = [...candles.flatMap((c) => [c[2], c[3]]), p.entryPrice, ...line, ...(fill ? [fill.price] : []), ...(end ? [end.price] : [])];
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const x = (t: number) => PAD.left + ((t - t0) / Math.max(1, t1 - t0)) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - (v - lo) / Math.max(hi - lo, hi * 1e-9)) * (H - PAD.top - PAD.bottom);
  const close = candles.map((c, i) => `${i ? "L" : "M"}${x(c[0]).toFixed(1)},${y(c[4]).toFixed(1)}`).join("");
  const stopPath = candles.map((c, i) => `${i ? "L" : "M"}${x(c[0]).toFixed(1)},${y(line[i]).toFixed(1)}`).join("");

  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Price of ${p.symbol} after the buy, with a ${KIND_NAME[kind].toLowerCase()} −${stop}% stop`}>
        {candles.map((c) => (
          <line key={c[0]} x1={x(c[0])} x2={x(c[0])} y1={y(c[2])} y2={y(c[3])} stroke="currentColor" strokeOpacity={0.2} strokeWidth={2} />
        ))}
        <path d={close} fill="none" stroke="currentColor" strokeWidth={1.5} />
        <line x1={PAD.left} x2={W - PAD.right} y1={y(p.entryPrice)} y2={y(p.entryPrice)} stroke="currentColor" strokeOpacity={0.5} strokeDasharray="4 4" />
        <path d={stopPath} fill="none" stroke="#e11d48" strokeWidth={1.5} strokeDasharray="6 3" />
        {fill ? <circle cx={x(fill.t)} cy={y(fill.price)} r={5} fill="#e11d48" /> : null}
        {end ? <circle cx={x(end.t)} cy={y(end.price)} r={5} fill="none" stroke="currentColor" strokeWidth={2} /> : null}
        <text x={PAD.left} y={H - 4} fontSize={11} fill="currentColor" opacity={0.6}>
          {new Date(t0 * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
        </text>
        <text x={W - PAD.right} y={H - 4} fontSize={11} fill="currentColor" opacity={0.6} textAnchor="end">
          {new Date(t1 * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
        </text>
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs opacity-80">
        <span>— Price</span>
        <span>- - Bought at {price(p.entryPrice)}</span>
        <span className="text-rose-600 dark:text-rose-400">- - {KIND_NAME[kind]} −{stop}% stop</span>
        {fill ? <span className="text-rose-600 dark:text-rose-400">● Where the stop would have sold ({price(fill.price)})</span> : null}
        {end ? <span>○ {p.status === "open" ? "Now" : "The real sales, on average"} ({price(end.price)})</span> : null}
      </figcaption>
    </figure>
  );
}
