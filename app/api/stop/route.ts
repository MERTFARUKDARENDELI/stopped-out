import { CoinGecko } from "../../../lib/coingecko.ts";
import { handleStop } from "../../../lib/handler.ts";
import { Jupiter } from "../../../lib/jupiter.ts";
import { coinGeckoPace, getStore, heliusPace, setting } from "../../../lib/server.ts";
import { SolanaRpc } from "../../../lib/solana.ts";

export const maxDuration = 60;

export function POST(request: Request) {
  const apiKey = setting("COINGECKO_API_KEY");
  const heliusKey = setting("HELIUS_API_KEY");
  const jupiterKey = setting("JUPITER_API_KEY");
  return handleStop(request, {
    store: getStore(),
    run:
      apiKey && heliusKey && jupiterKey
        ? (spent) => ({
            jupiter: new Jupiter({ apiKey: jupiterKey }),
            async price(mint) {
              const source = new CoinGecko({ apiKey, pace: coinGeckoPace, maxCalls: 3, maxRetries: 2 });
              try {
                return await source.price(mint);
              } finally {
                await spent(source.calls);
              }
            },
            balance: (wallet, mint) =>
              new SolanaRpc({ url: `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`, pace: heliusPace }).balanceOf(wallet, mint),
            now: Math.floor(Date.now() / 1000),
          })
        : null,
  });
}
