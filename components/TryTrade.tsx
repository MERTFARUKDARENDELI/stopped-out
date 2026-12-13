"use client";

import { useState } from "react";
import type { TriedTrade } from "../lib/trade.ts";
import { PerStop } from "./Results.tsx";
import { GECKO_API, TRADE_FIELD_ERROR, geckoPool, price, solscanTx, thinCount, tradeError, usd, when } from "./words.ts";

type State =
  | { step: "idle" }
  | { step: "running" }
  | { step: "done"; trade: TriedTrade; isSample: boolean }
  | { step: "failed"; message: string; field?: string };

/** A datetime-local value is the visitor's own time; the API wants unix seconds. */
const seconds = (local: string) => Math.floor(Date.parse(local) / 1000);

export function TryTrade() {
  const [mint, setMint] = useState("");
  const [boughtAt, setBoughtAt] = useState("");
  const [soldAt, setSoldAt] = useState("");
  const [holding, setHolding] = useState(false);
  const [amount, setAmount] = useState("100");
  const [state, setState] = useState<State>({ step: "idle" });

  async function send(body: Record<string, unknown>, isSample: boolean) {
    setState({ step: "running" });
    try {
      const res = await fetch("/api/trade", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const json = (await res.json().catch(() => null)) as { trade?: TriedTrade; error?: string; field?: string } | null;
      if (res.ok && json?.trade) setState({ step: "done", trade: json.trade, isSample });
      else if (json?.error === "bad_trade") setState({ step: "failed", message: TRADE_FIELD_ERROR[json.field ?? ""] ?? tradeError("failed"), field: json.field });
      else setState({ step: "failed", message: tradeError(json?.error ?? "failed") });
    } catch {
      setState({ step: "failed", message: tradeError("failed") });
    }
  }

  const fieldError = (name: string) =>
    state.step === "failed" && state.field === name ? (
      <span id={`${name}-error`} className="mt-1 block text-sm text-rose-600 dark:text-rose-400">
        {state.message}
      </span>
    ) : null;
  const invalid = (name: string) => state.step === "failed" && state.field === name;
  const box = "mt-1 w-full rounded-lg border border-black/20 bg-transparent px-3 py-2 text-sm dark:border-white/25";

  return (
    <section id="try-one-trade" className="mt-16 scroll-mt-8 border-t border-black/10 pt-10 dark:border-white/15">
      <h2 className="text-2xl font-semibold">Try one trade</h2>
      <p className="mt-2 text-sm opacity-80">
        Give a token, when you bought and how much. We take the price from a real trade on CoinGecko at that minute and replay it with the same ten stops.
      </p>
      <form
        className="mt-6 grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(
            {
              mint: mint.trim(),
              boughtAt: seconds(boughtAt),
              ...(holding ? {} : { soldAt: seconds(soldAt) }),
              usd: Number(amount),
            },
            false,
          );
        }}
      >
        <label className="block sm:col-span-2">
          <span className="text-sm font-medium">Token address</span>
          <input
            value={mint}
            onChange={(e) => setMint(e.target.value)}
            required
            spellCheck={false}
            autoComplete="off"
            placeholder="The token's mint address"
            aria-invalid={invalid("mint")}
            aria-describedby="mint-error"
            className={`${box} font-mono`}
          />
          {fieldError("mint")}
        </label>
        <label className="block">
          <span className="text-sm font-medium">Bought at (your time)</span>
          <input type="datetime-local" value={boughtAt} onChange={(e) => setBoughtAt(e.target.value)} required aria-invalid={invalid("boughtAt")} aria-describedby="boughtAt-error" className={box} />
          {fieldError("boughtAt")}
        </label>
        <label className="block">
          <span className="text-sm font-medium">Amount in dollars</span>
          <input type="number" inputMode="decimal" min={1} max={1_000_000} step="any" value={amount} onChange={(e) => setAmount(e.target.value)} required aria-invalid={invalid("usd")} aria-describedby="usd-error" className={box} />
          {fieldError("usd")}
        </label>
        <label className="block">
          <span className="text-sm font-medium">Sold at (your time)</span>
          <input type="datetime-local" value={soldAt} onChange={(e) => setSoldAt(e.target.value)} disabled={holding} required={!holding} aria-invalid={invalid("soldAt")} aria-describedby="soldAt-error" className={`${box} disabled:opacity-40`} />
          {fieldError("soldAt")}
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={holding} onChange={(e) => setHolding(e.target.checked)} />I still hold it
        </label>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button type="submit" disabled={state.step === "running"} className="rounded-lg bg-foreground px-4 py-2.5 font-medium text-background disabled:opacity-40">
            Replay this trade
          </button>
          <button type="button" disabled={state.step === "running"} onClick={() => send({ mint: "sample" }, true)} className="text-sm underline disabled:opacity-40">
            Or see a sample trade
          </button>
        </div>
      </form>

      <div aria-live="polite" className="mt-6">
        {state.step === "running" ? (
          <p className="text-sm opacity-80">
            <span className="mr-2 inline-block h-2 w-2 animate-pulse rounded-full bg-current" />
            Finding the price at that minute…
          </p>
        ) : null}
        {state.step === "failed" && !state.field ? (
          <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm">
            {state.message}
          </p>
        ) : null}
        {state.step === "done" ? <Tried trade={state.trade} isSample={state.isSample} /> : null}
      </div>
    </section>
  );
}

function Tried({ trade: t, isSample }: { trade: TriedTrade; isSample: boolean }) {
  return (
    <div className="rounded-lg border border-black/10 p-4 text-sm dark:border-white/15">
      <p className="font-medium">
        {isSample ? "Sample trade: " : ""}
        {usd(t.costUsd)} of {t.symbol} at {price(t.entryPrice)} on {when(t.boughtAt)}
        {t.status === "sold" && t.actualUsd !== null ? `, sold for ${usd(t.actualUsd)}${t.soldAt ? ` on ${when(t.soldAt)}` : ""}.` : ""}
        {t.status === "open" ? (t.actualUsd === null ? ". No price now." : `, worth ${usd(t.actualUsd)} now.`) : ""}
      </p>
      <div className="mt-3">
        <PerStop perStop={t.perStop} />
      </div>
      <p className="mt-2 text-xs opacity-70">
        {thinCount([t.perStop]) ? `${thinCount([t.perStop])} ` : ""}Powered by{" "}
        <a className="underline" href={GECKO_API} target="_blank" rel="noopener noreferrer">
          CoinGecko API
        </a>
        .
      </p>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 opacity-80">
        <a className="underline" href={geckoPool(t.pool)} target="_blank" rel="noopener noreferrer">
          Prices on CoinGecko
        </a>
        {!isSample ? (
          <a className="underline" href={solscanTx(t.entryTx)} target="_blank" rel="noopener noreferrer">
            The real trade we took the price from
          </a>
        ) : null}
      </p>
    </div>
  );
}
