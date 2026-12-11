/**
 * The Stop-Loss Study. STUDY.md is the method.
 *   npm run study:pick   draws the wallets from random Solana blocks. Needs no keys.
 *   npm run study        replays them. Safe to stop and start again: it continues where it left off.
 *   npm run study -- 5   stops after 5 usable wallets, to try it out.
 * Wallet addresses stay in probe-output/, which is not in git.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { analyze, type Position } from "../lib/analyze.ts";
import { CoinGecko, CoinGeckoError } from "../lib/coingecko.ts";
import { toFills } from "../lib/positions.ts";
import { SolanaRpc } from "../lib/solana.ts";
import { buyersIn, pickSome, seeded, summarize, type StudyWallet } from "../lib/study.ts";

const SEED = "stopped-out-2026-11-11";
const DAY_START = Date.UTC(2026, 10, 11) / 1000;
const DAY_END = DAY_START + 86_400;
const BLOCKS = 150;
const PER_BLOCK = 25;

const GOAL = 300;
const ENOUGH = 100;
const MIN_BUYS = 5;
const MAX_BUYS = 200;
const PER_WALLET = 10;
const MIN_REPLAYED = 3;
const AT_ONCE = 4;

const DIR = "probe-output/study";
const PICKED = `${DIR}/wallets.json`;
const LOG = `${DIR}/results.jsonl`;
const OUT = "fixtures/study.json";
/** Hand-picked wallets we already looked at while building. */
const SEEN = "probe-output/wallets.txt";
mkdirSync(DIR, { recursive: true });

async function pick() {
  if (existsSync(PICKED)) return console.log(`Already drawn: ${PICKED}`);
  const rpc = new SolanaRpc({ url: "https://api.mainnet-beta.solana.com", minGapMs: 1_500 });

  /**
   * Asks about the first slot at or after `slot` that has a block. Only "there is no block here" moves
   * on to the next slot. A bad connection must not, or a second draw would give other wallets.
   */
  async function near<T>(slot: number, ask: (slot: number) => Promise<T | null>): Promise<T> {
    let problems = 0;
    for (let s = slot; s < slot + 50; ) {
      try {
        const got = await ask(s);
        if (got !== null) return got;
        s++;
      } catch (e) {
        if (/-3200[479]/.test(String(e))) s++;
        else if (++problems === 8) throw e;
        else await new Promise((r) => setTimeout(r, 15_000));
      }
    }
    throw new Error(`No block near slot ${slot}`);
  }
  async function slotAt(time: number): Promise<number> {
    let hi = (await rpc.slot())!;
    let lo = hi - 25_000_000;
    while (hi - lo > 20) {
      const mid = Math.floor((lo + hi) / 2);
      if ((await near(mid, (s) => rpc.blockTime(s))) < time) lo = mid;
      else hi = mid;
    }
    return hi;
  }

  console.log("Finding the blocks of 11 November...");
  const first = await slotAt(DAY_START);
  const last = await slotAt(DAY_END);
  const next = seeded(SEED);
  const slots = Array.from({ length: BLOCKS }, () => first + Math.floor(next() * (last - first)));
  const found = new Set<string>();
  for (const [i, slot] of slots.entries()) {
    const txs = await near(slot, (s) => rpc.block(s));
    const buyers = buyersIn(txs).sort();
    for (const w of pickSome(buyers, PER_BLOCK, seeded(`${SEED}-${slot}`))) found.add(w);
    if ((i + 1) % 10 === 0) console.log(`  ${i + 1}/${BLOCKS} blocks, ${found.size} wallets`);
  }
  const wallets = pickSome([...found].sort(), found.size, seeded(`${SEED}-order`));
  writeFileSync(PICKED, JSON.stringify({ seed: SEED, first, last, slots, wallets }));
  console.log(`Drew ${wallets.length} wallets from ${BLOCKS} blocks.`);
}

type Line = StudyWallet & { wallet: string; buys?: number; why?: string };

function load(): Map<string, Line> {
  const done = new Map<string, Line>();
  if (!existsSync(LOG)) return done;
  for (const text of readFileSync(LOG, "utf8").split("\n")) {
    try {
      const line = JSON.parse(text) as Line;
      done.set(line.wallet, line);
    } catch {
      // An empty line, or one cut short when the program was stopped.
    }
  }
  return done;
}

async function study(goal: number) {
  const key = (name: string) => process.env[name]?.trim() ?? "";
  const apiKey = key("COINGECKO_API_KEY");
  const helius = key("HELIUS_API_KEY");
  if (!apiKey || !helius) throw new Error("COINGECKO_API_KEY or HELIUS_API_KEY is missing in .env.local");
  if (!existsSync(PICKED)) throw new Error("Run npm run study:pick first");

  const seen = new Set(existsSync(SEEN) ? readFileSync(SEEN, "utf8").split(/\s+/) : []);
  const wallets = (JSON.parse(readFileSync(PICKED, "utf8")).wallets as string[]).filter((w) => !seen.has(w));
  const done = load();
  const cg = new CoinGecko({ apiKey, maxCalls: 80_000 });
  const rpc = new SolanaRpc({ url: `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(helius)}` });

  async function one(wallet: string): Promise<Line> {
    const now = Math.floor(Date.now() / 1000);
    const got = await cg.walletTrades(wallet, { days: 30, now, maxPages: 4 });
    const buys = toFills(got.trades).filter((f) => f.side === "buy").length;
    if (buys > MAX_BUYS || !got.complete) return { wallet, status: "bot", buys };
    if (buys < MIN_BUYS) return { wallet, status: "few", buys };
    const report = await analyze({
      wallet,
      now,
      rpc,
      source: {
        walletTrades: async () => got,
        balances: (w) => cg.balances(w),
        topPool: (m) => cg.topPool(m),
        tokenSymbols: async () => new Map(),
        candles: (...a) => cg.candles(...a),
        poolTrades: (...a) => cg.poolTrades(...a),
      },
      checkSells: true,
      choose: (lots) => pickSome(lots, PER_WALLET, seeded(`${SEED}-${wallet}`)),
    });
    const lost = report.excluded.find((x) => x.reason === "no_data")?.count ?? 0;
    if (lost) return { wallet, status: "failed", buys, why: `${lost} buys without data` };
    if (report.positions.length < MIN_REPLAYED) return { wallet, status: "thin", buys };
    const positions = report.positions.map((p): Position => ({ ...p, candles: [] }));
    return { wallet, status: "used", buys, positions, chain: report.chain, sellErrors: report.sellErrors ?? [] };
  }

  const started = Date.now();
  const usedSoFar = () => wallets.filter((w) => done.get(w)?.status === "used").length;
  const before = usedSoFar();
  let failures = 0;
  let next = 0;
  async function worker() {
    while (next < wallets.length && usedSoFar() < goal && failures < 10) {
      const wallet = wallets[next++];
      const old = done.get(wallet);
      if (old && old.status !== "failed") continue;
      let line: Line;
      try {
        line = await one(wallet);
      } catch (e) {
        // Error messages of other kinds may hold an address with a key in it.
        const why = e instanceof CoinGeckoError ? `CoinGecko ${e.status}` : e instanceof Error && e.message.startsWith("Solana RPC") ? e.message : "error";
        line = { wallet, status: "failed", why };
      }
      failures = line.status === "failed" ? failures + 1 : 0;
      done.set(wallet, line);
      appendFileSync(LOG, `${JSON.stringify(line)}\n`);
      if (line.status === "failed") console.log(`  could not read a wallet: ${"why" in line ? line.why : ""}`);
      if (line.status !== "used") continue;
      const used = usedSoFar();
      const each = (Date.now() - started) / 60_000 / Math.max(1, used - before);
      console.log(`  ${used}/${goal} wallets, ${done.size} looked at, ${cg.calls} CoinGecko calls, about ${Math.ceil(each * (goal - used))} min left`);
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (failures >= 10) console.log("Stopped: ten wallets in a row could not be read. Check the connection and run it again.");

  // The first `goal` usable wallets in the drawn order, and everyone looked at before the last of them.
  const inOrder: Line[] = [];
  let used = 0;
  for (const w of wallets) {
    const line = done.get(w);
    if (!line) continue;
    inOrder.push(line);
    if (line.status === "used" && ++used === goal) break;
  }
  const summary = { ranAt: new Date().toISOString(), sampledDay: "2026-11-11", ...summarize(inOrder) };
  writeFileSync(`${DIR}/summary.json`, JSON.stringify(summary, null, 2));
  console.log(`\nLooked at ${summary.screened}: ${summary.wallets} used, ${summary.few} with few buys, ${summary.bot} too busy, ${summary.thin} with too little to replay, ${summary.failed} could not be read.`);
  const ranOut = wallets.every((w) => (done.get(w)?.status ?? "failed") !== "failed");
  if ((used >= goal || ranOut) && used >= ENOUGH) {
    writeFileSync(OUT, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`Finished. The result without addresses is in ${OUT}.`);
  } else if (ranOut) {
    console.log(`Only ${used} wallets passed, so the study is not published.`);
  } else {
    console.log("Not finished yet. Run it again to continue.");
  }
}

const arg = process.argv[2];
try {
  if (arg === "pick") await pick();
  else await study(Number(arg) > 0 ? Number(arg) : GOAL);
} catch (e) {
  console.error(e instanceof Error ? e.message : "unknown error");
  process.exitCode = 1;
}
