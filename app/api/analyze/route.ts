import { analyze } from "../../../lib/analyze.ts";
import { CoinGecko } from "../../../lib/coingecko.ts";
import { handleAnalyze } from "../../../lib/handler.ts";
import { SolanaRpc } from "../../../lib/solana.ts";
import { MemoryStore, RedisStore, withFallback, type Store } from "../../../lib/store.ts";

/** A busy wallet takes about a minute. */
export const maxDuration = 300;

const setting = (name: string) => process.env[name]?.trim() ?? "";

const memory = new MemoryStore();
let store: Store | undefined;
function getStore(): Store {
  const url = setting("UPSTASH_REDIS_REST_URL");
  const token = setting("UPSTASH_REDIS_REST_TOKEN");
  return (store ??= url && token ? withFallback(new RedisStore({ url, token }), memory) : memory);
}

export function POST(request: Request) {
  const apiKey = setting("COINGECKO_API_KEY");
  const heliusKey = setting("HELIUS_API_KEY");
  const url = `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`;

  return handleAnalyze(request, {
    store: getStore(),
    run:
      apiKey && heliusKey
        ? (wallet, on) =>
            analyze({
              wallet,
              source: new CoinGecko({ apiKey, maxCalls: 600 }),
              rpc: new SolanaRpc({ url }),
              now: Math.floor(Date.now() / 1000),
              onTotal: on.total,
              onPosition: on.position,
            })
        : null,
  });
}
