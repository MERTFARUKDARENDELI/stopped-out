/** A small key-value store for cached results and visitor counts. Server only. */
export interface Store {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, seconds: number): Promise<void>;
  /** Adds `by` (one if left out) and returns the count. It starts over `seconds` after the first hit. */
  hit(key: string, seconds: number, by?: number): Promise<number>;
  /** Takes one of `max` places under `key`, if there is one left. A place is free again after `seconds`. */
  enter(key: string, id: string, max: number, seconds: number): Promise<boolean>;
  leave(key: string, id: string): Promise<void>;
}

export class MemoryStore implements Store {
  private readonly items = new Map<string, { value: string; until: number }>();
  private readonly places = new Map<string, Map<string, number>>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  get size() {
    return this.items.size;
  }
  keys() {
    return [...this.items.keys()];
  }
  delete(key: string) {
    this.items.delete(key);
  }

  async get(key: string) {
    const item = this.items.get(key);
    return item && item.until > this.now() ? item.value : null;
  }

  async set(key: string, value: string, seconds: number) {
    if (this.items.size >= 1000) this.clean();
    this.items.set(key, { value, until: this.now() + seconds * 1000 });
  }

  async hit(key: string, seconds: number, by = 1) {
    const item = this.items.get(key);
    if (!item || item.until <= this.now()) {
      await this.set(key, String(by), seconds);
      return by;
    }
    item.value = String(Number(item.value) + by);
    return Number(item.value);
  }

  async enter(key: string, id: string, max: number, seconds: number) {
    const taken = this.places.get(key) ?? new Map<string, number>();
    for (const [who, until] of taken) if (until <= this.now()) taken.delete(who);
    const ok = taken.size < max;
    if (ok) taken.set(id, this.now() + seconds * 1000);
    if (taken.size) this.places.set(key, taken);
    return ok;
  }

  async leave(key: string, id: string) {
    const taken = this.places.get(key);
    taken?.delete(id);
    if (!taken?.size) this.places.delete(key);
  }

  private clean() {
    for (const [key, item] of this.items) if (item.until <= this.now()) this.items.delete(key);
  }
}

/** Says what went wrong without naming a key or an address, so its message may be logged. */
export class StoreError extends Error {}

/** Upstash Redis over its REST API. */
export class RedisStore implements Store {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  private readonly now: () => number;

  constructor(o: { url: string; token: string; fetch?: typeof fetch; now?: () => number }) {
    this.now = o.now ?? Date.now;
    this.url = `${o.url.replace(/\/+$/, "")}/pipeline`;
    this.token = o.token;
    this.fetchFn = o.fetch ?? ((...a) => fetch(...a));
  }

  async get(key: string) {
    const [value] = await this.send([["GET", key]]);
    return typeof value === "string" ? value : null;
  }

  async set(key: string, value: string, seconds: number) {
    await this.send([["SET", key, value, "EX", seconds]]);
  }

  async hit(key: string, seconds: number, by = 1) {
    const [count] = await this.send([["INCRBY", key, by], ["EXPIRE", key, seconds, "NX"]]);
    return Number(count);
  }

  async enter(key: string, id: string, max: number, seconds: number) {
    const now = this.now();
    const [, , count] = await this.send([
      ["ZREMRANGEBYSCORE", key, "-inf", now - seconds * 1000],
      ["ZADD", key, now, id],
      ["ZCARD", key],
      ["EXPIRE", key, seconds],
    ]);
    const ok = Number(count) <= max;
    if (!ok) await this.leave(key, id);
    return ok;
  }

  async leave(key: string, id: string) {
    await this.send([["ZREM", key, id]]);
  }

  private async send(commands: (string | number)[][]): Promise<unknown[]> {
    const res = await this.fetchFn(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) throw new StoreError(`Redis status ${res.status}`);
    const replies = (await res.json()) as { result?: unknown; error?: string }[];
    if (!Array.isArray(replies)) throw new StoreError("Redis answered with something else");
    const error = replies.find((r) => r.error !== undefined)?.error;
    // Only the code Redis starts an error with, such as NOPERM: the rest may name a key.
    if (error !== undefined) throw new StoreError(`Redis refused a command: ${/^[A-Z]+\b/.exec(error)?.[0] ?? "no code"}`);
    return replies.map((r) => r.result);
  }
}

/** Uses `main`, and `spare` for any call that fails, so a database outage never takes the site down. */
export function withFallback(main: Store, spare: Store): Store {
  const or = async <T>(a: () => Promise<T>, b: () => Promise<T>) => {
    try {
      return await a();
    } catch (e) {
      console.error("store failed:", e instanceof StoreError ? e.message : e instanceof Error ? e.name : "unknown");
      return b();
    }
  };
  return {
    get: (k) => or(() => main.get(k), () => spare.get(k)),
    set: (k, v, s) => or(() => main.set(k, v, s), () => spare.set(k, v, s)),
    hit: (k, s, by) => or(() => main.hit(k, s, by), () => spare.hit(k, s, by)),
    enter: (k, id, max, s) => or(() => main.enter(k, id, max, s), () => spare.enter(k, id, max, s)),
    leave: (k, id) => or(() => main.leave(k, id), () => spare.leave(k, id)),
  };
}
