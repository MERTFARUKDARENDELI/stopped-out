import { CoinGecko } from "../../../lib/coingecko.ts";
import { handleTrade } from "../../../lib/handler.ts";
import { coinGeckoPace, getStore, setting } from "../../../lib/server.ts";
import { tryTrade } from "../../../lib/trade.ts";

export const maxDuration = 120;

export function POST(request: Request) {
  const apiKey = setting("COINGECKO_API_KEY");
  return handleTrade(request, {
    store: getStore(),
    run: apiKey
      ? async (trade, spent) => {
          const source = new CoinGecko({ apiKey, pace: coinGeckoPace, maxCalls: 100 });
          try {
            return await tryTrade({ ...trade, source, now: Math.floor(Date.now() / 1000) });
          } finally {
            await spent(source.calls);
          }
        }
      : null,
  });
}
