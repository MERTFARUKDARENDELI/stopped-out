import type { Report } from "./analyze.ts";
import { HAIRCUT, STRESS, atCostlierSale, confirmed, type Market } from "./replay.ts";
import { readTx, type RawTx } from "./solana.ts";

const LOOK_BACK = 300;
const FILL_WINDOW = 10;

/**
 * Tests the replay on a sale that really happened. We pretend a stop was hit by the last trade
 * before it, price that stop the way the replay would, and compare with what the sale made.
 * Returns the error in percent: below zero means our guess was too low.
 */
export async function sellError(
  sell: { pool: string; mint: string; tx: string; time: number; amount: number; usd: number },
  market: Market,
): Promise<number | null> {
  const { prints, complete } = await market.trades(sell.pool, sell.mint, sell.time - LOOK_BACK, sell.time + FILL_WINDOW);
  if (!complete) return null;
  const real = confirmed(prints);
  const own = real.findIndex((p) => p.tx === sell.tx);
  const before = real.filter((p, i) => p.tx !== sell.tx && (own >= 0 ? i < own : p.time <= sell.time));
  const trigger = before.at(-1);
  if (!trigger) return null;
  const worst = Math.min(
    ...real
      .slice(real.indexOf(trigger))
      .filter((p) => p.tx !== sell.tx && p.time <= trigger.time + FILL_WINDOW)
      .map((p) => p.price),
  );
  return ((sell.amount * worst * (1 - HAIRCUT)) / sell.usd - 1) * 100;
}

export interface SellCheck {
  count: number;
  medianPct: number | null;
  /** Share of sales where our guess was this close. */
  within2Pct: number | null;
  within5Pct: number | null;
}

export function summarizeSells(errors: number[]): SellCheck {
  const n = errors.length;
  const s = errors.toSorted((a, b) => a - b);
  const within = (pct: number) => (n ? (errors.filter((e) => Math.abs(e) <= pct).length / n) * 100 : null);
  return {
    count: n,
    medianPct: n ? (s[Math.floor((n - 1) / 2)] + s[Math.ceil((n - 1) / 2)]) / 2 : null,
    within2Pct: within(2),
    within5Pct: within(5),
  };
}

export interface Verification {
  buys: number;
  fills: number;
  problems: string[];
}

/** Checks every transaction a report points at against Solana itself, and that its totals add up. */
export async function checkReport(
  report: Report,
  transaction: (sig: string) => Promise<RawTx | null>,
): Promise<Verification> {
  const problems: string[] = [];
  const asked = new Map<string, Promise<RawTx | null>>();
  const get = (sig: string) => {
    const p = asked.get(sig) ?? transaction(sig);
    asked.set(sig, p);
    return p;
  };
  const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  const buys = new Set<string>();
  const fills = new Set<string>();

  for (const p of report.positions) {
    buys.add(p.buyTx);
    const raw = await get(p.buyTx);
    const tx = raw && readTx(raw, report.wallet);
    if (!tx) problems.push(`${p.buyTx}: this buy is not on Solana`);
    else if (tx.time !== seconds(p.boughtAt)) problems.push(`${p.buyTx}: this buy happened at another time`);
    else if (Math.abs((tx.tokens[p.mint] ?? 0) - p.amount) > p.amount * 1e-6) {
      problems.push(`${p.buyTx}: the wallet got another amount of ${p.symbol}`);
    }

    for (const [stop, r] of Object.entries(p.perStop)) {
      if (r.fillUsd === undefined || r.soldBeforeUsd === undefined || p.actualUsd === null) continue;
      if (Math.abs(r.soldBeforeUsd + r.fillUsd - p.actualUsd - r.deltaUsd) > 0.01) problems.push(`${p.buyTx} ${stop}: the dollars do not add up`);
    }

    const seen = new Set<string>();
    for (const r of Object.values(p.perStop)) {
      if (!r.fillTx || !r.triggeredAt || seen.has(r.fillTx + r.triggeredAt)) continue;
      seen.add(r.fillTx + r.triggeredAt);
      fills.add(r.fillTx);
      const fill = await get(r.fillTx);
      const wait = (fill?.blockTime ?? 0) - seconds(r.triggeredAt);
      const balances = [...(fill?.meta?.preTokenBalances ?? []), ...(fill?.meta?.postTokenBalances ?? [])];
      if (!fill?.meta || fill.meta.err) problems.push(`${r.fillTx}: this trade is not on Solana`);
      else if (wait < 0 || wait > FILL_WINDOW) problems.push(`${r.fillTx}: this trade was not within ${FILL_WINDOW} seconds of the stop`);
      else if (!balances.some((b) => b.mint === p.mint)) problems.push(`${r.fillTx}: this was not a trade of ${p.symbol}`);
    }
  }

  for (const s of report.summary) {
    const total = report.positions.reduce((sum, p) => sum + p.perStop[`${s.kind}-${s.stop}`].deltaUsd, 0);
    if (Math.abs(total - s.deltaUsd) > 0.01) problems.push(`${s.kind} ${s.stop}%: the total does not match the list of buys`);
    if (s.deltaAt5PctUsd !== undefined) {
      const stressed = report.positions.reduce((sum, p) => sum + atCostlierSale(p.perStop[`${s.kind}-${s.stop}`], STRESS), 0);
      if (Math.abs(stressed - s.deltaAt5PctUsd) > 0.01) problems.push(`${s.kind} ${s.stop}%: the total with a 5% cost does not match the list of buys`);
    }
    if (s.deltaAt2PctUsd === undefined) continue;
    const costlier = report.positions.reduce((sum, p) => sum + atCostlierSale(p.perStop[`${s.kind}-${s.stop}`]), 0);
    if (Math.abs(costlier - s.deltaAt2PctUsd) > 0.01)
      problems.push(`${s.kind} ${s.stop}%: the total with a 2% cost does not match the list of buys`);
  }
  return { buys: buys.size, fills: fills.size, problems };
}
