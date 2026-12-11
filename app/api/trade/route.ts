import { CoinGecko } from "../../../lib/coingecko.ts";
import { handleTrade } from "../../../lib/handler.ts";
import { getStore, setting } from "../../../lib/server.ts";
import { tryTrade } from "../../../lib/trade.ts";

export const maxDuration = 120;

export function POST(request: Request) {
  const apiKey = setting("COINGECKO_API_KEY");
  return handleTrade(request, {
    store: getStore(),
    run: apiKey
      ? (trade) =>
          tryTrade({ ...trade, source: new CoinGecko({ apiKey, maxCalls: 150 }), now: Math.floor(Date.now() / 1000) })
      : null,
  });
}
