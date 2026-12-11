import sample from "../../../fixtures/sample.json" with { type: "json" };
import { isWallet } from "../../../lib/address.ts";
import { analyze, type Report } from "../../../lib/analyze.ts";
import { CoinGecko } from "../../../lib/coingecko.ts";
import { SolanaRpc } from "../../../lib/solana.ts";
import { reportStream } from "../../../lib/stream.ts";

/** A busy wallet takes about a minute. */
export const maxDuration = 300;

const stream = (body: ReadableStream) =>
  new Response(body, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });

/** Body: {"wallet": "<address>"}, or {"wallet": "sample"} for recorded data that needs no keys. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { wallet?: unknown } | null;
  const wallet = body?.wallet;

  if (wallet === "sample") {
    return stream(
      reportStream(async (on) => {
        const report = sample as unknown as Report;
        on.total(report.positions.length);
        report.positions.forEach(on.position);
        return report;
      }),
    );
  }
  if (!isWallet(wallet)) return Response.json({ error: "not_a_wallet" }, { status: 400 });

  const apiKey = process.env.COINGECKO_API_KEY?.trim();
  const heliusKey = process.env.HELIUS_API_KEY?.trim();
  if (!apiKey || !heliusKey) return Response.json({ error: "not_configured" }, { status: 503 });

  return stream(
    reportStream((on) =>
      analyze({
        wallet,
        source: new CoinGecko({ apiKey }),
        rpc: new SolanaRpc({ url: `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}` }),
        now: Math.floor(Date.now() / 1000),
        onTotal: on.total,
        onPosition: on.position,
      }),
    ),
  );
}
