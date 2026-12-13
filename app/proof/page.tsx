import type { Metadata } from "next";
import sample from "../../fixtures/sample.json" with { type: "json" };
import { REPO, loadStudy } from "../../components/study.ts";

export const metadata: Metadata = { title: "Proof · Stopped Out" };

const share = (x: number | null) => (x === null ? "Can't tell" : `${Math.round(x)}%`);

export default function ProofPage() {
  const study = loadStudy();
  const chain = study?.chain ?? sample.chain;
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-20">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Proof</h1>
      <p className="mt-4 opacity-80">Two ways to see whether our numbers are right, and a command to check them yourself.</p>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Every trade checked against Solana</h2>
        <p className="mt-2 text-2xl font-semibold">
          {chain.matched.toLocaleString("en-US")} of {chain.read.toLocaleString("en-US")} transactions matched CoinGecko&apos;s record.
        </p>
        <p className="mt-2 text-sm opacity-80">
          Matched means the same token, the same direction and the same amount, within 0.5%. Prices are not part of this check. For the other {chain.corrected.toLocaleString("en-US")} we used what Solana itself recorded. Transactions we could not read from Solana at all are left out and counted.
          {study ? ` These are all the transactions in the Stop-Loss Study.` : " Sample wallet only, until the Stop-Loss Study has finished."}
        </p>
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Our pricing, tested on real sales</h2>
        {study ? (
          <>
            <p className="mt-2 text-sm opacity-80">
              For each real sale we pretended a stop was hit by the trade just before it, priced that stop the way we always do, and compared it with what the
              sale really made.
            </p>
            <p className="mt-3 text-2xl font-semibold">
              {study.sells.count.toLocaleString("en-US")} sales: within 2% {share(study.sells.within2Pct)} of the time, within 5% {share(study.sells.within5Pct)}.
            </p>
            <p className="mt-2 text-sm opacity-80">
              {study.sells.medianPct === null
                ? "We can't tell the middle error."
                : `In the middle case our price was ${Math.abs(Math.round(study.sells.medianPct * 10) / 10)}% too ${study.sells.medianPct < 0 ? "low" : "high"}.`}{" "}
              So our prices are rough for a single buy. We show this whether it is good or bad.
            </p>
          </>
        ) : (
          <p className="mt-2 text-sm opacity-80">This number comes from the Stop-Loss Study, which is still running.</p>
        )}
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Check it yourself</h2>
        <p className="mt-2 text-sm opacity-80">
          This compares our recorded sample with Solana itself. It needs no API keys. It checks that each buy gave the wallet that amount at that second,
          that each stop sale points to a real, successful trade of that token within 10 seconds of the stop, and that the totals add up. It does not
          recompute prices: the trade a stop points to is the lowest-priced trade of that token in the same pool in those 10 seconds, made by someone else, so it shows the price existed, not what a stop would have got.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-neutral-950 p-4 text-sm text-neutral-100">
          {`git clone ${REPO}\ncd stopped-out\nnpm install\nnpm run verify`}
        </pre>
      </section>
    </main>
  );
}
