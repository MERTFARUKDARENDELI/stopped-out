"use client";

import { useState } from "react";
import type { Summary } from "../lib/analyze.ts";
import { KIND_NAME, signedUsd, verdict } from "./words.ts";

const SITE = "stopped-out.vercel.app";

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > width && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Draws the card as a 1200×630 picture. No wallet address is ever on it. */
function draw(s: Summary, isSample: boolean): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 1200;
  c.height = 630;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#ededed";
  ctx.font = "600 40px system-ui, sans-serif";
  ctx.fillText("Stopped Out", 72, 110);
  ctx.font = "26px system-ui, sans-serif";
  ctx.fillStyle = "#a3a3a3";
  ctx.fillText(isSample ? "Sample wallet" : "Would a stop-loss have saved me?", 72, 155);
  ctx.fillStyle = "#ededed";
  ctx.font = "600 44px system-ui, sans-serif";
  wrap(ctx, verdict(s), 1056)
    .slice(0, 5)
    .forEach((l, i) => ctx.fillText(l, 72, 250 + i * 60));
  ctx.font = "24px system-ui, sans-serif";
  ctx.fillStyle = "#a3a3a3";
  ctx.fillText(`${SITE} · Data provided by CoinGecko API`, 72, 570);
  return c;
}

export function ShareCard({ summary, isSample }: { summary: Summary; isSample: boolean }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const text = `${isSample ? "Sample wallet: " : ""}${verdict(summary)} Replayed with Stopped Out: https://${SITE}`;

  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">Share this result</h2>
      <div className="mt-3 rounded-lg bg-neutral-950 p-5 text-neutral-100 sm:p-8">
        <p className="text-sm text-neutral-400">{isSample ? "Sample wallet" : "Would a stop-loss have saved me?"}</p>
        <p className="mt-3 text-lg font-semibold leading-snug sm:text-2xl">{verdict(summary)}</p>
        <p className="mt-4 text-xs text-neutral-400">
          {KIND_NAME[summary.kind]} −{summary.stop}%: {signedUsd(summary.deltaUsd)} · {SITE} · Data provided by CoinGecko API
        </p>
      </div>
      <p className="mt-2 text-sm opacity-70">The card shows the stop picked in the table above. It never shows the wallet address.</p>
      <div className="mt-3 flex flex-wrap gap-3 text-sm">
        <button
          type="button"
          className="rounded-lg border border-black/20 px-3 py-2 dark:border-white/25"
          onClick={() => {
            const a = document.createElement("a");
            a.href = draw(summary, isSample).toDataURL("image/png");
            a.download = "stopped-out.png";
            a.click();
          }}
        >
          Download image
        </button>
        <button
          type="button"
          className="rounded-lg border border-black/20 px-3 py-2 dark:border-white/25"
          onClick={async () => {
            const ok = await navigator.clipboard.writeText(text).then(
              () => true,
              () => false,
            );
            setCopied(ok ? "yes" : "no");
            setTimeout(() => setCopied(null), 2000);
          }}
        >
          {copied === "yes" ? "Copied" : copied === "no" ? "Could not copy" : "Copy text"}
        </button>
        <a className="rounded-lg border border-black/20 px-3 py-2 dark:border-white/25" href={`https://x.com/intent/post?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">
          Post on X
        </a>
      </div>
    </section>
  );
}
