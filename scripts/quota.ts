/**
 * How much of the CoinGecko key's monthly quota is left, and whether it lasts until the site may close.
 * Prints numbers only: the key is never printed or saved.
 */
import { DAILY_CALLS } from "../lib/handler.ts";

/** The site stays open for judging until this day (UTC). */
const OPEN_UNTIL = Date.UTC(2026, 11, 22, 23, 59, 59);

const key = process.env.COINGECKO_API_KEY?.trim();
if (!key) {
  console.log("MISSING  COINGECKO_API_KEY");
  process.exit(1);
}

const res = await fetch("https://pro-api.coingecko.com/api/v3/key", {
  headers: { "x-cg-pro-api-key": key },
  signal: AbortSignal.timeout(15_000),
}).catch((e: unknown) => {
  // Only the error type: the message may hold the request with the key in it.
  console.log(`ERROR    CoinGecko: ${e instanceof Error ? e.name : "connection"}`);
  process.exit(1);
});
if (!res.ok) {
  console.log(`ERROR    CoinGecko: status ${res.status}`);
  process.exit(1);
}

const k = (await res.json()) as {
  plan?: string;
  rate_limit_request_per_minute?: number;
  monthly_call_credit?: number;
  current_total_monthly_calls?: number;
  current_remaining_monthly_calls?: number;
};
const n = (x: number | undefined) => (x === undefined ? "?" : x.toLocaleString("en-US"));
const days = Math.ceil((OPEN_UNTIL - Date.now()) / 86_400_000);
const worst = days * DAILY_CALLS;

console.log(`Plan             ${k.plan ?? "?"}, ${n(k.rate_limit_request_per_minute)} calls a minute`);
console.log(`This month       ${n(k.current_total_monthly_calls)} used of ${n(k.monthly_call_credit)}`);
console.log(`Left             ${n(k.current_remaining_monthly_calls)}`);
console.log(`Until 22 Dec     ${days} days x ${n(DAILY_CALLS)} (the site's daily cap) = ${n(worst)} at most`);
if (k.current_remaining_monthly_calls !== undefined) {
  console.log(
    k.current_remaining_monthly_calls >= worst
      ? "Enough, even if the site hits its cap every day."
      : `Not enough if the site hits its cap every day. It lasts ${Math.floor(k.current_remaining_monthly_calls / DAILY_CALLS)} such days.`,
  );
}
