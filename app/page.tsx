import Link from "next/link";
import { Analyzer } from "../components/Analyzer.tsx";
import { loadStudy } from "../components/study.ts";
import { studyLine } from "../components/words.ts";
import { TryTrade } from "../components/TryTrade.tsx";

export default function Home() {
  const study = studyLine(loadStudy());
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-20">
      <h1 className="text-4xl font-semibold tracking-tight">Stopped Out</h1>
      <p className="mt-4 text-lg">Would a stop-loss have saved you money, or sold you too early?</p>
      <p className="mt-2 text-sm opacity-70">
        Paste a Solana wallet. We replay the tokens it really bought with ten stop-losses and show what each would have done. We don&apos;t name a best
        stop and we don&apos;t predict anything.
      </p>
      {study ? (
        <p className="mt-4 text-sm">
          {study}{" "}
          <Link className="underline" href="/study">
            See the study
          </Link>
        </p>
      ) : null}
      <Analyzer />
      <TryTrade />
    </main>
  );
}
