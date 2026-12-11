/**
 * Places a stop order at Jupiter for a token the visitor holds. Server only.
 * The visitor's wallet signs everything: this code never holds a key to a wallet.
 */
import { isWallet } from "./address.ts";
import { JupiterError, type Jupiter } from "./jupiter.ts";
import { CASH } from "./positions.ts";

export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** Jupiter takes no smaller order. */
export const MIN_USD = 10;
/** After this the tokens go back to the wallet by themselves. */
export const STOP_DAYS = 7;

export interface StopDeps {
  jupiter: Jupiter;
  /** Dollars for one token right now. */
  price(mint: string): Promise<number | null>;
  balance(wallet: string, mint: string): Promise<{ units: bigint; decimals: number }>;
  /** unix seconds */
  now: number;
}

/** A request we will not carry out, with a code for the page. */
export class StopRefused extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "StopRefused";
    this.status = status;
    this.code = code;
  }
}

type Body = Record<string, unknown>;

const is = {
  wallet: isWallet,
  mint: (x: unknown) => isWallet(x) && !CASH.has(x),
  token: (x: unknown) => typeof x === "string" && /^[\w.~+/=-]{20,4000}$/.test(x),
  signature: (x: unknown) => typeof x === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x),
  stopPriceUsd: (x: unknown) => typeof x === "number" && Number.isFinite(x) && x > 0,
  amount: (x: unknown) => typeof x === "string" && /^[1-9]\d{0,19}$/.test(x),
  requestId: (x: unknown) => typeof x === "string" && /^[\w-]{8,80}$/.test(x),
  signedTransaction: (x: unknown) => typeof x === "string" && /^[A-Za-z0-9+/]{4,8000}={0,2}$/.test(x),
};

const NEEDS = {
  login: ["wallet"],
  session: ["wallet", "signature"],
  deposit: ["token", "wallet", "mint", "stopPriceUsd"],
  place: ["token", "wallet", "mint", "amount", "requestId", "signedTransaction", "stopPriceUsd"],
} as const;

type Field = keyof typeof is;
type Ask = { step: keyof typeof NEEDS; stopPriceUsd: number } & Record<Exclude<Field, "stopPriceUsd">, string>;

/** Null when anything is missing or odd. */
export function readStop(body: Body | null): Ask | null {
  const step = body?.step;
  if (typeof step !== "string" || !Object.hasOwn(NEEDS, step)) return null;
  const fields: readonly Field[] = NEEDS[step as Ask["step"]];
  return fields.every((f) => is[f](body![f])) ? (body as unknown as Ask) : null;
}

export async function runStop(ask: Ask, { jupiter, price, balance, now }: StopDeps): Promise<object> {
  const { wallet, mint, token, stopPriceUsd } = ask;

  switch (ask.step) {
    case "login": {
      const r = await jupiter.post("/auth/challenge", { walletPubkey: wallet, type: "message" });
      return { message: text(r.challenge) };
    }

    case "session": {
      const r = await jupiter.post("/auth/verify", {
        type: "message", walletPubkey: wallet, signature: ask.signature, authMode: "access_refresh",
      });
      // The refresh token stays behind: a quarter of an hour is enough to place one order.
      return { token: text(r.accessToken) };
    }

    case "deposit": {
      const { units, decimals } = await balance(wallet, mint);
      if (units <= BigInt(0)) throw new StopRefused(400, "no_tokens");
      const nowUsd = await price(mint);
      if (!nowUsd) throw new StopRefused(400, "no_price");
      if (stopPriceUsd >= nowUsd) throw new StopRefused(400, "not_below_price");
      const tokens = Number(units) / 10 ** decimals;
      const valueUsd = tokens * nowUsd;
      if (valueUsd < MIN_USD) throw new StopRefused(400, "too_small");

      await jupiter.get("/vault", token).catch((e) => {
        if (e instanceof JupiterError && e.status === 404) return jupiter.get("/vault/register", token);
        throw e;
      });
      const r = await jupiter.post(
        "/deposit/craft",
        { inputMint: mint, outputMint: USDC, userAddress: wallet, amount: String(units), orderType: "price", orderSubType: "single" },
        token,
      );
      return { transaction: text(r.transaction), requestId: text(r.requestId), amount: String(units), tokens, nowUsd, valueUsd, stopPriceUsd };
    }

    case "place": {
      const r = await jupiter
        .post(
          "/orders/price",
          {
            orderType: "single",
            depositRequestId: ask.requestId,
            depositSignedTx: ask.signedTransaction,
            userPubkey: wallet,
            inputMint: mint,
            outputMint: USDC,
            inputAmount: ask.amount,
            triggerMint: mint,
            triggerCondition: "below",
            triggerPriceUsd: stopPriceUsd,
            expiresAt: (now + STOP_DAYS * 86_400) * 1000,
          },
          token,
        )
        .catch((e) => {
          // The tokens may already have moved, so this must not look like a plain failure.
          if (e instanceof JupiterError && (e.status === 0 || e.status >= 500)) throw new StopRefused(502, "unsure");
          throw e;
        });
      return { order: String(r.id ?? ""), tx: String(r.txSignature ?? ""), confirmed: r.depositConfirmed === true };
    }
  }
}

function text(x: unknown): string {
  if (typeof x !== "string" || !x) throw new JupiterError(502);
  return x;
}

/** What the page is told when Jupiter says no. */
export function explain(e: JupiterError): StopRefused {
  if (e.status === 401) return new StopRefused(401, "sign_in_again");
  if (e.status === 429) return new StopRefused(503, "busy");
  if (/at least 10 USD/i.test(e.said)) return new StopRefused(400, "too_small");
  if (e.status >= 400 && e.status < 500) return new StopRefused(422, "refused");
  return new StopRefused(502, "failed");
}
