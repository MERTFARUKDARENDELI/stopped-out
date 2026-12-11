import { createHash } from "node:crypto";
import sample from "../fixtures/sample.json" with { type: "json" };
import { isWallet } from "./address.ts";
import type { Report } from "./analyze.ts";
import type { Store } from "./store.ts";
import { reportStream, type Progress } from "./stream.ts";

/** New analyses one visitor can start in an hour. Cached answers and the sample are free. */
export const VISITOR_LIMIT = 10;
/**
 * New analyses a day for the whole site. One takes about 200 CoinGecko calls, so this is
 * 30,000 of the 500,000 calls our plan has in a month.
 */
export const DAILY_LIMIT = 150;

const HOUR = 3_600;
const DAY = 86_400;
/** Prices of open positions move, so an answer is kept for a short while only. */
const KEEP = 900;

interface Deps {
  store: Store;
  /** Null when the server has no API keys. */
  run: ((wallet: string, on: Progress) => Promise<Report>) | null;
}

const stream = (run: Parameters<typeof reportStream>[0]) =>
  new Response(reportStream(run), {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });

const replay = (report: Report) =>
  stream(async (on) => {
    on.total(report.positions.length);
    report.positions.forEach(on.position);
    return report;
  });

const refuse = (status: number, error: string, retryAfter?: number) =>
  Response.json({ error }, { status, headers: retryAfter ? { "retry-after": String(retryAfter) } : undefined });

function parse(text: string | null): Report | null {
  try {
    const r = text && (JSON.parse(text) as Report);
    return r && Array.isArray(r.positions) ? r : null;
  } catch {
    return null;
  }
}

/** Vercel sets these headers itself, so a visitor cannot choose them. Only a daily hash is stored. */
function visitor(request: Request, day: string): string {
  const ip = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  return createHash("sha256").update(`${day}|${ip}`).digest("hex").slice(0, 24);
}

/** Body: {"wallet": "<address>"}, or {"wallet": "sample"} for recorded data that needs no keys. */
export async function handleAnalyze(request: Request, { store, run }: Deps): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { wallet?: unknown } | null;
  const wallet = body?.wallet;

  if (wallet === "sample") return replay(sample as unknown as Report);
  if (!isWallet(wallet)) return refuse(400, "not_a_wallet");
  if (!run) return refuse(503, "not_configured");

  const key = `report:1:${wallet}`;
  const kept = parse(await store.get(key));
  if (kept) return replay(kept);

  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  if ((await store.hit(`visitor:${visitor(request, day)}`, HOUR)) > VISITOR_LIMIT) return refuse(429, "too_many", HOUR);
  if ((await store.hit(`day:${day}`, DAY)) > DAILY_LIMIT) {
    return refuse(429, "daily_limit", Math.ceil((Date.parse(day) + DAY * 1000 - now) / 1000));
  }

  return stream(async (on) => {
    const report = await run(wallet, on);
    const gaps = report.excluded.some((x) => x.reason === "no_data" || x.reason === "unreadable");
    if (!gaps) await store.set(key, JSON.stringify(report), KEEP);
    return report;
  });
}
