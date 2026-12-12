import { createHash, randomUUID } from "node:crypto";
import sample from "../fixtures/sample.json" with { type: "json" };
import { isWallet } from "./address.ts";
import type { Position, Report } from "./analyze.ts";
import { CoinGeckoError } from "./coingecko.ts";
import { JupiterError } from "./jupiter.ts";
import { CASH } from "./positions.ts";
import type { Store } from "./store.ts";
import { StopRefused, explain, readStop, runStop, type StopDeps } from "./stop.ts";
import { reportStream, type Progress } from "./stream.ts";
import { TradeError, type Trade, type TriedTrade } from "./trade.ts";

/** New analyses one visitor can start in an hour. Cached answers and the sample are free. */
export const VISITOR_LIMIT = 10;
/** New analyses a day for the whole site. One takes about 200 CoinGecko calls. */
export const DAILY_LIMIT = 150;
/** Trying one trade takes about 30 calls, so it is allowed more often. */
export const TRADE_VISITOR_LIMIT = 30;
export const TRADE_DAILY_LIMIT = 300;
/** One stop order takes four requests. */
export const STOP_VISITOR_LIMIT = 60;
export const STOP_DAILY_LIMIT = 1_000;
/**
 * Analyses that may run at the same moment, on the whole site. They share 500 CoinGecko calls a minute
 * and Vercel stops each one after 300 seconds, so with too many at once none of them would finish.
 */
export const AT_ONCE = 6;
/** Of those, for one visitor. */
export const AT_ONCE_EACH = 2;
/** If an analysis dies without saying so, its place is free again after this. */
const PLACE_SECONDS = 330;

/**
 * CoinGecko calls a day for everything together. Our plan has 500,000 a month. The limits above
 * count requests; this counts what they really cost.
 */
export const DAILY_CALLS = 20_000;

const HOUR = 3_600;
const DAY = 86_400;
/** Prices of open positions move, so an answer is kept for a short while only. */
const KEEP = 900;

/** Reports the CoinGecko calls a piece of work made, whether or not it succeeded. */
type Spent = (calls: number) => Promise<unknown>;

interface Deps {
  store: Store;
  /** Null when the server has no API keys. */
  run: ((wallet: string, on: Progress, spent: Spent) => Promise<Report>) | null;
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

const readBody = async (request: Request) =>
  (await request.json().catch(() => null)) as Record<string, unknown> | null;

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

const today = () => new Date().toISOString().slice(0, 10);

const spentFrom = (store: Store): Spent => (calls) => store.hit(`calls:${today()}`, DAY, calls);

/** Counts a new piece of work, and refuses it when the visitor or the site has had enough. */
async function overLimit(request: Request, store: Store, kind: string, perVisitor: number, perDay: number) {
  const now = Date.now();
  const day = today();
  if ((await store.hit(`${kind}:visitor:${visitor(request, day)}`, HOUR)) > perVisitor) return refuse(429, "too_many", HOUR);
  const broke = Number(await store.get(`calls:${day}`)) >= DAILY_CALLS;
  if (broke || (await store.hit(`${kind}:day:${day}`, DAY)) > perDay) {
    return refuse(429, "daily_limit", Math.ceil((Date.parse(day) + DAY * 1000 - now) / 1000));
  }
  return null;
}

/** Body: {"wallet": "<address>"}, or {"wallet": "sample"} for recorded data that needs no keys. */
export async function handleAnalyze(request: Request, { store, run }: Deps): Promise<Response> {
  const wallet = (await readBody(request))?.wallet;

  if (wallet === "sample") return replay(sample as unknown as Report);
  if (!isWallet(wallet)) return refuse(400, "not_a_wallet");
  if (!run) return refuse(503, "not_configured");

  const key = `report:3:${wallet}`;
  const kept = parse(await store.get(key));
  if (kept) return replay(kept);

  const id = randomUUID();
  const own = `running:${visitor(request, today())}`;
  const leave = () => Promise.all([store.leave(own, id), store.leave("running", id)]);
  const place = (await store.enter(own, id, AT_ONCE_EACH, PLACE_SECONDS)) && (await store.enter("running", id, AT_ONCE, PLACE_SECONDS));
  const refused = place ? await overLimit(request, store, "analyze", VISITOR_LIMIT, DAILY_LIMIT) : refuse(503, "busy", 60);
  if (refused) {
    await leave();
    return refused;
  }

  return stream(async (on) => {
    try {
      const report = await run(wallet, on, spentFrom(store));
      const gaps = report.excluded.some((x) => x.reason === "no_data" || x.reason === "unreadable");
      if (!gaps) await store.set(key, JSON.stringify(report), KEEP);
      return report;
    } finally {
      await leave();
    }
  });
}

const isTime = (x: unknown): x is number => Number.isInteger(x);

/** Returns the trade, or the name of the field that is wrong. */
function readTrade(body: Record<string, unknown> | null, now: number): Trade | "mint" | "boughtAt" | "soldAt" | "usd" {
  const { mint, boughtAt, soldAt, usd } = body ?? {};
  if (!isWallet(mint) || CASH.has(mint)) return "mint";
  if (!isTime(boughtAt) || boughtAt > now || boughtAt < now - 90 * DAY) return "boughtAt";
  const sold = soldAt ?? undefined;
  if (sold !== undefined && (!isTime(sold) || sold <= boughtAt || sold > now)) return "soldAt";
  if (typeof usd !== "number" || !(usd >= 1 && usd <= 1_000_000)) return "usd";
  return { mint, boughtAt, ...(sold !== undefined && { soldAt: sold }), usd };
}

/**
 * The sample buy shown by "Try one trade": a sold buy whose ten stops disagree the most, the smallest of those.
 * A rule rather than a name, so a newly recorded sample needs no code change.
 */
export function pickSampleTrade(positions: Position[]): Position | undefined {
  const kinds = (p: Position) => new Set(Object.values(p.perStop).map((r) => r.result)).size;
  return positions.filter((p) => p.status === "sold").toSorted((a, b) => kinds(b) - kinds(a) || a.costUsd - b.costUsd)[0];
}

/** A recorded buy of the sample wallet, in the shape of a tried trade. */
function sampleTrade(): TriedTrade | null {
  const position = pickSampleTrade((sample as unknown as Report).positions);
  if (!position) return null;
  return Object.fromEntries(
    Object.entries({ ...position, entryTx: position.buyTx }).filter(([k]) => k !== "buyTx" && k !== "chainCheck"),
  ) as unknown as TriedTrade;
}

/** Body: {"mint", "boughtAt", "soldAt"?, "usd"}, times in unix seconds. {"mint": "sample"} needs no keys. */
export async function handleTrade(
  request: Request,
  { store, run }: { store: Store; run: ((trade: Trade, spent: Spent) => Promise<TriedTrade>) | null },
): Promise<Response> {
  const body = await readBody(request);
  if (body?.mint === "sample") {
    const trade = sampleTrade();
    return trade ? Response.json({ trade }) : refuse(503, "not_configured");
  }
  const trade = readTrade(body, Math.floor(Date.now() / 1000));
  if (typeof trade === "string") return Response.json({ error: "bad_trade", field: trade }, { status: 400 });
  if (!run) return refuse(503, "not_configured");

  const key = `trade:2:${trade.mint}:${trade.boughtAt}:${trade.soldAt ?? ""}:${trade.usd}`;
  const kept = parseTrade(await store.get(key));
  if (kept) return Response.json({ trade: kept });
  const refused = await overLimit(request, store, "trade", TRADE_VISITOR_LIMIT, TRADE_DAILY_LIMIT);
  if (refused) return refused;

  try {
    const tried = await run(trade, spentFrom(store));
    await store.set(key, JSON.stringify(tried), KEEP);
    return Response.json({ trade: tried }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof TradeError) return refuse(404, e.code);
    const status = e instanceof CoinGeckoError ? e.status : 0;
    console.error("trade failed:", status ? `CoinGecko ${status}` : e instanceof Error ? e.name : "unknown");
    return status === 429 ? refuse(503, "busy", 60) : refuse(502, "failed");
  }
}

function parseTrade(text: string | null): TriedTrade | null {
  try {
    const t = text && (JSON.parse(text) as TriedTrade);
    return t && typeof t.mint === "string" ? t : null;
  } catch {
    return null;
  }
}

/** Body: {"step": "login" | "session" | "deposit" | "place", …}. `lib/wallet.ts` is the only caller. */
export async function handleStop(
  request: Request,
  { store, run }: { store: Store; run: ((spent: Spent) => StopDeps) | null },
): Promise<Response> {
  const ask = readStop(await readBody(request));
  if (!ask) return refuse(400, "bad_request");
  if (!run) return refuse(503, "not_configured");
  const refused = await overLimit(request, store, "stop", STOP_VISITOR_LIMIT, STOP_DAILY_LIMIT);
  if (refused) return refused;

  try {
    const answer = await runStop(ask, run(spentFrom(store)));
    return Response.json(answer, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const no = e instanceof JupiterError ? explain(e) : e instanceof StopRefused ? e : new StopRefused(502, "failed");
    if (no.status >= 422) console.error(`stop ${ask.step}:`, e instanceof JupiterError ? e.message : no.code);
    return refuse(no.status, no.code);
  }
}
