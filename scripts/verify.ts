/**
 * Checks the recorded sample against Solana itself. Needs no keys: npm run verify
 */
import { readFileSync } from "node:fs";
import type { Report } from "../lib/analyze.ts";
import { checkReport } from "../lib/proof.ts";
import { SolanaRpc } from "../lib/solana.ts";

const report = JSON.parse(readFileSync("fixtures/sample.json", "utf8")) as Report;
const rpc = new SolanaRpc({ url: "https://api.mainnet-beta.solana.com", minGapMs: 1_000 });

console.log(`Reading the transactions of ${report.positions.length} recorded buys from a public Solana server.`);
console.log("This takes about a minute.\n");
try {
  let read = 0;
  const r = await checkReport(report, async (sig) => {
    const tx = await rpc.transaction(sig);
    if (++read % 10 === 0) console.log(`  ${read} transactions read`);
    return tx;
  });
  console.log(`\n${r.buys} buys: did the wallet really get these tokens, at this time?`);
  console.log(`${r.fills} stop sales: is there a real trade of that token, within 10 seconds of the stop?`);
  console.log(`${report.summary.length} totals: do they match the list of buys?\n`);
  for (const p of r.problems) console.log(`  PROBLEM  ${p}`);
  console.log(r.problems.length ? `${r.problems.length} problems found.` : "Everything matches.");
  if (r.problems.length) process.exitCode = 1;
} catch (e) {
  console.error(`Could not finish: ${e instanceof Error ? e.message : "unknown error"}. The public server may be busy; try again in a minute.`);
  process.exitCode = 1;
}
