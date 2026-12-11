"use client";

import { useEffect, useState } from "react";
import { StopError, findWallets, openWallet, placeStop, prepareStop, type ReadyStop, type Signer, type StandardWallet } from "../lib/wallet.ts";
import { price, solscanTx, stopError, usd } from "./words.ts";

type Step =
  | { at: "closed" }
  | { at: "pick" }
  | { at: "price"; signer: Signer }
  | { at: "working"; what: string }
  | { at: "confirm"; ready: ReadyStop }
  | { at: "placed"; tx: string; confirmed: boolean }
  /** The order may exist. The button stays hidden: the visitor checks jup.ag instead. */
  | { at: "unsure" };

const fail = (e: unknown) => stopError(e instanceof StopError ? e.code : "failed");

/**
 * "Set this stop" for one token the analyzed wallet still holds. The visitor picks the price; we
 * never suggest one. Only the analyzed wallet itself can sign.
 */
export function SetStop({ wallet, mint, symbol, priceUsd }: { wallet: string; mint: string; symbol: string; priceUsd: number }) {
  const [step, setStep] = useState<Step>({ at: "closed" });
  const [wallets, setWallets] = useState<StandardWallet[]>([]);
  const [stopPrice, setStopPrice] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => (step.at === "pick" ? findWallets(setWallets) : undefined), [step.at]);

  async function connect(w: StandardWallet) {
    setError(null);
    setStep({ at: "working", what: `Waiting for ${w.name}…` });
    try {
      const signer = await openWallet(w);
      if (signer.address !== wallet) {
        setError("That is a different wallet from the one we analyzed. Only the wallet that holds the tokens can set this stop.");
        setStep({ at: "pick" });
        return;
      }
      setStep({ at: "price", signer });
    } catch (e) {
      setError(fail(e));
      setStep({ at: "pick" });
    }
  }

  async function prepare(signer: Signer) {
    const stopPriceUsd = Number(stopPrice);
    if (!(stopPriceUsd > 0)) {
      setError("Give the price per token, in dollars, at which to sell.");
      return;
    }
    setError(null);
    setStep({ at: "working", what: "Your wallet asks you to sign a message to sign in at Jupiter. Nothing moves yet." });
    try {
      setStep({ at: "confirm", ready: await prepareStop({ signer, mint, stopPriceUsd }) });
    } catch (e) {
      setError(fail(e));
      setStep({ at: "price", signer });
    }
  }

  async function place(ready: ReadyStop) {
    setError(null);
    setStep({ at: "working", what: "Your wallet asks you to sign. When you do, the tokens move and the order starts." });
    try {
      const { tx, confirmed } = await placeStop(ready);
      setStep({ at: "placed", tx, confirmed });
    } catch (e) {
      const code = e instanceof StopError ? e.code : "failed";
      setError(fail(e));
      // After "unsure" the order may exist: never offer the same button again.
      setStep(code === "unsure" ? { at: "unsure" } : code === "sign_in_again" ? { at: "price", signer: ready.signer } : { at: "confirm", ready });
    }
  }

  const button = "rounded-lg border border-black/20 px-3 py-1.5 text-sm dark:border-white/25 disabled:opacity-40";

  return (
    <div className="w-full">
      {step.at === "closed" ? (
        <button type="button" className={button} onClick={() => setStep({ at: "pick" })}>
          Set this stop
        </button>
      ) : null}
      {step.at === "pick" ? (
        <div className="mt-2 space-y-2 text-sm">
          <p>Connect the wallet that holds {symbol}.</p>
          {wallets.length ? (
            <div className="flex flex-wrap gap-2">
              {wallets.map((w) => (
                <button key={w.name} type="button" className={`${button} flex items-center gap-2`} onClick={() => connect(w)}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- a data: icon from the wallet itself */}
                  <img src={w.icon} alt="" width={18} height={18} />
                  {w.name}
                </button>
              ))}
            </div>
          ) : (
            <p className="opacity-70">No Solana wallet found in this browser. Phantom, Solflare and Backpack work.</p>
          )}
          <button type="button" className="text-xs underline opacity-70" onClick={() => setStep({ at: "closed" })}>
            Cancel
          </button>
        </div>
      ) : null}
      {step.at === "price" ? (
        <form
          className="mt-2 flex flex-wrap items-end gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            prepare(step.signer);
          }}
        >
          <label className="block">
            <span className="block">Sell all {symbol} if the price per token falls to ($)</span>
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={0}
              value={stopPrice}
              onChange={(e) => setStopPrice(e.target.value)}
              required
              className="mt-1 w-48 rounded-lg border border-black/20 bg-transparent px-3 py-1.5 dark:border-white/25"
            />
          </label>
          <span className="block pb-2 opacity-70">Price when we looked: {price(priceUsd)}. It can be 15 minutes old.</span>
          <button type="submit" className={button}>
            Continue
          </button>
        </form>
      ) : null}
      {step.at === "working" ? <p className="mt-2 text-sm opacity-80">{step.what}</p> : null}
      {step.at === "confirm" ? (
        <div className="mt-2 space-y-2 rounded-lg border border-black/10 p-3 text-sm dark:border-white/15">
          <p>
            Sell all {step.ready.tokens.toLocaleString("en-US", { maximumFractionDigits: 4 })} {symbol} (about {usd(step.ready.valueUsd)}) if the price falls to{" "}
            {price(step.ready.stopPriceUsd)}. Now it is {price(step.ready.nowUsd)}.
          </p>
          <p>
            Your tokens move to a vault at Jupiter until then. After 7 days without a sale they come back. In a fast fall the sale can be up to 20% below the stop
            price, or not happen at all. See or cancel it on{" "}
            <a className="underline" href="https://jup.ag" target="_blank" rel="noopener noreferrer">
              jup.ag
            </a>
            .
          </p>
          <div className="flex gap-3">
            <button type="button" className={button} onClick={() => place(step.ready)}>
              Place the stop
            </button>
            <button type="button" className="text-xs underline opacity-70" onClick={() => setStep({ at: "closed" })}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {step.at === "placed" ? (
        <p className="mt-2 text-sm">
          {step.confirmed ? "The stop is placed." : "The order was sent; Solana has not confirmed it yet."}{" "}
          <a className="underline" href={solscanTx(step.tx)} target="_blank" rel="noopener noreferrer">
            See it on Solscan
          </a>{" "}
          or on{" "}
          <a className="underline" href="https://jup.ag" target="_blank" rel="noopener noreferrer">
            jup.ag
          </a>
          .
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm text-rose-600 dark:text-rose-400">
          {error}
        </p>
      ) : null}
    </div>
  );
}
