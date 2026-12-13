import type { ApiTrade, Candle, CoinGecko } from "./coingecko.ts";
import { createMarket } from "./market.ts";
import { distinct, toFills, toLots, type Fill, type Lot } from "./positions.ts";
import { sellError } from "./proof.ts";
import { HAIRCUT, STRESS, atCostlierSale, entryPrice, replay, type Market, type Outcome, type Rule } from "./replay.ts";
import { chainFills, readTx, type ChainTx, type SolanaRpc } from "./solana.ts";

const WSOL = "So11111111111111111111111111111111111111112";
const STOPS = [10, 15, 20, 30, 40];
const RULES: Rule[] = (["fixed", "trailing"] as const).flatMap((kind) => STOPS.map((pct) => ({ kind, pct })));

/** Newest transactions read from Solana, and newest buys replayed, per analysis. */
const MAX_TX = 150;
const MAX_LOTS = 25;
/** Fewer buys than this in 30 days and we look back 90. */
const FEW_BUYS = 5;
const MIN_COST_USD = 1;

export type Source = Pick<CoinGecko, "walletTrades" | "balances" | "pools" | "tokenSymbols" | "candles" | "poolTrades">;
export type Rpc = Pick<SolanaRpc, "transaction" | "tokenBalances">;

export interface StopResult {
  result: Outcome["result"];
  deltaUsd: number;
  /** Dollars the stop's sale brings in, for the tokens still left at that moment. */
  fillUsd?: number;
  /** The price of that sale for one token, before our 1%. */
  fillPrice?: number;
  /** Dollars the wallet had already got from selling some of the tokens before the stop. */
  soldBeforeUsd?: number;
  triggeredAt?: string;
  fillTx?: string;
  /** Dollars traded in the seconds the stop sells into. Missing in reports made before 13 Dec. */
  windowUsd?: number;
  why?: Outcome["why"];
}
export interface Position {
  symbol: string;
  mint: string;
  pool: string;
  boughtAt: string;
  buyTx: string;
  status: "sold" | "partly_sold" | "open";
  amount: number;
  /** Market price at the buy, before fees. The stops are measured from it. */
  entryPrice: number;
  costUsd: number;
  /** Null while tokens are still held and have no price. */
  actualUsd: number | null;
  chainCheck: "match" | "corrected";
  /** [unix seconds, open, high, low, close] */
  candles: number[][];
  perStop: Record<string, StopResult>;
}
export interface Summary {
  kind: Rule["kind"];
  stop: number;
  deltaUsd: number;
  /** The same total if every stop's sale had cost 2% instead of 1%. */
  deltaAt2PctUsd: number;
  /** The same total at 5%. Missing in reports kept from before it existed. */
  deltaAt5PctUsd?: number;
  saved: number;
  tooEarly: number;
  untouched: number;
  unknown: number;
}
export interface Report {
  wallet: string;
  window: { from: string; to: string; days: number };
  openNow: { symbol: string; mint: string; costUsd: number; nowUsd: number; priceUsd: number; changePct: number; stopsHit: number[] }[];
  summary: Summary[];
  crowd: null;
  positions: Position[];
  excluded: { reason: string; count: number }[];
  chain: { read: number; matched: number; corrected: number };
  /** How far our own pricing was from the wallet's real sales, in percent. Only when asked for. */
  sellErrors?: { tx: string; pct: number }[];
}

const iso = (t: number) => new Date(t * 1000).toISOString();

async function pool<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** Merges candles down to at most `max`, keeping highs and lows. */
export function thin(candles: Candle[], max: number): number[][] {
  const n = Math.max(1, Math.ceil(candles.length / max));
  const out: number[][] = [];
  for (let i = 0; i < candles.length; i += n) {
    const g = candles.slice(i, i + n);
    out.push([g[0][0], g[0][1], Math.max(...g.map((c) => c[2])), Math.min(...g.map((c) => c[3])), g.at(-1)![4]]);
  }
  return out;
}

/** SOL's dollar price at a moment, taken from the wallet's own trades. */
function solPrice(trades: ApiTrade[]) {
  const points = trades
    .flatMap((t) =>
      t.from_token_address === WSOL ? [[Date.parse(t.block_timestamp) / 1000, Number(t.price_from_in_usd)]]
      : t.to_token_address === WSOL ? [[Date.parse(t.block_timestamp) / 1000, Number(t.price_to_in_usd)]]
      : [])
    .filter(([, p]) => p > 0);
  return (time: number) => {
    let best = 0;
    let gap = Infinity;
    for (const [t, p] of points) {
      if (Math.abs(t - time) < gap) {
        gap = Math.abs(t - time);
        best = p;
      }
    }
    return best;
  };
}

/** Each stop's totals over the buys. */
export function summarize(positions: Position[]): Summary[] {
  return RULES.map((rule): Summary => {
    const rs = positions.map((p) => p.perStop[`${rule.kind}-${rule.pct}`]);
    const count = (x: Outcome["result"]) => rs.filter((r) => r.result === x).length;
    return {
      kind: rule.kind,
      stop: rule.pct,
      deltaUsd: rs.reduce((s, r) => s + r.deltaUsd, 0),
      deltaAt2PctUsd: rs.reduce((s, r) => s + atCostlierSale(r), 0),
      deltaAt5PctUsd: rs.reduce((s, r) => s + atCostlierSale(r, STRESS), 0),
      saved: count("saved"),
      tooEarly: count("too_early"),
      untouched: count("untouched"),
      unknown: count("unknown"),
    };
  });
}

/** Replays one buy with every stop. */
export async function replayAll(
  lot: Lot,
  market: Market,
  opts: { now: number; priceNow?: number },
): Promise<Record<string, StopResult>> {
  const perStop: Record<string, StopResult> = {};
  for (const rule of RULES) {
    const r = await replay(lot, rule, market, opts);
    perStop[`${rule.kind}-${rule.pct}`] = {
      result: r.result,
      deltaUsd: r.deltaUsd,
      fillUsd: r.fillUsd,
      fillPrice: r.fillPrice,
      soldBeforeUsd: r.soldBeforeUsd,
      triggeredAt: r.triggeredAt === undefined ? undefined : iso(r.triggeredAt),
      fillTx: r.fillTx,
      ...(r.windowUsd !== undefined && { windowUsd: r.windowUsd }),
      why: r.why,
    };
  }
  return perStop;
}

export async function analyze(o: {
  wallet: string;
  source: Source;
  rpc: Rpc;
  now: number;
  /** Which buys to replay. The newest 25 if left out. */
  choose?: (lots: Lot[]) => Lot[];
  /** Also test our pricing on the wallet's real sales. */
  checkSells?: boolean;
  /** Called once, with the number of buys about to be replayed. */
  onTotal?: (count: number) => void;
  onPosition?: (p: Position) => void;
}): Promise<Report> {
  const { wallet, source, rpc, now } = o;
  const excluded = new Map<string, number>();
  const exclude = (reason: string, n = 1) => {
    if (n) excluded.set(reason, (excluded.get(reason) ?? 0) + n);
  };

  let days = 30;
  let { trades } = await source.walletTrades(wallet, { days, now, maxPages: 4 });
  if (toFills(trades).filter((f) => f.side === "buy").length < FEW_BUYS) {
    days = 90;
    ({ trades } = await source.walletTrades(wallet, { days, now, maxPages: 4 }));
  }
  trades = distinct(trades);

  // 1. What each transaction really changed, read from Solana.
  const rows = new Map<string, ApiTrade[]>();
  for (const t of trades) rows.set(t.tx_hash, [...(rows.get(t.tx_hash) ?? []), t]);
  const time = (sig: string) => Date.parse(rows.get(sig)![0].block_timestamp);
  const sigs = [...rows.keys()].sort((a, b) => time(b) - time(a)).slice(0, MAX_TX);
  const read = await pool(sigs, 5, async (sig): Promise<ChainTx | null> => {
    try {
      const raw = await rpc.transaction(sig);
      return raw && readTx(raw, wallet);
    } catch {
      return null;
    }
  });
  exclude("unreadable", read.filter((x) => !x).length);

  const solAt = solPrice(trades);
  const fills: Fill[] = [];
  const corrected = new Set<string>();
  let readCount = 0;
  for (const tx of read) {
    if (!tx) continue;
    readCount++;
    const mine = rows.get(tx.sig) ?? [];
    const r = chainFills(tx, mine, solAt(tx.time));
    fills.push(...r.fills);
    exclude("no_price", r.unpriced.length);
    const quoted = toFills(mine);
    const same =
      quoted.length === r.fills.length &&
      r.fills.every((f) =>
        quoted.some((q) => q.mint === f.mint && q.side === f.side && Math.abs(q.amount - f.amount) <= f.amount * 0.005));
    if (!same) corrected.add(tx.sig);
  }
  fills.sort((a, b) => a.time - b.time);

  // 2. Match buys with sells, then drop tokens that left the wallet without being sold.
  const { lots, unmatchedSells } = toLots(fills);
  exclude("no_buy", unmatchedSells.length);
  const balances = await source.balances(wallet);
  const held = new Map(balances.map((b) => [b.address, b]));
  // CoinGecko may leave out dead tokens. Skipping those would hide the worst losses, so ask Solana.
  const amounts = lots.some((l) => l.open > 0)
    ? await rpc.tokenBalances(wallet).catch(() => new Map(balances.map((b) => [b.address, Number(b.balance)])))
    : new Map<string, number>();
  const moved = new Set<Lot>();
  for (const mint of new Set(lots.map((l) => l.mint))) {
    const open = lots.filter((l) => l.mint === mint && l.open > 0);
    let missing = open.reduce((s, l) => s + l.open, 0) - (amounts.get(mint) ?? 0);
    for (const l of open) {
      if (missing <= l.open * 0.01) break;
      moved.add(l);
      missing -= l.open;
    }
  }
  exclude("moved", moved.size);
  const usable = lots.filter((l) => !moved.has(l));
  exclude("too_small", usable.filter((l) => l.costUsd < MIN_COST_USD).length);
  const real = usable.filter((l) => l.costUsd >= MIN_COST_USD).sort((a, b) => b.boughtAt - a.boughtAt);
  const chosen = o.choose ? o.choose(real) : real.slice(0, MAX_LOTS);
  exclude("over_limit", real.length - chosen.length);
  o.onTotal?.(chosen.length);

  const names = await source.tokenSymbols([...new Set(chosen.map((l) => l.mint))]).catch(() => new Map<string, string>());
  const symbolOf = (mint: string) => held.get(mint)?.symbol ?? names.get(mint) ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`;

  const known = new Map(fills.filter((f) => f.pool).map((f) => [f.mint, f.pool]));
  const lookups = new Map<string, Promise<string[]>>();
  const todaysPools = (mint: string) => {
    const p = lookups.get(mint) ?? source.pools(mint).catch(() => []);
    lookups.set(mint, p);
    return p;
  };

  // 3. Replay every buy with every stop.
  const market = createMarket(source);
  const lastPrices = new Map<string, number>();
  const sellErrors = new Map<string, number>();
  const priceOf = (mint: string) => {
    const p = Number(held.get(mint)?.price_usd ?? NaN);
    return p > 0 ? p : lastPrices.get(mint);
  };
  const positions = (
    await pool(chosen, 4, async (lot): Promise<Position | null> => {
      const today = await todaysPools(lot.mint);
      lot.pool ||= known.get(lot.mint) ?? today[0] ?? "";
      if (!lot.pool) {
        exclude("no_pool");
        return null;
      }
      const used = fills.filter((f) => f.mint === lot.mint && f.pool).map((f) => f.pool);
      lot.pools = [...new Set([lot.pool, ...used, ...today.slice(0, 2)])];
      const end = lot.open > 0 ? now : Math.max(...lot.sells.map((s) => s.time));
      let perStop: Record<string, StopResult>;
      let size: number;
      let candles: Candle[];
      let pools: string[] | undefined;
      let priceNow: number | undefined;
      try {
        ({ size, candles, pools } = await market.coarse(lot.pools, lot.mint, lot.boughtAt, end));
        if (lot.open > 0) {
          const last = candles.at(-1)?.[4];
          if (last) lastPrices.set(lot.mint, last);
          priceNow = priceOf(lot.mint);
        }
        perStop = await replayAll(lot, market, { now, priceNow });
      } catch {
        exclude("no_data");
        return null;
      }
      if (o.checkSells) {
        for (const s of lot.sells) {
          if (sellErrors.has(s.tx)) continue;
          const at = candles.findIndex((c) => c[0] <= s.time && s.time < c[0] + size);
          const e = await sellError({ ...s, pool: pools?.[at] ?? lot.pool, mint: lot.mint }, market).catch(() => null);
          if (e !== null) sellErrors.set(s.tx, e);
        }
      }
      const soldUsd = lot.sells.reduce((s, x) => s + x.usd, 0);
      const position: Position = {
        symbol: symbolOf(lot.mint),
        mint: lot.mint,
        pool: lot.pool,
        boughtAt: iso(lot.boughtAt),
        buyTx: lot.buyTx,
        status: lot.open === 0 ? "sold" : lot.sells.length ? "partly_sold" : "open",
        amount: lot.amount,
        entryPrice: entryPrice(lot),
        costUsd: lot.costUsd,
        actualUsd:
          lot.open > 0 && priceNow === undefined ? null : soldUsd + lot.open * (priceNow ?? 0) * (1 - HAIRCUT),
        chainCheck: corrected.has(lot.buyTx) ? "corrected" : "match",
        candles: thin(candles, 120),
        perStop,
      };
      o.onPosition?.(position);
      return position;
    })
  ).filter((p) => p !== null);

  const summary = summarize(positions);

  const openNow: Report["openNow"] = [];
  for (const mint of new Set(chosen.filter((l) => l.open > 0).map((l) => l.mint))) {
    const price = priceOf(mint);
    if (price === undefined) continue;
    const mine = chosen.filter((l) => l.mint === mint && l.open > 0);
    const costUsd = mine.reduce((s, l) => s + (l.costUsd * l.open) / l.amount, 0);
    const nowUsd = mine.reduce((s, l) => s + l.open * price, 0);
    const mineP = positions.filter((p) => p.mint === mint && p.status !== "sold");
    openNow.push({
      symbol: symbolOf(mint),
      mint,
      costUsd,
      nowUsd,
      priceUsd: price,
      changePct: (nowUsd / costUsd - 1) * 100,
      stopsHit: STOPS.filter((s) => mineP.some((p) => p.perStop[`fixed-${s}`].triggeredAt)),
    });
  }

  return {
    wallet,
    window: { from: iso(now - days * 86_400), to: iso(now), days },
    openNow,
    summary,
    crowd: null,
    positions: positions.sort((a, b) => b.boughtAt.localeCompare(a.boughtAt)),
    excluded: [...excluded].map(([reason, count]) => ({ reason, count })),
    chain: { read: readCount, matched: readCount - corrected.size, corrected: corrected.size },
    ...(o.checkSells && { sellErrors: [...sellErrors].map(([tx, pct]) => ({ tx, pct })) }),
  };
}
