import { analyze } from "../../../lib/analyze.ts";
import { CoinGecko } from "../../../lib/coingecko.ts";
import { handleAnalyze } from "../../../lib/handler.ts";
import { coinGeckoPace, getStore, heliusPace, setting } from "../../../lib/server.ts";
import { SolanaRpc } from "../../../lib/solana.ts";

/** A busy wallet takes about a minute. */
export const maxDuration = 300;

export function POST(request: Request) {
  const apiKey = setting("COINGECKO_API_KEY");
  const heliusKey = setting("HELIUS_API_KEY");
  const url = `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`;

  return handleAnalyze(request, {
    store: getStore(),
    run:
      apiKey && heliusKey
        ? async (wallet, on, spent) => {
            const source = new CoinGecko({ apiKey, pace: coinGeckoPace, maxCalls: 600 });
            try {
              return await analyze({
                wallet,
                source,
                rpc: new SolanaRpc({ url, pace: heliusPace }),
                now: Math.floor(Date.now() / 1000),
                onTotal: on.total,
                onPosition: on.position,
              });
            } finally {
              await spent(source.calls);
            }
          }
        : null,
  });
}
