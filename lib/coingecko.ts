/**
 * CoinGecko Pro API client. Server only: never import this from a client component,
 * because it carries the API key.
 */
const BASE = "https://pro-api.coingecko.com/api/v3";
const DAY = 86_400;

/** [unix seconds, open, high, low, close, volume] */
export type Candle = [number, number, number, number, number, number];

export interface ApiTrade {
  pool_address?: string;
  pool_dex?: string;
  block_timestamp: string;
  tx_hash: string;
  tx_from_address: string;
  from_token_address: string;
  to_token_address: string;
  from_token_amount: string;
  to_token_amount: string;
  price_from_in_usd: string;
  price_to_in_usd: string;
  volume_in_usd: string;
  is_anomalous: boolean;
}

export interface Balance {
  address: string;
  symbol: string;
  balance: string | null;
  price_usd: string | null;
  value_usd: string | null;
}

export interface WalletPnl {
  total_realized_pnl_usd: string;
  total_unrealized_pnl_usd: string;
  total_tokens: number;
}

export class CoinGeckoError extends Error {
  readonly status: number;
  constructor(status: number, path: string, detail: string) {
    super(`CoinGecko ${status} on ${path}${detail ? `: ${detail}` : ""}`);
    this.name = "CoinGeckoError";
    this.status = status;
  }
}

interface Options {
  apiKey: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Gap between request starts. 130 ms keeps us under 500 requests a minute. */
  minGapMs?: number;
  maxRetries?: number;
  /** When the next request may start. Clients that share one keep the pace together. */
  pace?: { next: number };
  /** Calls this client may make in all, so one odd wallet cannot use up the monthly quota. */
  maxCalls?: number;
}

type Query = Record<string, string | number | boolean | undefined>;

export class CoinGecko {
  calls = 0;
  private readonly key: string;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minGapMs: number;
  private readonly maxRetries: number;
  private readonly maxCalls: number;
  private readonly pace: { next: number };

  constructor(o: Options) {
    if (!o.apiKey) throw new Error("The CoinGecko API key is empty");
    this.key = o.apiKey;
    this.fetchFn = o.fetch ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.minGapMs = o.minGapMs ?? 130;
    this.pace = o.pace ?? { next: 0 };
    this.maxRetries = o.maxRetries ?? 6;
    this.maxCalls = o.maxCalls ?? Infinity;
  }

  async get<T>(path: string, query: Query = {}): Promise<T> {
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    for (let attempt = 0; ; attempt++) {
      if (this.calls >= this.maxCalls) throw new CoinGeckoError(0, path, "call budget used up");
      await this.takeSlot();
      this.calls++;
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          headers: { "x-cg-pro-api-key": this.key, accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
        });
      } catch (e) {
        if (attempt >= this.maxRetries) {
          throw new CoinGeckoError(0, path, e instanceof Error ? e.name : "network error");
        }
        await this.sleep(500 * 2 ** attempt);
        continue;
      }
      if (res.ok) return (await res.json()) as T;

      const body = await res.text().catch(() => "");
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= this.maxRetries) {
        throw new CoinGeckoError(res.status, path, body.replaceAll(this.key, "[key]").slice(0, 200));
      }
      const wait = Number(res.headers.get("retry-after"));
      await this.sleep(wait > 0 ? Math.min(wait, 60) * 1000 : 1000 * 2 ** attempt);
    }
  }

  private async takeSlot(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.pace.next);
    this.pace.next = at + this.minGapMs;
    if (at > now) await this.sleep(at - now);
  }

  private async pages(path: string, query: Query, maxPages: number) {
    const trades: ApiTrade[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const r = await this.get<{
        data: { attributes: ApiTrade }[];
        meta?: { next_cursor?: string | null };
      }>(path, { ...query, per_page: 300, cursor });
      trades.push(...r.data.map((d) => d.attributes));
      cursor = r.meta?.next_cursor ?? undefined;
      if (!cursor) return { trades, complete: true };
    }
    return { trades, complete: false };
  }

  /** Wallet trades over the last `days` days. The API allows 30 days per request. */
  async walletTrades(
    wallet: string,
    opts: { days: number; now?: number; includeAnomalous?: boolean; maxPages?: number },
  ) {
    const now = opts.now ?? Math.floor(Date.now() / 1000);
    const start = now - opts.days * DAY;
    const all: ApiTrade[] = [];
    let complete = true;
    for (let to = now; to > start; to -= 30 * DAY) {
      const r = await this.pages(
        `/onchain/networks/solana/wallets/${encodeURIComponent(wallet)}/trades`,
        {
          // Both ends may be inclusive, so step one second in to avoid counting a trade twice.
          from: Math.max(start, to - 30 * DAY + 1),
          to,
          include_anomalous: opts.includeAnomalous,
        },
        opts.maxPages ?? 10,
      );
      all.push(...r.trades);
      complete &&= r.complete;
    }
    return { trades: all, complete };
  }

  async poolTrades(pool: string, from: number, to: number, token?: string, maxPages = 5) {
    return this.pages(
      `/onchain/networks/solana/pools/${encodeURIComponent(pool)}/trades/range`,
      { from, to, token },
      maxPages,
    );
  }

  /** Candles in US dollars for `token`, oldest first. */
  async candles(
    pool: string,
    token: string,
    opts: { timeframe?: "minute" | "hour"; aggregate: 1 | 5 | 15; before: number; limit?: number },
  ): Promise<Candle[]> {
    const r = await this.get<{ data: { attributes: { ohlcv_list: Candle[] } } }>(
      `/onchain/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/${opts.timeframe ?? "minute"}`,
      {
        aggregate: opts.aggregate,
        before_timestamp: opts.before,
        limit: opts.limit ?? 1000,
        currency: "usd",
        token,
      },
    );
    return r.data.attributes.ohlcv_list.slice().sort((a, b) => a[0] - b[0]);
  }

  /** The token's pools today, the one holding the most money first. */
  async pools(token: string): Promise<string[]> {
    const r = await this.get<{ data: { attributes: { address: string; reserve_in_usd?: string | null } }[] }>(
      `/onchain/networks/solana/tokens/${encodeURIComponent(token)}/pools`,
    );
    const size = (p: (typeof r.data)[number]) => Number(p.attributes.reserve_in_usd ?? 0);
    return r.data.toSorted((a, b) => size(b) - size(a)).map((p) => p.attributes.address);
  }

  /** Dollars for one token right now, or null when CoinGecko has no price. */
  async price(token: string): Promise<number | null> {
    const r = await this.get<{ data: { attributes: { token_prices: Record<string, string | null> } } }>(
      `/onchain/simple/networks/solana/token_price/${encodeURIComponent(token)}`,
    );
    const usd = Number(r.data.attributes.token_prices[token]);
    return usd > 0 ? usd : null;
  }

  /** Token symbols by address, including tokens nobody trades any more. */
  async tokenSymbols(mints: string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (let i = 0; i < mints.length; i += 30) {
      const list = mints.slice(i, i + 30).map(encodeURIComponent).join(",");
      const r = await this.get<{ data: { attributes: { address: string; symbol: string | null } }[] }>(
        `/onchain/networks/solana/tokens/multi/${list}`,
        { include_inactive_source: true },
      );
      for (const { attributes: a } of r.data) if (a.symbol) found.set(a.address, a.symbol);
    }
    return found;
  }

  async balances(wallet: string): Promise<Balance[]> {
    const r = await this.get<{ data: { attributes: { balances: Balance[] } } }>(
      `/onchain/wallets/${encodeURIComponent(wallet)}/balances`,
      { networks: "solana", sort: "value_usd_desc" },
    );
    return r.data.attributes.balances;
  }

  async pnl(wallet: string): Promise<WalletPnl> {
    const r = await this.get<{ data: { attributes: WalletPnl } }>(
      `/onchain/wallets/${encodeURIComponent(wallet)}/pnl`,
      { networks: "solana" },
    );
    return r.data.attributes;
  }
}
