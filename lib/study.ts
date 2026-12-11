import type { Position, Report, StopResult } from "./analyze.ts";
import { CASH } from "./positions.ts";
import { summarizeSells, type SellCheck } from "./proof.ts";
import { readTx, type RawTx } from "./solana.ts";

/** The Stop-Loss Study. STUDY.md says why each rule is what it is. */

/** Random numbers that anybody can repeat with the same seed (FNV-1a into mulberry32). */
export function seeded(seed: string): () => number {
  let state = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 0x01000193);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count` random items without repeats, in random order. */
export function pickSome<T>(items: T[], count: number, next: () => number): T[] {
  const left = [...items];
  const n = Math.min(count, left.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(next() * (left.length - i));
    [left[i], left[j]] = [left[j], left[i]];
  }
  return left.slice(0, n);
}

/** Paying less SOL than this can be fees and account rent rather than a purchase. */
const MIN_SOL = 0.01;

/** Wallets that bought a token with SOL or dollars in these transactions and paid the fee themselves. */
export function buyersIn(txs: RawTx[]): string[] {
  const found = new Set<string>();
  for (const raw of txs) {
    const wallet = raw.transaction.message.accountKeys[0]?.pubkey;
    const tx = wallet ? readTx(raw, wallet) : null;
    if (!tx) continue;
    const tokens = Object.entries(tx.tokens);
    const got = tokens.some(([mint, n]) => n > 0 && !CASH.has(mint));
    const paid = tx.sol < -MIN_SOL || tokens.some(([mint, n]) => n < 0 && CASH.has(mint));
    if (got && paid) found.add(wallet);
  }
  return [...found];
}

export type StudyWallet =
  | {
      status: "used";
      positions: Pick<Position, "mint" | "costUsd" | "perStop">[];
      chain: Report["chain"];
      sellErrors: NonNullable<Report["sellErrors"]>;
    }
  /** few: under 5 buys. bot: over 200. thin: under 3 buys could be replayed. failed: could not be read. */
  | { status: "few" | "bot" | "thin" | "failed" };

export interface StudyRule {
  kind: "fixed" | "trailing";
  stop: number;
  /** Wallets that would have more money, less money, or the same. */
  helped: number;
  hurt: number;
  same: number;
  cannotTell: number;
  /** Share of wallets helped, and the range the true share is likely in (95%). */
  helpedPct: number | null;
  helpedLow: number | null;
  helpedHigh: number | null;
  /** The middle wallet's change, as a share of what it spent. */
  medianChangePct: number | null;
  buys: { saved: number; tooEarly: number; untouched: number; unknown: number };
}

export interface StudySummary {
  screened: number;
  few: number;
  bot: number;
  thin: number;
  failed: number;
  wallets: number;
  buys: number;
  tokens: number;
  /** Transactions compared with their Solana record. */
  chain: Report["chain"];
  /** Our pricing tested on real sales. */
  sells: SellCheck;
  rules: StudyRule[];
}

/** Wilson score interval: a fair range for a share measured on n wallets. */
function likelyRange(part: number, n: number): [number, number] {
  const z = 1.96;
  const p = part / n;
  const middle = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [(middle - half) * 100, (middle + half) * 100];
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = xs.toSorted((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
}

export function summarize(wallets: StudyWallet[]): StudySummary {
  const count = (status: StudyWallet["status"]) => wallets.filter((w) => w.status === status).length;
  const used = wallets.filter((w) => w.status === "used");
  const all = used.flatMap((w) => w.positions);
  const sum = (of: (w: (typeof used)[number]) => number) => used.reduce((s, w) => s + of(w), 0);

  const rules = (["fixed", "trailing"] as const).flatMap((kind) =>
    [10, 15, 20, 30, 40].map((stop): StudyRule => {
      const key = `${kind}-${stop}`;
      const changes: number[] = [];
      for (const w of used) {
        const known = w.positions.filter((p) => p.perStop[key].result !== "unknown");
        const spent = known.reduce((s, p) => s + p.costUsd, 0);
        if (spent > 0) changes.push((known.reduce((s, p) => s + p.perStop[key].deltaUsd, 0) / spent) * 100);
      }
      const helped = changes.filter((c) => c > 0).length;
      const hurt = changes.filter((c) => c < 0).length;
      const [low, high] = changes.length ? likelyRange(helped, changes.length) : [null, null];
      const buys = (r: StopResult["result"]) => all.filter((p) => p.perStop[key].result === r).length;
      return {
        kind,
        stop,
        helped,
        hurt,
        same: changes.length - helped - hurt,
        cannotTell: used.length - changes.length,
        helpedPct: changes.length ? (helped / changes.length) * 100 : null,
        helpedLow: low,
        helpedHigh: high,
        medianChangePct: median(changes),
        buys: { saved: buys("saved"), tooEarly: buys("too_early"), untouched: buys("untouched"), unknown: buys("unknown") },
      };
    }),
  );

  return {
    screened: wallets.length,
    few: count("few"),
    bot: count("bot"),
    thin: count("thin"),
    failed: count("failed"),
    wallets: used.length,
    buys: all.length,
    tokens: new Set(all.map((p) => p.mint)).size,
    chain: {
      read: sum((w) => w.chain.read),
      matched: sum((w) => w.chain.matched),
      corrected: sum((w) => w.chain.corrected),
    },
    sells: summarizeSells(used.flatMap((w) => w.sellErrors.map((e) => e.pct))),
    rules,
  };
}
