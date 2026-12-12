import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Stopped Out",
  description: "Would a stop-loss have saved you money, or sold you too early?",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <nav className="mx-auto flex w-full max-w-3xl gap-5 px-4 pt-6 text-sm sm:px-6">
          <Link href="/" className="font-semibold">
            Stopped Out
          </Link>
          <Link href="/study" className="opacity-80 hover:opacity-100">
            Study
          </Link>
          <Link href="/proof" className="opacity-80 hover:opacity-100">
            Proof
          </Link>
        </nav>
        {children}
        <footer className="mx-auto w-full max-w-3xl px-4 pb-10 text-sm opacity-70 sm:px-6">
          <div className="border-t border-black/10 pt-6 dark:border-white/15">
            Data provided by{" "}
            <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">
              CoinGecko API
            </a>
            . Transactions checked against Solana. Not financial advice.{" "}
            <a className="underline" href="https://x.com/_Stopped_Out" target="_blank" rel="noopener noreferrer">
              @_Stopped_Out on X
            </a>{" "}
            ·{" "}
            <a className="underline" href="mailto:stoppedout27@gmail.com">
              stoppedout27@gmail.com
            </a>
          </div>
        </footer>
      </body>
    </html>
  );
}
