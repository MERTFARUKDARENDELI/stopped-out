import type { ApiTrade } from "./coingecko.ts";

/** Tokens people pay with. Swapping between two of these is not a position. */
export const CASH = new Set([
  "So11111111111111111111111111111111111111112", // wrapped SOL
  "So11111111111111111111111111111111111111111", // native SOL as some indexers write it
  "11111111111111111111111111111111", // native SOL, system program form
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB", // USD1
]);

export interface Fill {
  side: "buy" | "sell";
  mint: string;
  amount: number;
  usd: number;
  /** Market price of the token in this trade, before fees. */
  price?: number;
  pool: string;
  tx: string;
  /** unix seconds */
  time: number;
}

export interface Lot {
  mint: string;
  /** The pool of the buy. */
  pool: string;
  /** Every pool worth reading prices from, `pool` first. Only `pool` if left out. */
  pools?: string[];
  buyTx: string;
  boughtAt: number;
  amount: number;
  costUsd: number;
  price?: number;
  sells: { tx: string; time: number; amount: number; usd: number }[];
  /** Amount still held. */
  open: number;
}

/** Below this share of the gross amount, a leftover is rounding rather than a trade. */
const DUST = 1e-3;

/**
 * Drops rows that repeat an earlier row exactly. A page boundary can list the same row twice; counting it twice would
 * double a buy. Two hops of one route always differ in pool, tokens or amounts, so they are kept.
 */
export function distinct(trades: ApiTrade[]): ApiTrade[] {
  const seen = new Set<string>();
  return trades.filter((t) => {
    const key = [t.tx_hash, t.pool_address, t.from_token_address, t.to_token_address, t.from_token_amount, t.to_token_amount].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Turns raw trades into the wallet's net fills. One transaction can hold several rows
 * (a route such as SOL -> A -> B), so amounts are netted per transaction first.
 */
export function toFills(trades: ApiTrade[]): Fill[] {
  const byTx = new Map<string, ApiTrade[]>();
  for (const t of distinct(trades)) {
    const rows = byTx.get(t.tx_hash);
    if (rows) rows.push(t);
    else byTx.set(t.tx_hash, [t]);
  }

  const fills: Fill[] = [];
  for (const [tx, rows] of byTx) {
    const mints = new Set(rows.flatMap((r) => [r.from_token_address, r.to_token_address]));
    for (const mint of mints) {
      if (CASH.has(mint)) continue;
      let inAmt = 0;
      let outAmt = 0;
      let inUsd = 0;
      let outUsd = 0;
      let bestUsd = -1;
      let pool = "";
      for (const r of rows) {
        const usd = Number(r.volume_in_usd);
        const got = r.to_token_address === mint;
        const gave = r.from_token_address === mint;
        if (got === gave) continue;
        if (got) {
          inAmt += Number(r.to_token_amount);
          inUsd += usd;
        } else {
          outAmt += Number(r.from_token_amount);
          outUsd += usd;
        }
        if (usd > bestUsd) {
          bestUsd = usd;
          pool = r.pool_address ?? "";
        }
      }
      const net = inAmt - outAmt;
      const gross = Math.max(inAmt, outAmt);
      if (!(gross > 0) || Math.abs(net) / gross < DUST) continue;
      const buy = net > 0;
      const usd = ((buy ? inUsd : outUsd) * Math.abs(net)) / gross;
      const time = Math.floor(Date.parse(rows[0].block_timestamp) / 1000);
      if (!(usd > 0) || !Number.isFinite(time)) continue;
      fills.push({ side: buy ? "buy" : "sell", mint, amount: Math.abs(net), usd, pool, tx, time });
    }
  }
  return fills.sort((a, b) => a.time - b.time);
}

/** First bought, first sold. Sells with no visible buy (airdrop, transfer) are reported apart. */
export function toLots(fills: Fill[]): { lots: Lot[]; unmatchedSells: Fill[] } {
  const lots: Lot[] = [];
  const unmatchedSells: Fill[] = [];
  const byMint = new Map<string, Lot[]>();
  for (const f of fills) {
    const held = byMint.get(f.mint) ?? [];
    byMint.set(f.mint, held);
    if (f.side === "buy") {
      const lot: Lot = {
        mint: f.mint,
        pool: f.pool,
        buyTx: f.tx,
        boughtAt: f.time,
        amount: f.amount,
        costUsd: f.usd,
        price: f.price,
        sells: [],
        open: f.amount,
      };
      held.push(lot);
      lots.push(lot);
      continue;
    }
    let left = f.amount;
    for (const lot of held) {
      if (left <= 0) break;
      const take = Math.min(left, lot.open);
      if (take <= 0) continue;
      lot.sells.push({ tx: f.tx, time: f.time, amount: take, usd: (f.usd * take) / f.amount });
      lot.open -= take;
      left -= take;
      if (lot.open / lot.amount < DUST) lot.open = 0;
    }
    if (left / f.amount > DUST) {
      unmatchedSells.push({ ...f, amount: left, usd: (f.usd * left) / f.amount });
    }
  }
  return { lots, unmatchedSells };
}
