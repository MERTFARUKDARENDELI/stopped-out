import { MemoryStore, RedisStore, withFallback, type Store } from "./store.ts";

/** Settings and the shared store. Server only. */
export const setting = (name: string) => process.env[name]?.trim() ?? "";

/** One server answers many visitors, and all of them share the limits of our two plans. */
export const coinGeckoPace = { next: 0 };
export const heliusPace = { next: 0 };

const memory = new MemoryStore();
let store: Store | undefined;

export function getStore(): Store {
  const url = setting("UPSTASH_REDIS_REST_URL");
  const token = setting("UPSTASH_REDIS_REST_TOKEN");
  return (store ??= url && token ? withFallback(new RedisStore({ url, token }), memory) : memory);
}
