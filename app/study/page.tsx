import type { Metadata } from "next";
import { REPO, loadStudy } from "../../components/study.ts";
import { KIND_NAME, STOPS, pct } from "../../components/words.ts";

export const metadata: Metadata = { title: "The Stop-Loss Study · Stopped Out" };

const whole = (x: number | null) => (x === null ? "Can't tell" : `${Math.round(x)}%`);

export default function StudyPage() {
  const study = loadStudy();
  const main = study?.rules.find((r) => r.kind === "fixed" && r.stop === 20);
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-20">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">The Stop-Loss Study</h1>
      <p className="mt-4 opacity-80">
        Ordinary Solana wallets, picked at random from blocks 30 days back, and the buys they really made. Would a stop-loss have left them with more money or
        less? We wrote the{" "}
        <a className="underline" href={`${REPO}/blob/main/STUDY.md`} target="_blank" rel="noopener noreferrer">
          method
        </a>{" "}
        before running it, and publish the result whichever way it comes out.
      </p>

      {!study || !main ? (
        <p className="mt-10 rounded-lg border border-black/10 px-4 py-3 dark:border-white/15">
          The study is still running. Its numbers will appear here when it has finished. If fewer than 100 wallets pass, we will not publish it.
        </p>
      ) : (
        <>
          <p className="mt-10 text-2xl font-semibold leading-snug">
            We replayed {study.buys.toLocaleString("en-US")} real buys from {study.wallets} wallets. A −20% stop helped {whole(main.helpedPct)} of them.
          </p>
          <p className="mt-2 text-sm opacity-80">
            {main.helped} wallets would have had more money, {main.hurt} less, {main.same} the same
            {main.cannotTell ? `, and for ${main.cannotTell} we can't tell` : ""}.
            {main.helpedLow !== null && main.helpedHigh !== null
              ? ` The true share is likely between ${Math.round(main.helpedLow)}% and ${Math.round(main.helpedHigh)}%.`
              : ""}
          </p>

          <section className="mt-10">
            <h2 className="text-lg font-semibold">All ten stops</h2>
            <p className="mt-1 text-sm opacity-70">Share of wallets helped, and the middle wallet&apos;s change as a share of what it spent.</p>
            <div className="mt-3 overflow-x-auto rounded-lg border border-black/10 dark:border-white/15">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-black/10 text-left dark:border-white/15">
                    <th className="px-3 py-2 font-medium">Stop</th>
                    <th className="px-3 py-2 font-medium">Wallets helped</th>
                    <th className="px-3 py-2 font-medium">Wallets hurt</th>
                    <th className="px-3 py-2 font-medium">Middle wallet</th>
                    <th className="px-3 py-2 font-medium">Buys: saved / too early / untouched / can&apos;t tell</th>
                  </tr>
                </thead>
                <tbody>
                  {(["fixed", "trailing"] as const).flatMap((kind) =>
                    STOPS.map((stop) => {
                      const r = study.rules.find((x) => x.kind === kind && x.stop === stop);
                      if (!r) return null;
                      return (
                        <tr key={`${kind}-${stop}`} className="border-b border-black/5 last:border-0 dark:border-white/10">
                          <td className="px-3 py-2 whitespace-nowrap">
                            {KIND_NAME[kind]} −{stop}%
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {whole(r.helpedPct)}
                            {r.helpedLow !== null && r.helpedHigh !== null ? (
                              <span className="block text-xs opacity-60">
                                {Math.round(r.helpedLow)}–{Math.round(r.helpedHigh)}%
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2 tabular-nums">{r.hurt}</td>
                          <td className="px-3 py-2 tabular-nums">{r.medianChangePct === null ? "Can't tell" : pct(r.medianChangePct)}</td>
                          <td className="px-3 py-2 tabular-nums">
                            {r.buys.saved} / {r.buys.tooEarly} / {r.buys.untouched} / {r.buys.unknown}
                          </td>
                        </tr>
                      );
                    }),
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="mt-10 text-sm">
            <h2 className="text-lg font-semibold">Who was looked at</h2>
            <p className="mt-2 opacity-80">
              We looked at {study.screened} wallets that bought a token on {study.sampledDay}. {study.wallets} were used across {study.tokens} tokens. Left out:{" "}
              {study.few} with fewer than 5 buys, {study.bot} with more than 200 (most likely bots), {study.thin} with too little to replay, and {study.failed} we
              could not read. Addresses are not shown.
            </p>
          </section>
        </>
      )}

      <section className="mt-10 text-sm">
        <h2 className="text-lg font-semibold">What this cannot show</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 opacity-80">
          <li>It covers about one month. Another month could look different.</li>
          <li>Busy wallets have more trades in a block, so they are more likely to be picked.</li>
          <li>Wallets that quit after fewer than 5 buys are left out, and some of them quit because they lost.</li>
          <li>The pools used to find wallets come from today&apos;s data, so tokens that vanished completely may be under-represented.</li>
          <li>People might have traded differently if they had used a stop.</li>
        </ul>
        <p className="mt-4 opacity-80">This is what happened in the past. It does not say which stop to use or what will happen next.</p>
      </section>
    </main>
  );
}
