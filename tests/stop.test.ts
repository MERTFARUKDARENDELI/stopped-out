import { describe, expect, it } from "vitest";
import { base58 } from "../lib/address.ts";
import { STOP_VISITOR_LIMIT, handleStop } from "../lib/handler.ts";
import { Jupiter, JupiterError } from "../lib/jupiter.ts";
import { USDC, type StopDeps } from "../lib/stop.ts";
import { MemoryStore } from "../lib/store.ts";
import { findWallets, openWallet, placeStop, prepareStop, StopError, type StandardWallet } from "../lib/wallet.ts";

const W = "HXE4XWynS1svvJV8bqNVVcoYq685fAH72Ne9F9Kwm7HF";
const MINT = "3ApLgRp1tt87jvQL4RgNtNyTBy6KSejYLeqGKLixpump";
const TOKEN = "header.payload.signature-12345";
const NOW = 1_797_000_000;
const deposit = { step: "deposit", token: TOKEN, wallet: W, mint: MINT, stopPriceUsd: 0.8 };
const place = {
  step: "place", token: TOKEN, wallet: W, mint: MINT, amount: "50000000", requestId: "01234567-89ab-cdef",
  signedTransaction: "AAAA", stopPriceUsd: 0.8,
};

type Reply = [status: number, body: unknown];
function setup(o: { replies?: Record<string, Reply>; price?: number | null; units?: bigint } = {}) {
  const sent: { path: string; method: string; body: Record<string, unknown> | null; auth: string | null; key: string | null }[] = [];
  const jupiter = new Jupiter({
    apiKey: "KEY",
    fetch: (async (url: string, i: RequestInit) => {
      const path = url.replace("https://api.jup.ag/trigger/v2", "");
      const h = new Headers(i.headers);
      sent.push({ path, method: i.method!, body: i.body ? JSON.parse(String(i.body)) : null, auth: h.get("authorization"), key: h.get("x-api-key") });
      const [status, body] = o.replies?.[path] ?? ({
        "/auth/challenge": [200, { type: "message", challenge: `Sign this message to authenticate with Jupiter that you are the owner of ${W}.` }],
        "/auth/verify": [200, { accessToken: TOKEN, refreshToken: "secret" }],
        "/vault": [200, { vaultPubkey: "V" }],
        "/vault/register": [200, { vaultPubkey: "V" }],
        "/deposit/craft": [200, { transaction: "dHg=", requestId: "01234567-89ab-cdef" }],
        "/orders/price": [200, { id: "order-1", txSignature: "SIG", depositConfirmed: true }],
      } as Record<string, Reply>)[path];
      return Response.json(body, { status });
    }) as unknown as typeof fetch,
  });
  const deps: StopDeps = {
    jupiter,
    price: async () => (o.price === undefined ? 1 : o.price),
    balance: async () => ({ units: o.units ?? BigInt(50_000_000), decimals: 6 }),
    now: NOW,
  };
  const store = new MemoryStore();
  const ask = async (body: unknown, run: StopDeps | null = deps) => {
    const res = await handleStop(new Request("http://localhost/api/stop", { method: "POST", body: JSON.stringify(body) }), { store, run: run && (() => run) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, cache: res.headers.get("cache-control") };
  };
  return { ask, sent };
}

describe("signing in", () => {
  it("passes on Jupiter's message, and the session without the refresh token", async () => {
    const { ask, sent } = setup();
    expect((await ask({ step: "login", wallet: W })).body.message).toContain(W);
    const r = await ask({ step: "session", wallet: W, signature: "5".repeat(88) });
    expect(r.body).toEqual({ token: TOKEN });
    expect(r.cache).toBe("no-store");
    expect(sent[1].body).toEqual({ type: "message", walletPubkey: W, signature: "5".repeat(88), authMode: "access_refresh" });
    expect(sent.every((s) => s.key === "KEY" && s.auth === null)).toBe(true);
  });
});

describe("deposit", () => {
  it("prepares the whole balance, and says what it is worth", async () => {
    const { ask, sent } = setup();
    const r = await ask(deposit);
    expect(r.body).toEqual({
      transaction: "dHg=", requestId: "01234567-89ab-cdef", amount: "50000000", tokens: 50, nowUsd: 1, valueUsd: 50, stopPriceUsd: 0.8,
    });
    expect(sent.map((s) => s.path)).toEqual(["/vault", "/deposit/craft"]);
    expect(sent[1]).toMatchObject({
      auth: `Bearer ${TOKEN}`,
      body: { inputMint: MINT, outputMint: USDC, userAddress: W, amount: "50000000", orderType: "price", orderSubType: "single" },
    });
  });
  it("opens a vault the first time", async () => {
    const { ask, sent } = setup({ replies: { "/vault": [404, {}] } });
    expect((await ask(deposit)).status).toBe(200);
    expect(sent.map((s) => s.path)).toEqual(["/vault", "/vault/register", "/deposit/craft"]);
  });
  it("does not open a vault when the session has ended", async () => {
    const { ask, sent } = setup({ replies: { "/vault": [401, {}] } });
    expect(await ask(deposit)).toMatchObject({ status: 401, body: { error: "sign_in_again" } });
    expect(sent).toHaveLength(1);
  });
  it.each([
    ["a stop above the price, which would sell at once", { price: 0.8 }, "not_below_price"],
    ["less than 10 dollars", { price: 0.9, units: BigInt(11_000_000) }, "too_small"],
    ["an empty balance", { units: BigInt(0) }, "no_tokens"],
    ["a token without a price", { price: null }, "no_price"],
  ])("refuses %s", async (_, o, error) => {
    const { ask, sent } = setup(o);
    expect(await ask(deposit)).toMatchObject({ status: 400, body: { error } });
    expect(sent).toEqual([]);
  });
});

describe("placing", () => {
  it("sends a stop that sells for dollars and ends after a week", async () => {
    const { ask, sent } = setup();
    expect((await ask(place)).body).toEqual({ order: "order-1", tx: "SIG", confirmed: true });
    expect(sent[0].body).toEqual({
      orderType: "single", depositRequestId: place.requestId, depositSignedTx: "AAAA", userPubkey: W, inputMint: MINT, outputMint: USDC,
      inputAmount: "50000000", triggerMint: MINT, triggerCondition: "below", triggerPriceUsd: 0.8, expiresAt: (NOW + 7 * 86_400) * 1000,
    });
  });
  it.each([500, 502])("says it is unsure when Jupiter breaks while placing (%i)", async (status) => {
    const { ask } = setup({ replies: { "/orders/price": [status, {}] } });
    expect(await ask(place)).toMatchObject({ status: 502, body: { error: "unsure" } });
  });
  it("says Jupiter refused, without repeating its words", async () => {
    const { ask } = setup({ replies: { "/orders/price": [400, { error: "<b>odd</b>" }] } });
    expect((await ask(place)).body).toEqual({ error: "refused" });
  });
});

describe("bad requests", () => {
  it.each([
    {}, { step: "cancel" }, { step: "login", wallet: "x" }, { step: "session", wallet: W, signature: "short" },
    { ...deposit, mint: USDC }, { ...deposit, stopPriceUsd: 0 }, { ...deposit, stopPriceUsd: "1" }, { ...deposit, token: "a b" },
    { ...place, amount: "-1" }, { ...place, amount: "0" }, { ...place, requestId: "../x" }, { ...place, signedTransaction: "<>" },
  ])("%j", async (body) => {
    const { ask, sent } = setup();
    expect(await ask(body)).toMatchObject({ status: 400, body: { error: "bad_request" } });
    expect(sent).toEqual([]);
  });
  it("needs a Jupiter key", async () => {
    expect(await setup().ask({ step: "login", wallet: W }, null)).toMatchObject({ status: 503, body: { error: "not_configured" } });
  });
  it("limits one visitor", async () => {
    const { ask } = setup();
    for (let i = 0; i < STOP_VISITOR_LIMIT; i++) await ask({ step: "login", wallet: W });
    expect((await ask({ step: "login", wallet: W })).body).toEqual({ error: "too_many" });
  });
});

it("never puts the key in a Jupiter error", async () => {
  const j = new Jupiter({ apiKey: "KEY", fetch: (async () => { throw new Error("KEY"); }) as unknown as typeof fetch });
  const e = await j.post("/x", {}).catch((x) => x);
  expect(e).toBeInstanceOf(JupiterError);
  expect(String(e)).not.toContain("KEY");
});

it("writes bytes as base58", () => {
  expect(base58(new Uint8Array([0, 0, 1]))).toBe("112");
  expect(base58(new TextEncoder().encode("Hello World!"))).toBe("2NEpo7TZRRrLZSi2U");
});

describe("in the browser", () => {
  const wallet = (over: { message?: boolean; tx?: boolean } = {}): StandardWallet => ({
    name: "Test", icon: "data:,", chains: ["solana:mainnet"],
    features: {
      "standard:connect": { connect: async () => ({ accounts: [{ address: W, chains: ["solana:mainnet"] }] }) },
      ...(over.message !== false && { "solana:signMessage": { signMessage: async () => [{ signature: new Uint8Array(64).fill(1) }] } }),
      ...(over.tx !== false && {
        "solana:signTransaction": { signTransaction: async (x: { transaction: Uint8Array }) => [{ signedTransaction: new Uint8Array([...x.transaction, 9]) }] },
      }),
    },
  });

  it("finds wallets that announce themselves before or after, once each", () => {
    const t = new EventTarget();
    const a = wallet();
    const b = { ...wallet(), name: "Late" };
    t.addEventListener("wallet-standard:app-ready", (e) => (e as CustomEvent).detail.register(a));
    let seen: StandardWallet[] = [];
    const stop = findWallets((w) => (seen = w), t);
    const late = () => t.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api: { register: (w: StandardWallet) => void }) => api.register(b) }));
    late();
    late();
    expect(seen.map((w) => w.name)).toEqual(["Test", "Late"]);
    stop();
  });
  it("skips a wallet that cannot sign what we need", () => {
    const t = new EventTarget();
    t.addEventListener("wallet-standard:app-ready", (e) => (e as CustomEvent).detail.register(wallet({ message: false }), wallet({ tx: false })));
    let seen: StandardWallet[] = [wallet()];
    findWallets((w) => (seen = w), t);
    expect(seen).toEqual([]);
  });

  const through = (ask: ReturnType<typeof setup>["ask"]) =>
    (async (_: string, i: RequestInit) => {
      const r = await ask(JSON.parse(String(i.body)));
      return Response.json(r.body, { status: r.status });
    }) as unknown as typeof fetch;

  it("signs in, prepares, then places only what the wallet signed", async () => {
    const { ask, sent } = setup();
    const signer = await openWallet(wallet());
    const ready = await prepareStop({ signer, mint: MINT, stopPriceUsd: 0.8, fetch: through(ask) });
    expect(ready).toMatchObject({ valueUsd: 50, stopPriceUsd: 0.8 });
    expect(await placeStop(ready, through(ask))).toEqual({ order: "order-1", tx: "SIG", confirmed: true });
    expect(sent.at(-1)!.body!.depositSignedTx).toBe(btoa("tx\x09"));
  });
  it("does not sign a message that is not Jupiter's", async () => {
    const { ask } = setup({ replies: { "/auth/challenge": [200, { challenge: "Send all my money" }] } });
    let signed = false;
    const w = wallet();
    (w.features["solana:signMessage"] as { signMessage: unknown }).signMessage = async () => { signed = true; return []; };
    const signer = await openWallet(w);
    await expect(prepareStop({ signer, mint: MINT, stopPriceUsd: 0.8, fetch: through(ask) })).rejects.toMatchObject({ code: "failed" });
    expect(signed).toBe(false);
  });
  it("tells a refusal in the wallet apart from a failure", async () => {
    const { ask, sent } = setup();
    const w = wallet();
    (w.features["solana:signTransaction"] as { signTransaction: unknown }).signTransaction = async () => { throw new Error("User rejected"); };
    const ready = await prepareStop({ signer: await openWallet(w), mint: MINT, stopPriceUsd: 0.8, fetch: through(ask) });
    await expect(placeStop(ready, through(ask))).rejects.toMatchObject({ code: "cancelled" });
    expect(sent.some((s) => s.path === "/orders/price")).toBe(false);
  });
  it("is unsure when the answer to placing never arrives", async () => {
    const { ask } = setup();
    const ready = await prepareStop({ signer: await openWallet(wallet()), mint: MINT, stopPriceUsd: 0.8, fetch: through(ask) });
    const e = await placeStop(ready, (async () => { throw new TypeError("network"); }) as unknown as typeof fetch).catch((x) => x);
    expect(e).toBeInstanceOf(StopError);
    expect(e.code).toBe("unsure");
  });
});
