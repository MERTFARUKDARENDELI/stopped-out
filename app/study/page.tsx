import type { Metadata } from "next";
import { REPO, loadStudy } from "../../components/study.ts";
import { KIND_NAME, RESULT_NAME, STOPS, pct } from "../../components/words.ts";

export const metadata: Metadata = { title: "The Stop-Loss Study · Stopped Out" };

const whole = (x: number | null) => (x === null ? "Can't tell" : `${Math.round(x)}%`);
const n = (x: number) => x.toLocaleString("en-US");

export default function StudyPage() {
  const study = loadStudy();
  const main = study?.rules.find((r) => r.kind === "fixed" && r.stop === 20);
  const share = (x: number) => (study ? whole((x / study.wallets) * 100) : "");
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-20">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">The Stop-Loss Study</h1>
      <p className="mt-4 opacity-80">
        Ordinary Solana wallets, picked at random from blocks 30 days back, that made 5 to 200 buys in a month, and the buys they really made. Would a stop-loss have left them with more money or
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
          <p className="mt-10 text-sm opacity-70">
            We replayed {n(study.buys)} real buys from {n(study.wallets)} wallets, in {n(study.tokens)} tokens. These are wallets that trade at a human pace, not all wallets. Trades and prices from{" "}
            <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">
              CoinGecko API
            </a>
            , checked against Solana.
          </p>
          <p className="mt-2 text-2xl font-semibold leading-snug">
            With a fixed −20% stop, {whole(main.helpedPct)} of the wallets would have had more money, {share(main.hurt)} less and {share(main.same)} the same.
          </p>
          <p className="mt-2 text-sm opacity-80">
            {main.helpedLow !== null && main.helpedHigh !== null
              ? `The likely range for the first number is ${Math.round(main.helpedLow)}% to ${Math.round(main.helpedHigh)}%, so it could be more or less than half. `
              : ""}
            {main.cannotTell ? `For ${main.cannotTell} wallets we can't tell.` : ""}
          </p>

          <section className="mt-10">
            <h2 className="text-lg font-semibold">All ten stops</h2>
            <p className="mt-1 text-sm opacity-70">
              Shares of the {n(study.wallets)} wallets, and what happened to their buys. The order is the one we tested in, not a ranking.
            </p>
            <div className="mt-3 overflow-x-auto rounded-lg border border-black/10 dark:border-white/15">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-black/10 text-left align-bottom dark:border-white/15">
                    <th className="px-3 py-2 font-medium">Stop</th>
                    <th className="px-3 py-2 font-medium">More money (likely range)</th>
                    <th className="px-3 py-2 font-medium">Less</th>
                    <th className="px-3 py-2 font-medium">Same</th>
                    <th className="px-3 py-2 font-medium">{RESULT_NAME.saved}</th>
                    <th className="px-3 py-2 font-medium">{RESULT_NAME.too_early}</th>
                    <th className="px-3 py-2 font-medium">{RESULT_NAME.untouched}</th>
                    <th className="px-3 py-2 font-medium">{RESULT_NAME.unknown}</th>
                  </tr>
                </thead>
                <tbody>
                  {(["fixed", "trailing"] as const).flatMap((kind) =>
                    STOPS.map((stop) => {
                      const r = study.rules.find((x) => x.kind === kind && x.stop === stop);
                      if (!r) return null;
                      return (
                        <tr key={`${kind}-${stop}`} className="border-b border-black/5 tabular-nums last:border-0 dark:border-white/10">
                          <td className="px-3 py-2 whitespace-nowrap">
                            {KIND_NAME[kind]} −{stop}%
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {whole(r.helpedPct)}
                            {r.helpedLow !== null && r.helpedHigh !== null ? (
                              <span className="opacity-60">
                                {" "}
                                ({Math.round(r.helpedLow)}–{Math.round(r.helpedHigh)}%)
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2">{share(r.hurt)}</td>
                          <td className="px-3 py-2">{share(r.same)}</td>
                          <td className="px-3 py-2">{n(r.buys.saved)}</td>
                          <td className="px-3 py-2">{n(r.buys.tooEarly)}</td>
                          <td className="px-3 py-2">{n(r.buys.untouched)}</td>
                          <td className="px-3 py-2">{n(r.buys.unknown)}</td>
                        </tr>
                      );
                    }),
                  )}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-sm opacity-70">
              The last four columns count buys. For every stop the middle wallet&apos;s change rounds to{" "}
              {pct(Math.round(main.medianChangePct ?? 0))}.
            </p>
          </section>

          <section className="mt-10 text-sm">
            <h2 className="text-lg font-semibold">Who was looked at</h2>
            <p className="mt-2 opacity-80">
              We looked at {n(study.screened)} wallets that bought a token on {study.sampledDay} to find {n(study.wallets)}. Of the others, {n(study.bot)} had more than 200 buys in 30 days or more trades than we could
              read, {n(study.few)} had fewer than 5 buys and {n(study.thin)} had fewer than 3 buys we could replay
              {study.failed ? `; ${n(study.failed)} could not be read` : ""}. Addresses are not shown.
            </p>
          </section>
        </>
      )}

      <section className="mt-10 text-sm">
        <h2 className="text-lg font-semibold">What this cannot show</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 opacity-80">
          <li>It covers about one month. Another month could look different.</li>
          <li>The likely range counts each wallet as separate. Many of them traded the same tokens in the same weeks, so the real range is probably wider.</li>
          <li>It says nothing about very busy wallets. Most wallets we looked at were left out for that.</li>
          <li>Busy wallets have more trades in a block, so they are more likely to be picked.</li>
          <li>Wallets that quit after fewer than 5 buys are left out, and some of them quit because they lost.</li>
          <li>People might have traded differently if they had used a stop.</li>
          <li>Only each wallet&apos;s newest 150 transactions are read.</li>
        </ul>
        <p className="mt-4 opacity-80">This is what happened in the past. It does not say which stop to use or what will happen next.</p>
      </section>
    </main>
  );
}
