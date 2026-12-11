import { Analyzer } from "../components/Analyzer.tsx";
import { TryTrade } from "../components/TryTrade.tsx";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-20">
      <h1 className="text-4xl font-semibold tracking-tight">Stopped Out</h1>
      <p className="mt-4 text-lg">Would a stop-loss have saved you money, or sold you too early?</p>
      <p className="mt-2 text-sm opacity-70">
        Paste a Solana wallet. We replay the tokens it really bought with ten stop-losses and show what each would have done. We don&apos;t name a best
        stop and we don&apos;t predict anything.
      </p>
      <Analyzer />
      <TryTrade />
      <footer className="mt-16 border-t border-black/10 pt-6 text-sm opacity-70 dark:border-white/15">
        Data provided by{" "}
        <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">
          CoinGecko API
        </a>
        . Transactions checked against Solana. Not financial advice.
      </footer>
    </main>
  );
}
