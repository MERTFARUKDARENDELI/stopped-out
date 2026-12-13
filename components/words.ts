import type { Report, StopResult, Summary } from "../lib/analyze.ts";
import type { StreamEvent } from "../lib/stream.ts";

/** What each result is called on the page. HANDOFF.md, "What the page shows". */
export const RESULT_NAME: Record<StopResult["result"], string> = {
  saved: "Saved you",
  too_early: "Sold too early",
  untouched: "Never touched",
  unknown: "Can't tell",
};

export const STOPS = [10, 15, 20, 30, 40] as const;
export type Kind = Summary["kind"];
export const KIND_NAME: Record<Kind, string> = { fixed: "Fixed", trailing: "Trailing" };
export const ruleKey = (kind: Kind, stop: number) => `${kind}-${stop}`;

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "$1,234.50". Never a minus sign: the words around it say which way. */
export const usd = (x: number) => dollars.format(Math.abs(x));

/** "+$3.20", "−$3.20" or "$0.00". */
export function signedUsd(x: number): string {
  if (Math.abs(x) < 0.005) return usd(0);
  return `${x > 0 ? "+" : "−"}${usd(x)}`;
}

const small = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });

/** A token price, which can be a tiny number: "$0.004984", "$0.0000000001234". Never written with an exponent. */
export function price(x: number): string {
  if (x >= 1) return dollars.format(x);
  return `$${small.format(x)}`;
}

export function pct(x: number): string {
  const r = Math.round(x * 10) / 10;
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r)}%`;
}

const times = (n: number) => (n === 1 ? "once" : `${n} times`);

/** The one sentence at the top of a result, for one rule. It says what happened; it never says what to do. */
export function verdict(s: Summary): string {
  const name = `A ${s.kind === "trailing" ? "trailing " : ""}−${s.stop}% stop`;
  const total = s.saved + s.tooEarly + s.untouched + s.unknown;
  const counted = total - s.unknown;
  if (!counted) return `We can't tell what a${name.slice(1)} would have done to these buys.`;
  const money =
    Math.abs(s.deltaUsd) < 0.005
      ? `${name} would have made no difference in dollars.`
      : `${name} would have ${s.deltaUsd > 0 ? "saved" : "cost"} you ${usd(s.deltaUsd)}.`;
  const parts: string[] = [];
  if (s.saved) parts.push(`saved you ${times(s.saved)}`);
  if (s.tooEarly) parts.push(`sold too early ${times(s.tooEarly)}`);
  const acts = parts.length ? `It ${parts.join(" and ")}` : "It never sold anything";
  const rest = s.untouched ? `; the price never reached it ${times(s.untouched)}` : "";
  const unknown = s.unknown ? ` We can't tell for ${s.unknown} ${s.unknown === 1 ? "buy" : "buys"}.` : "";
  return `${money} ${acts}${rest}.${unknown}`;
}

/** The stops an open token has already fallen through: "A −10% or −15% stop would already have sold it." */
export function openNowLine(stopsHit: number[]): string {
  if (!stopsHit.length) return "None of the stops would have sold it yet.";
  const names = stopsHit.map((s) => `−${s}%`);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
  return `A ${list} stop would already have sold it.`;
}

/** What the page says when the analysis endpoint refuses, before or during the stream. */
export function analyzeError(code: string): string {
  switch (code) {
    case "not_a_wallet":
      return "This is not a Solana address.";
    case "too_many":
      return "You have run 10 analyses this hour. Try later, or look at the sample wallet.";
    case "daily_limit":
      return "Today's analyses are used up. The sample wallet still works.";
    case "not_configured":
      return "The server has no API keys right now. The sample wallet still works.";
    case "busy":
      return "Too many people are checking right now. Try again in a minute.";
    case "cut_off":
      return "The answer stopped before it was complete. Try again.";
    default:
      return "Something went wrong. Try again later, or look at the sample wallet.";
  }
}

export function tradeError(code: string): string {
  switch (code) {
    case "no_pool":
      return "CoinGecko does not know this token.";
    case "no_price_then":
      return "We found no trade of this token around that time.";
    case "too_many":
      return "You have tried 30 trades this hour. Try later.";
    case "daily_limit":
    case "busy":
      return analyzeError(code);
    default:
      return "Something went wrong. Try again later.";
  }
}

export const TRADE_FIELD_ERROR: Record<string, string> = {
  mint: "This is not a token address.",
  boughtAt: "Pick a time in the last 90 days.",
  soldAt: "The sale must come after the buy, and not in the future.",
  usd: "Give an amount in dollars.",
};

/** Reads a stream of JSON lines as it arrives. */
export async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = done ? "" : lines.pop()!;
    for (const line of lines) if (line.trim()) yield JSON.parse(line) as StreamEvent;
    if (done) return;
  }
}

export type ReportHead = Omit<Report, "positions">;

export const solscanTx = (tx: string) => `https://solscan.io/tx/${encodeURIComponent(tx)}`;
export const solscanToken = (mint: string) => `https://solscan.io/token/${encodeURIComponent(mint)}`;
/** The link the CoinGecko attribution guide asks for next to the data. */
export const GECKO_API = "https://www.coingecko.com/en/api?utm_source=stopped-out&utm_medium=referral";
export const geckoPool = (pool: string) => `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(pool)}`;

export function when(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** What the page says when placing a stop fails. Null: say nothing, the visitor closed the wallet. */
export function stopError(code: string): string | null {
  switch (code) {
    case "cancelled":
      return null;
    case "unsure":
      return "We did not get an answer. Check your orders on jup.ag before trying again.";
    case "sign_in_again":
      return "That took too long. Start again.";
    case "not_below_price":
      return "The stop must be below the price now.";
    case "too_small":
      return "Jupiter takes orders from $10.";
    case "no_tokens":
      return "This wallet does not hold the token.";
    case "no_account":
      return "This wallet has no Solana account.";
    case "no_price":
      return "There is no price for this token now.";
    case "refused":
      return "Jupiter does not accept an order for this token.";
    default:
      return "Try again later, or set it on jup.ag.";
  }
}

/**
 * Where a stop would sit along the candles: flat for a fixed stop, following the highest price so
 * far for a trailing one. For drawing only; the replay itself decides what happened.
 */
export function stopLine(candles: number[][], entry: number, kind: Kind, stop: number): number[] {
  const keep = 1 - stop / 100;
  let peak = entry;
  return candles.map((c) => {
    if (kind === "fixed") return entry * keep;
    const line = peak * keep;
    peak = Math.max(peak, c[2]);
    return line;
  });
}

/** What the stop's sale brings in. Money from earlier sales is named too, or the total would not add up. */
/** "Sample wallet: a real wallet recorded on 11 Dec 2026.", dated from the record itself (UTC). */
export function sampleLine(recordedAt: string): string {
  const day = new Date(recordedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `Sample wallet: a real wallet recorded on ${day}.`;
}

/** How every stop sale on the page is priced. Shown under the totals, so the guess is never hidden. */
export const STOP_SALE_RULE = "A stop's sale is priced at the worst trade of the next 10 seconds, minus 1% for costs.";

/** "−$13.28 if each sale cost 2%, −$27.00 at 5%", or null when there is nothing to add. */
export function costlier(s: Pick<Summary, "deltaUsd" | "deltaAt2PctUsd" | "deltaAt5PctUsd">): string | null {
  if (typeof s.deltaAt2PctUsd !== "number" || Math.abs(s.deltaAt2PctUsd - s.deltaUsd) < 0.005) return null;
  const at5 = typeof s.deltaAt5PctUsd === "number" ? `, ${signedUsd(s.deltaAt5PctUsd)} at 5%` : "";
  return `${signedUsd(s.deltaAt2PctUsd)} if each sale cost 2%${at5}`;
}

/** The study's main result in one sentence, as shares of wallets (not of buys). Null until it has finished. */
export function studyLine(
  study: { wallets: number; rules: { kind: string; stop: number; helpedPct: number | null; hurt: number }[] } | null,
): string | null {
  const main = study?.rules.find((r) => r.kind === "fixed" && r.stop === 20);
  if (!study || !main || main.helpedPct === null || !study.wallets) return null;
  const hurt = Math.round((main.hurt / study.wallets) * 100);
  return `In our study of ${study.wallets.toLocaleString("en-US")} Solana wallets that made 5 to 200 buys in a month, a fixed −20% stop would have left ${Math.round(main.helpedPct)}% of them with more money and ${hurt}% with less.`;
}

export function stopSale(r: Pick<StopResult, "soldBeforeUsd" | "triggeredAt">, fillUsd: number, at = r.triggeredAt ? ` on ${when(r.triggeredAt)}` : ""): string {
  const before = r.soldBeforeUsd ?? 0;
  if (before <= 0) return `It would have sold for ${usd(fillUsd)}${at}.`;
  return `You had already got ${usd(before)} from selling part of it. The stop would have sold the rest for ${usd(fillUsd)}${at}: ${usd(before + fillUsd)} in all.`;
}


/** A stop's sale bigger than all the trading in its 10 seconds would likely have sold lower than we priced it. */
export function thinSale(r: Pick<StopResult, "fillUsd" | "windowUsd">): string | null {
  if (r.fillUsd === undefined || r.windowUsd === undefined || r.fillUsd <= r.windowUsd) return null;
  return `This sale (${usd(r.fillUsd)}) is bigger than everything traded in those 10 seconds (${usd(r.windowUsd)}), so it would likely have got less.`;
}

/** How many stop sales were bigger than their market. Null when no sale says what traded. */
export function thinCount(perStops: Record<string, Pick<StopResult, "fillUsd" | "windowUsd">>[]): string | null {
  const measured = perStops.flatMap((p) => Object.values(p)).filter((r) => r.fillUsd !== undefined && r.windowUsd !== undefined);
  if (!measured.length) return null;
  const thin = measured.filter((r) => thinSale(r)).length;
  if (!thin) return "Every stop sale is smaller than what traded in its 10 seconds.";
  return thin === 1
    ? `1 of ${measured.length} stop sales is bigger than everything traded in its 10 seconds, so its price is the least certain.`
    : `${thin} of ${measured.length} stop sales are bigger than everything traded in their 10 seconds, so their prices are the least certain.`;
}
