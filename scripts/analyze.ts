/**
 * Runs the full stop-loss analysis on real wallets.
 * Reads addresses from the command line or from probe-output/wallets.txt.
 * Writes probe-output/analysis.json. Keys are never printed or saved.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { analyze, type Report } from "../lib/analyze.ts";
import { CoinGecko } from "../lib/coingecko.ts";
import { SolanaRpc } from "../lib/solana.ts";

const LIST = "probe-output/wallets.txt";
const OUT = "probe-output/analysis.json";
const args = process.argv.slice(2);
const wallets = args.length
  ? args
  : existsSync(LIST)
    ? readFileSync(LIST, "utf8").split(/\s+/).filter(Boolean)
    : [];
const env = (name: string) => process.env[name]?.trim() ?? "";
const reason = (e: unknown) => (e instanceof Error ? e.message : "unknown error");

async function keyCheck(name: string, value: string, test: () => Promise<number>) {
  if (!value) return console.log(`  MISSING  ${name}`);
  try {
    const status = await test();
    console.log(status === 200 ? `  OK       ${name}` : `  ERROR    ${name}: status ${status}`);
  } catch (e) {
    // Only the error type: the message may hold an address with a key in it.
    console.log(`  ERROR    ${name}: ${e instanceof Error ? e.name : "connection"}`);
  }
}

console.log("Keys");
const jupiter = env("JUPITER_API_KEY");
const redisUrl = env("UPSTASH_REDIS_REST_URL");
const redisToken = env("UPSTASH_REDIS_REST_TOKEN");
const helius = env("HELIUS_API_KEY");
const coingecko = env("COINGECKO_API_KEY");
const heliusUrl = `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(helius)}`;
const signal = () => AbortSignal.timeout(15_000);

await keyCheck("CoinGecko", coingecko, async () =>
  (await fetch("https://pro-api.coingecko.com/api/v3/ping", { headers: { "x-cg-pro-api-key": coingecko }, signal: signal() })).status);
await keyCheck("Helius", helius, async () =>
  (await fetch(heliusUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }),
    signal: signal(),
  })).status);
await keyCheck("Jupiter", jupiter, async () =>
  (await fetch(
    "https://api.jup.ag/swap/v2/order?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=100000000",
    { headers: { "x-api-key": jupiter }, signal: signal() },
  )).status);
await keyCheck("Upstash", redisUrl && redisToken, async () =>
  (await fetch(`${redisUrl.replace(/\/$/, "")}/ping`, { headers: { authorization: `Bearer ${redisToken}` }, signal: signal() })).status);

if (!coingecko || !helius) {
  console.error("\nThe CoinGecko and Helius keys are needed.");
  process.exit(1);
}

mkdirSync("probe-output", { recursive: true });
const done: (Report & { seconds: number; cgCalls: number; rpcCalls: number })[] = [];
for (const wallet of wallets) {
  console.log(`\n${wallet.slice(0, 4)}…${wallet.slice(-4)}`);
  const source = new CoinGecko({ apiKey: coingecko });
  const rpc = new SolanaRpc({ url: heliusUrl });
  const started = Date.now();
  let seen = 0;
  try {
    const r = await analyze({
      wallet,
      source,
      rpc,
      now: Math.floor(started / 1000),
      onPosition: () => process.stdout.write(++seen === 1 ? "  buys: ." : "."),
    });
    const seconds = (Date.now() - started) / 1000;
    done.push({ ...r, seconds, cgCalls: source.calls, rpcCalls: rpc.calls });
    writeFileSync(OUT, JSON.stringify(done, null, 1));
    console.log(`${seen ? "\n" : ""}  ${r.positions.length} buys, ${seconds.toFixed(0)} s, ${source.calls} CoinGecko calls, ${rpc.calls} Solana calls`);
    for (const s of r.summary.filter((x) => x.stop === 20)) {
      console.log(`  ${s.kind.padEnd(8)} -20%  saved ${s.saved}, too early ${s.tooEarly}, untouched ${s.untouched}, unknown ${s.unknown}, difference $${s.deltaUsd.toFixed(2)}`);
    }
    if (r.excluded.length) console.log(`  left out: ${r.excluded.map((x) => `${x.reason} ${x.count}`).join(", ")}`);
  } catch (e) {
    console.log(`  ERROR    ${reason(e)}`);
  }
}
console.log(`\nDone: ${done.length} of ${wallets.length} wallets. Results are in ${OUT}.`);
