/** Reads what a transaction really changed in a wallet. Server only: the RPC URL carries a key. */
import type { ApiTrade } from "./coingecko.ts";
import { CASH, type Fill } from "./positions.ts";

const WSOL = "So11111111111111111111111111111111111111112";

/** The wallet's net change in one transaction. `sol` includes wrapped SOL, fees and tips. */
export interface ChainTx {
  sig: string;
  /** unix seconds */
  time: number;
  sol: number;
  tokens: Record<string, number>;
}

interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string; decimals: number };
}
export interface RawTx {
  blockTime: number | null;
  transaction: { signatures: string[]; message: { accountKeys: { pubkey: string }[] } };
  meta: {
    err: unknown;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: TokenBalance[] | null;
    postTokenBalances?: TokenBalance[] | null;
  } | null;
}

export function readTx(raw: RawTx, wallet: string): ChainTx | null {
  const meta = raw.meta;
  if (!meta || meta.err || !raw.blockTime) return null;

  const own = raw.transaction.message.accountKeys.findIndex((k) => k.pubkey === wallet);
  const pre = (meta.preTokenBalances ?? []).filter((b) => b.owner === wallet);
  const post = (meta.postTokenBalances ?? []).filter((b) => b.owner === wallet);

  // SOL held by the wallet's own token accounts is still the wallet's: rent deposits and
  // wrapped SOL cancel out this way instead of looking like part of the price.
  const accounts = new Set([...pre, ...post].map((b) => b.accountIndex));
  if (own >= 0) accounts.add(own);
  let lamports = 0;
  for (const i of accounts) lamports += meta.postBalances[i] - meta.preBalances[i];

  const raws = new Map<string, { units: bigint; decimals: number }>();
  const add = (b: TokenBalance, sign: bigint) => {
    if (b.mint === WSOL) return;
    const r = raws.get(b.mint) ?? { units: BigInt(0), decimals: b.uiTokenAmount.decimals };
    r.units += sign * BigInt(b.uiTokenAmount.amount);
    raws.set(b.mint, r);
  };
  for (const b of pre) add(b, BigInt(-1));
  for (const b of post) add(b, BigInt(1));

  const tokens: Record<string, number> = {};
  for (const [mint, r] of raws) {
    if (r.units !== BigInt(0)) tokens[mint] = Number(r.units) / 10 ** r.decimals;
  }
  return { sig: raw.transaction.signatures[0], time: raw.blockTime, sol: lamports / 1e9, tokens };
}

/** Turns one transaction into buys and sells, valued by the cash the wallet really paid or got. */
export function chainFills(tx: ChainTx, rows: ApiTrade[], solUsd: number): { fills: Fill[]; unpriced: string[] } {
  let cash = tx.sol * solUsd;
  const moved: [string, number][] = [];
  for (const [mint, amount] of Object.entries(tx.tokens)) {
    if (CASH.has(mint)) cash += amount; // the remaining cash tokens are all dollar coins
    else moved.push([mint, amount]);
  }

  const fills: Fill[] = [];
  const unpriced: string[] = [];
  for (const [mint, amount] of moved) {
    const mine = rows.filter((r) => r.to_token_address === mint || r.from_token_address === mint);
    const best = mine.toSorted((a, b) => Number(b.volume_in_usd) - Number(a.volume_in_usd))[0];
    const quoted = mine.reduce((s, r) => s + Number(r.volume_in_usd), 0);
    const usd = moved.length === 1 && cash * amount < 0 ? Math.abs(cash) : quoted;
    if (!(usd > 0)) {
      unpriced.push(mint);
      continue;
    }
    const price = best && Number(best.to_token_address === mint ? best.price_to_in_usd : best.price_from_in_usd);
    fills.push({
      side: amount > 0 ? "buy" : "sell",
      mint,
      amount: Math.abs(amount),
      usd,
      price: price && price > 0 ? price : undefined,
      pool: best?.pool_address ?? "",
      tx: tx.sig,
      time: tx.time,
    });
  }
  return { fills, unpriced };
}

const TOKEN_PROGRAMS = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // Token-2022
];
interface TokenAccount {
  account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number; uiAmountString: string } } } } };
}

interface RpcOptions {
  url: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** 110 ms keeps us under Helius's 10 requests a second. */
  minGapMs?: number;
  /** When the next request may start. Clients that share one keep the pace together. */
  pace?: { next: number };
}

export class SolanaRpc {
  calls = 0;
  private readonly o: Required<RpcOptions>;

  constructor(o: RpcOptions) {
    this.o = {
      fetch: (...a) => fetch(...a),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      minGapMs: 110,
      pace: { next: 0 },
      ...o,
    };
  }

  transaction(sig: string): Promise<RawTx | null> {
    // Version 1 matters: most new swaps use it and an older client gets an error instead.
    return this.call("getTransaction", [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]);
  }

  /** Every token the wallet holds right now, worthless ones included. */
  async tokenBalances(wallet: string): Promise<Map<string, number>> {
    const held = new Map<string, number>();
    for (const programId of TOKEN_PROGRAMS) {
      const r = await this.call<{ value: TokenAccount[] }>("getTokenAccountsByOwner", [wallet, { programId }, { encoding: "jsonParsed" }]);
      for (const { account } of r?.value ?? []) {
        const { mint, tokenAmount } = account.data.parsed.info;
        const n = Number(tokenAmount.uiAmountString);
        if (n > 0) held.set(mint, (held.get(mint) ?? 0) + n);
      }
    }
    return held;
  }

  /** What the wallet holds of one token, in smallest units. The biggest account when there are several. */
  async balanceOf(wallet: string, mint: string): Promise<{ units: bigint; decimals: number }> {
    const r = await this.call<{ value: TokenAccount[] }>("getTokenAccountsByOwner", [wallet, { mint }, { encoding: "jsonParsed" }]);
    let best = { units: BigInt(0), decimals: 0 };
    for (const { account } of r?.value ?? []) {
      const { amount, decimals } = account.data.parsed.info.tokenAmount;
      if (BigInt(amount) > best.units) best = { units: BigInt(amount), decimals };
    }
    return best;
  }

  slot(): Promise<number | null> {
    return this.call("getSlot", []);
  }

  /** Fails for a slot without a block. */
  blockTime(slot: number): Promise<number | null> {
    return this.call("getBlockTime", [slot]);
  }

  /** Every transaction of one block. Fails for a slot without a block. */
  async block(slot: number): Promise<RawTx[]> {
    const b = await this.call<{
      blockTime: number | null;
      transactions: { transaction: { signatures: string[]; accountKeys: { pubkey: string }[] }; meta: RawTx["meta"] }[];
    }>("getBlock", [slot, { encoding: "json", transactionDetails: "accounts", rewards: false, maxSupportedTransactionVersion: 1 }]);
    return (b?.transactions ?? []).map(({ transaction: t, meta }) => ({
      blockTime: b!.blockTime,
      transaction: { signatures: t.signatures, message: { accountKeys: t.accountKeys } },
      meta,
    }));
  }

  private async call<T>(method: string, params: unknown[]): Promise<T | null> {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    for (let attempt = 0; ; attempt++) {
      const now = Date.now();
      const at = Math.max(now, this.o.pace.next);
      this.o.pace.next = at + this.o.minGapMs;
      if (at > now) await this.o.sleep(at - now);
      this.calls++;
      let problem: string;
      let retry = true;
      try {
        const res = await this.o.fetch(this.o.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(20_000),
        });
        if (res.ok) {
          const r = (await res.json()) as { result?: T | null; error?: { code: number } };
          if (!r.error) return r.result ?? null;
          problem = `error ${r.error.code}`;
          retry = r.error.code === -32429 || r.error.code === -32005;
        } else {
          problem = `status ${res.status}`;
          retry = res.status === 429 || res.status >= 500;
        }
      } catch (e) {
        // The message could contain the URL, and the URL contains the key.
        problem = e instanceof Error ? e.name : "network error";
      }
      if (!retry || attempt >= 4) throw new Error(`Solana RPC ${problem}`);
      await this.o.sleep(500 * 2 ** attempt);
    }
  }
}
