/**
 * Talks to the visitor's own wallet in the browser, and places a stop order with it.
 * Uses the Wallet Standard that Phantom, Solflare, Backpack and others share.
 */
import { base58 } from "./address.ts";

interface Account {
  address: string;
  chains: readonly string[];
}
export interface StandardWallet {
  name: string;
  /** A data: image. */
  icon: string;
  chains: readonly string[];
  features: Record<string, unknown>;
}
interface Features {
  connect(): Promise<{ accounts: readonly Account[] }>;
  signMessage(x: { account: Account; message: Uint8Array }): Promise<readonly { signature: Uint8Array }[]>;
  signTransaction(x: { account: Account; transaction: Uint8Array; chain: string }): Promise<readonly { signedTransaction: Uint8Array }[]>;
}

const CHAIN = "solana:mainnet";
const feature = <K extends keyof Features>(w: StandardWallet, name: string, method: K) =>
  (w.features[name] as Pick<Features, K> | undefined)?.[method];
const connectOf = (w: StandardWallet) => feature(w, "standard:connect", "connect");
const messageOf = (w: StandardWallet) => feature(w, "solana:signMessage", "signMessage");
const transactionOf = (w: StandardWallet) => feature(w, "solana:signTransaction", "signTransaction");

/** Calls back with every usable wallet, now and whenever another one appears. Returns a way to stop. */
export function findWallets(onChange: (wallets: StandardWallet[]) => void, target: EventTarget = window): () => void {
  const found: StandardWallet[] = [];
  const register = (...wallets: StandardWallet[]) => {
    for (const w of wallets) {
      const usable = w.chains.includes(CHAIN) && connectOf(w) && messageOf(w) && transactionOf(w);
      if (usable && !found.some((f) => f.name === w.name)) found.push(w);
    }
    onChange([...found]);
  };
  const listen = (e: Event) => (e as CustomEvent<(api: { register: typeof register }) => void>).detail({ register });
  target.addEventListener("wallet-standard:register-wallet", listen);
  target.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register } }));
  onChange([...found]);
  return () => target.removeEventListener("wallet-standard:register-wallet", listen);
}

/**
 * Codes the page turns into words. `unsure` is the important one: the order may exist, so the
 * visitor must look at jup.ag before trying again.
 */
export class StopError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "StopError";
    this.code = code;
  }
}

export interface Signer {
  address: string;
  signMessage(message: string): Promise<Uint8Array>;
  signTransaction(transaction: Uint8Array): Promise<Uint8Array>;
}

const cancelled = () => {
  throw new StopError("cancelled");
};

/** Opens the wallet's own window and asks to connect. */
export async function openWallet(w: StandardWallet): Promise<Signer> {
  const { accounts } = await connectOf(w)!.call(w.features["standard:connect"] as never).catch(cancelled);
  const account = accounts.find((a) => a.chains.includes(CHAIN));
  if (!account) throw new StopError("no_account");
  return {
    address: account.address,
    async signMessage(message) {
      const [r] = await messageOf(w)!({ account, message: new TextEncoder().encode(message) }).catch(cancelled);
      return r.signature;
    },
    async signTransaction(transaction) {
      const [r] = await transactionOf(w)!({ account, transaction, chain: CHAIN }).catch(cancelled);
      return r.signedTransaction;
    },
  };
}

/** What the visitor must see before signing. */
export interface ReadyStop {
  signer: Signer;
  token: string;
  mint: string;
  transaction: string;
  requestId: string;
  /** Smallest units. */
  amount: string;
  tokens: number;
  nowUsd: number;
  valueUsd: number;
  stopPriceUsd: number;
}

type Fetch = typeof fetch;

async function ask<T>(body: object, fetchFn: Fetch, lost: string): Promise<T> {
  let res: Response;
  let answer: { error?: string };
  try {
    res = await fetchFn("/api/stop", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    answer = await res.json();
  } catch {
    throw new StopError(lost);
  }
  if (!res.ok) throw new StopError(answer.error ?? lost);
  return answer as T;
}

/** Signs in at Jupiter and prepares the order. Nothing moves yet. */
export async function prepareStop(o: { signer: Signer; mint: string; stopPriceUsd: number; fetch?: Fetch }): Promise<ReadyStop> {
  const { signer, mint, stopPriceUsd, fetch: fetchFn = fetch } = o;
  const wallet = signer.address;
  const { message } = await ask<{ message: string }>({ step: "login", wallet }, fetchFn, "failed");
  // A wallet must never be asked to sign just any text that came over the network.
  if (!message.startsWith("Sign this message to authenticate with Jupiter") || !message.includes(wallet)) throw new StopError("failed");
  const signature = base58(await signer.signMessage(message));
  const { token } = await ask<{ token: string }>({ step: "session", wallet, signature }, fetchFn, "failed");
  const ready = await ask<Omit<ReadyStop, "signer" | "token" | "mint">>({ step: "deposit", token, wallet, mint, stopPriceUsd }, fetchFn, "failed");
  return { ...ready, signer, token, mint };
}

/** The wallet signs, the tokens move into Jupiter's vault and the order starts. */
export async function placeStop(r: ReadyStop, fetchFn: Fetch = fetch): Promise<{ order: string; tx: string; confirmed: boolean }> {
  const bytes = Uint8Array.from(atob(r.transaction), (c) => c.charCodeAt(0));
  const signed = await r.signer.signTransaction(bytes);
  return ask(
    {
      step: "place",
      token: r.token,
      wallet: r.signer.address,
      mint: r.mint,
      amount: r.amount,
      requestId: r.requestId,
      signedTransaction: btoa(Array.from(signed, (b) => String.fromCharCode(b)).join("")),
      stopPriceUsd: r.stopPriceUsd,
    },
    fetchFn,
    "unsure",
  );
}
