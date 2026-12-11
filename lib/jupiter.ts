/** Jupiter's stop order service. Server only: it carries the API key. It is in beta, so answers may change. */
const BASE = "https://api.jup.ag/trigger/v2";

export class JupiterError extends Error {
  /** 0 when no answer came back. */
  readonly status: number;
  /** Jupiter's own words: for our checks only, never shown. */
  readonly said: string;
  constructor(status: number, said = "") {
    super(`Jupiter ${status || "did not answer"}`);
    this.name = "JupiterError";
    this.status = status;
    this.said = said;
  }
}

type Answer = Record<string, unknown>;

export class Jupiter {
  private readonly key: string;
  private readonly fetchFn: typeof fetch;

  constructor(o: { apiKey: string; fetch?: typeof fetch }) {
    this.key = o.apiKey;
    this.fetchFn = o.fetch ?? ((...a) => fetch(...a));
  }

  get(path: string, token: string) {
    return this.send("GET", path, undefined, token);
  }

  post(path: string, body: object, token?: string) {
    return this.send("POST", path, body, token);
  }

  /** Never tries twice: a second try could place a second order. */
  private async send(method: string, path: string, body?: object, token?: string): Promise<Answer> {
    let res: Response;
    let answer: Answer;
    try {
      res = await this.fetchFn(BASE + path, {
        method,
        headers: {
          "x-api-key": this.key,
          ...(body && { "content-type": "application/json" }),
          ...(token && { authorization: `Bearer ${token}` }),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
      });
      answer = ((await res.json().catch(() => null)) as Answer | null) ?? {};
    } catch {
      throw new JupiterError(0);
    }
    if (!res.ok) throw new JupiterError(res.status, String(answer.error ?? "").slice(0, 200));
    return answer;
  }
}
