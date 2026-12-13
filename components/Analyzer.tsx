"use client";

import { useRef, useState } from "react";
import type { Position } from "../lib/analyze.ts";
import { BuyRow, OpenNow, StopTable } from "./Results.tsx";
import { ShareCard } from "./ShareCard.tsx";
import { analyzeError, readLines, ruleKey, sampleLine, thinCount, verdict, type ReportHead } from "./words.ts";

type State =
  | { step: "idle" }
  | { step: "running"; total: number | null }
  | { step: "done" }
  | { step: "failed"; message: string };

const DEFAULT_RULE = ruleKey("fixed", 20);

export function Analyzer() {
  const [address, setAddress] = useState("");
  const [state, setState] = useState<State>({ step: "idle" });
  const [positions, setPositions] = useState<Position[]>([]);
  const [report, setReport] = useState<ReportHead | null>(null);
  const [isSample, setIsSample] = useState(false);
  const [picked, setPicked] = useState(DEFAULT_RULE);
  const running = useRef<AbortController | null>(null);

  async function run(wallet: string) {
    running.current?.abort();
    const abort = new AbortController();
    running.current = abort;
    setIsSample(wallet === "sample");
    setPositions([]);
    setReport(null);
    setPicked(DEFAULT_RULE);
    setState({ step: "running", total: null });
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet }),
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setState({ step: "failed", message: analyzeError(body?.error ?? "failed") });
        return;
      }
      let ended = false;
      for await (const e of readLines(res.body)) {
        if (abort.signal.aborted) return;
        if (e.type === "total") setState({ step: "running", total: e.count });
        else if (e.type === "position") setPositions((ps) => [...ps, e.position]);
        else if (e.type === "report") {
          ended = true;
          setReport(e.report);
          setState({ step: "done" });
        } else if (e.type === "error") {
          ended = true;
          setState({ step: "failed", message: analyzeError(e.error) });
        }
      }
      // The connection closed without a report or an error: never keep loading forever.
      if (!ended && !abort.signal.aborted) setState({ step: "failed", message: analyzeError("cut_off") });
    } catch {
      if (!abort.signal.aborted) setState({ step: "failed", message: analyzeError("failed") });
    }
  }

  const busy = state.step === "running";
  const fixed20 = report?.summary.find((s) => s.kind === "fixed" && s.stop === 20);
  const days = report?.window.days;
  const pickedSummary = report?.summary.find((s) => ruleKey(s.kind, s.stop) === picked);

  return (
    <div>
      <form
        className="mt-8 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          const wallet = address.trim();
          if (wallet) run(wallet);
        }}
      >
        <label htmlFor="wallet" className="sr-only">
          Solana wallet address
        </label>
        <input
          id="wallet"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Paste a Solana wallet address"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-lg border border-black/20 bg-transparent px-3 py-2.5 font-mono text-sm dark:border-white/25"
        />
        <button type="submit" disabled={busy || !address.trim()} className="rounded-lg bg-foreground px-4 py-2.5 font-medium text-background disabled:opacity-40">
          Check my buys
        </button>
      </form>
      <p className="mt-3 text-sm">
        No wallet to hand?{" "}
        <button type="button" onClick={() => run("sample")} disabled={busy} className="underline disabled:opacity-40">
          Try a sample wallet
        </button>{" "}
        or <a href="#try-one-trade" className="underline">try one trade</a>. Nothing to connect, nothing to sign.
      </p>

      <div aria-live="polite" className="mt-8">
        {state.step === "running" ? (
          <p className="text-sm opacity-80">
            <span className="mr-2 inline-block h-2 w-2 animate-pulse rounded-full bg-current" />
            {state.total === null
              ? "Reading the wallet's trades from CoinGecko and checking them against Solana…"
              : `Replayed ${positions.length} of ${state.total} buys. A busy wallet can take a minute.`}
          </p>
        ) : null}
        {state.step === "failed" ? (
          <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm">
            {state.message}
          </p>
        ) : null}
      </div>

      {(positions.length > 0 || report) && (
        <div className="mt-4">
          <p className="text-sm opacity-70">
            {isSample && report ? sampleLine(report.window.to) : "This wallet."}
            {days ? ` Buys from the last ${days} days.` : ""}
          </p>
          {fixed20 ? <p className="mt-2 text-2xl font-semibold leading-snug">{verdict(fixed20)}</p> : null}
          {report ? <OpenNow items={report.openNow} wallet={isSample ? null : report.wallet} /> : null}
          {report ? <StopTable summary={report.summary} picked={picked} onPick={setPicked} thin={thinCount(positions.map((p) => p.perStop))} /> : null}
          <section className="mt-10">
            <h2 className="text-lg font-semibold">Each buy</h2>
            <p className="mt-1 text-sm opacity-70">Open a buy to see all ten stops and where the numbers come from.</p>
            <ul className="mt-3 divide-y divide-black/10 rounded-lg border border-black/10 dark:divide-white/15 dark:border-white/15">
              {positions.map((p) => (
                <BuyRow key={`${p.buyTx}-${p.mint}`} p={p} picked={picked} isSample={isSample} />
              ))}
            </ul>
          </section>
          {report ? <Left report={report} /> : null}
          {pickedSummary ? <ShareCard summary={pickedSummary} isSample={isSample} /> : null}
        </div>
      )}
      {state.step === "done" && positions.length === 0 ? (
        <p className="mt-4 rounded-lg border border-black/10 px-4 py-3 text-sm dark:border-white/15">
          We found no buys we could replay in the last {days ?? 90} days. Try one trade below instead.
        </p>
      ) : null}
    </div>
  );
}

const LEFT_OUT: Record<string, string> = {
  no_buy: "sold tokens we never saw bought (airdrops or transfers)",
  too_small: "buys under $1",
  unreadable: "transactions we could not read from Solana",
  no_price: "trades with no dollar price",
  moved: "tokens that left the wallet without a sale",
  over_limit: "older buys beyond the newest 25",
  no_pool: "tokens CoinGecko has no pool for",
  no_data: "buys CoinGecko had no prices for",
};

function Left({ report }: { report: ReportHead }) {
  const { chain, excluded } = report;
  return (
    <section className="mt-8 text-sm opacity-80">
      <p>
        We checked {chain.read} transactions against Solana: {chain.matched} matched CoinGecko (same token, direction and amount), and for {chain.corrected} we used what Solana recorded.
      </p>
      {excluded.length ? (
        <p className="mt-1">
          Left out: {excluded.map((e) => `${e.count} ${LEFT_OUT[e.reason] ?? e.reason.replaceAll("_", " ")}`).join(", ")}.
        </p>
      ) : null}
    </section>
  );
}
