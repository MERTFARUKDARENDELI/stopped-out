import type { Position, StopResult, Summary } from "../lib/analyze.ts";
import { PriceChart } from "./PriceChart.tsx";
import { SetStop } from "./SetStop.tsx";
import {
  KIND_NAME,
  RESULT_NAME,
  STOPS,
  GECKO_API,
  STOP_SALE_RULE,
  costlier,
  geckoPool,
  openNowLine,
  pct,
  price,
  ruleKey,
  signedUsd,
  solscanToken,
  stopSale,
  solscanTx,
  thinSale,
  usd,
  when,
  type Kind,
  type ReportHead,
} from "./words.ts";

const KINDS: Kind[] = ["fixed", "trailing"];

const BADGE: Record<StopResult["result"], string> = {
  saved: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  too_early: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  untouched: "bg-neutral-500/10 text-neutral-600 dark:text-neutral-400",
  unknown: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
};

export function ResultBadge({ result }: { result: StopResult["result"] }) {
  return <span className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${BADGE[result]}`}>{RESULT_NAME[result]}</span>;
}

const WHY: Record<string, string> = {
  no_candles: "CoinGecko has no prices for this token in that time.",
  too_many_trades: "Too many trades at that moment to find the price the stop would have got.",
  no_price_now: "No price for this token now.",
};

export function OpenNow({ items, wallet }: { items: ReportHead["openNow"]; wallet: string | null }) {
  if (!items.length) return null;
  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">Open now</h2>
      <p className="mt-1 text-sm opacity-70">Tokens still in the wallet, against what was paid for them.</p>
      <ul className="mt-3 divide-y divide-black/10 rounded-lg border border-black/10 dark:divide-white/15 dark:border-white/15">
        {items.map((t) => (
          <li key={t.mint} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
            <span className="font-medium">{t.symbol}</span>
            <span className="tabular-nums text-sm">
              {usd(t.costUsd)} → {usd(t.nowUsd)} <span className={t.changePct < 0 ? "text-rose-600 dark:text-rose-400" : ""}>({pct(t.changePct)})</span>
            </span>
            <span className="w-full text-sm opacity-80">{openNowLine(t.stopsHit)}</span>
            {wallet ? <SetStop wallet={wallet} mint={t.mint} symbol={t.symbol} priceUsd={t.priceUsd} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** All ten stops side by side: fixed and trailing. A row picks the rule the buy list shows. */
export function StopTable({ summary, picked, onPick, thin = null }: { summary: Summary[]; picked: string; onPick: (key: string) => void; thin?: string | null }) {
  const find = (kind: Kind, stop: number) => summary.find((s) => s.kind === kind && s.stop === stop);
  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">Every stop we tried</h2>
      <p className="mt-1 text-sm opacity-70">
        Dollars each stop would have added or cost across all buys. A trailing stop moves up as the price rises. Pick one to see it on each buy below.
      </p>
      <div className="mt-3 overflow-x-auto rounded-lg border border-black/10 dark:border-white/15">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/15">
              <th className="px-3 py-2 font-medium">Stop</th>
              {KINDS.map((k) => (
                <th key={k} className="px-3 py-2 font-medium">
                  {KIND_NAME[k]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {STOPS.map((stop) => (
              <tr key={stop} className="border-b border-black/5 last:border-0 dark:border-white/10">
                <td className="px-3 py-2 tabular-nums">−{stop}%</td>
                {KINDS.map((kind) => {
                  const s = find(kind, stop);
                  const key = ruleKey(kind, stop);
                  const on = key === picked;
                  return (
                    <td key={kind} className="px-1 py-1">
                      {s ? (
                        <button
                          type="button"
                          onClick={() => onPick(key)}
                          aria-pressed={on}
                          className={`w-full rounded px-2 py-1 text-left ${on ? "bg-black/10 ring-1 ring-black/30 dark:bg-white/15 dark:ring-white/40" : "hover:bg-black/5 dark:hover:bg-white/10"}`}
                        >
                          <span className="block font-medium tabular-nums">{signedUsd(s.deltaUsd)}</span>
                          {costlier(s) ? (
                            <span className="block text-xs tabular-nums opacity-60">
                              {/* Keep a sign with its amount: a lone "−" at a line end reads as a dash. */}
                              {costlier(s)!
                                .split(/([+−]\$[\d,.]+)/)
                                .map((part, i) => (i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part))}
                            </span>
                          ) : null}
                          <span className="block text-xs opacity-70">
                            {RESULT_NAME.saved} {s.saved} · {RESULT_NAME.too_early} {s.tooEarly} · {RESULT_NAME.untouched} {s.untouched}
                            {s.unknown ? ` · ${RESULT_NAME.unknown} ${s.unknown}` : ""}
                          </span>
                        </button>
                      ) : (
                        <span className="px-2 opacity-50">Can&apos;t tell</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs opacity-70">
        {STOP_SALE_RULE} A big sale can lose more, so each total also shows what it would be at 2% and at 5%.{thin ? ` ${thin}` : ""} Powered by{" "}
        <a className="underline" href={GECKO_API} target="_blank" rel="noopener noreferrer">
          CoinGecko API
        </a>
        .
      </p>
    </section>
  );
}

/** The ten stop results of one buy. */
export function PerStop({ perStop }: { perStop: Record<string, StopResult> }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left opacity-70">
            <th className="py-1 pr-3 font-normal">Stop</th>
            {KINDS.map((k) => (
              <th key={k} className="py-1 pr-3 font-normal">
                {KIND_NAME[k]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {STOPS.map((stop) => (
            <tr key={stop}>
              <td className="py-1 pr-3 tabular-nums">−{stop}%</td>
              {KINDS.map((kind) => {
                const r = perStop[ruleKey(kind, stop)];
                return (
                  <td key={kind} className="py-1 pr-3 align-top">
                    {r ? (
                      <span className="flex flex-wrap items-center gap-x-2">
                        <ResultBadge result={r.result} />
                        {r.result === "saved" || r.result === "too_early" ? <span className="tabular-nums">{signedUsd(r.deltaUsd)}</span> : null}
                      </span>
                    ) : (
                      <ResultBadge result="unknown" />
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const STATUS: Record<Position["status"], string> = { sold: "Sold", partly_sold: "Partly sold", open: "Still held" };

/** One buy: a line with the picked rule, and the proof when opened. */
export function BuyRow({ p, picked, isSample }: { p: Position; picked: string; isSample: boolean }) {
  const r = p.perStop[picked];
  const [kind, stop] = picked.split("-");
  return (
    <li>
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-black/5 dark:hover:bg-white/5">
          <span className="min-w-20 font-medium">{p.symbol}</span>
          <span className="text-sm opacity-70">{when(p.boughtAt)}</span>
          <span className="text-sm tabular-nums">
            {usd(p.costUsd)} → {p.actualUsd === null ? "no price now" : usd(p.actualUsd)}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <ResultBadge result={r?.result ?? "unknown"} />
            {r && (r.result === "saved" || r.result === "too_early") ? <span className="text-sm tabular-nums">{signedUsd(r.deltaUsd)}</span> : null}
            <span className="text-xs opacity-50 group-open:rotate-90">▶</span>
          </span>
        </summary>
        <div className="space-y-3 border-t border-black/5 px-4 py-3 text-sm dark:border-white/10">
          <p>
            Bought {p.amount.toLocaleString("en-US", { maximumFractionDigits: 2 })} {p.symbol} at {price(p.entryPrice)} for {usd(p.costUsd)}. {STATUS[p.status]}
            {p.actualUsd === null ? "." : `: ${p.status === "open" ? "worth" : "got"} ${usd(p.actualUsd)}.`}
          </p>
          {r ? (
            <p>
              {KIND_NAME[kind as Kind]} −{stop}% stop: <strong>{RESULT_NAME[r.result]}</strong>
              {r.why ? `. ${WHY[r.why] ?? ""}` : "."} {r.fillUsd !== undefined ? stopSale(r, r.fillUsd) : null}
              {thinSale(r) ? <strong> {thinSale(r)}</strong> : null}
              {r.fillTx ? (
                <>
                  {" "}
                  <a className="font-medium underline" href={solscanTx(r.fillTx)} target="_blank" rel="noopener noreferrer">
                    The trade the stop would have sold into
                  </a>{" "}
                  is a real trade on Solana.
                </>
              ) : null}
            </p>
          ) : null}
          <PriceChart p={p} kind={kind as Kind} stop={Number(stop)} />
          {p.chainCheck === "corrected" ? <p className="opacity-70">CoinGecko and Solana did not agree on this trade, so we used what Solana recorded.</p> : null}
          <PerStop perStop={p.perStop} />
          <p className="flex flex-wrap gap-x-4 gap-y-1 opacity-80">
            <a className="underline" href={geckoPool(p.pool)} target="_blank" rel="noopener noreferrer">
              Prices on CoinGecko
            </a>
            <a className="underline" href={solscanToken(p.mint)} target="_blank" rel="noopener noreferrer">
              Token on Solscan
            </a>
            {!isSample ? (
              <a className="underline" href={solscanTx(p.buyTx)} target="_blank" rel="noopener noreferrer">
                The buy on Solscan
              </a>
            ) : null}
          </p>
        </div>
      </details>
    </li>
  );
}
