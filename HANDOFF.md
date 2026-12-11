# Handoff

Deadline: 15 Dec 2026, 23:59 UTC. Our target: 15 Dec, 18:00 Istanbul.

## Who does what

| | Mert + Claude | Tarık |
| --- | --- | --- |
| Area | `lib/`, `scripts/`, `tests/`, `app/api/` | `app/` pages, `components/` |
| Work | Data, engine, Solana, server, security | Interface, user tests, video, text |

Changing the shape of `Report` in `lib/analyze.ts` affects both: say so in the pull request.

## How the code fits together

| File | Does |
| --- | --- |
| `lib/coingecko.ts` | CoinGecko API: wallet trades, pool trades, candles, balances. Retries and rate limit |
| `lib/solana.ts` | Reads a transaction from Solana and what it changed in the wallet |
| `lib/positions.ts` | Matches buys with sells |
| `lib/market.ts` | Prices for a token, cached during one analysis |
| `lib/replay.ts` | Replays one buy with one stop. The core of the product |
| `lib/analyze.ts` | Runs everything for one wallet and returns a `Report` |
| `lib/stream.ts` | Sends an analysis line by line. `StreamEvent` is what the page receives |
| `app/api/analyze/route.ts` | The endpoint the page calls |
| `lib/trade.ts`, `app/api/trade/route.ts` | "Try one trade" and its endpoint |
| `lib/study.ts`, `scripts/study.ts` | The Stop-Loss Study. `STUDY.md` is its method |
| `lib/proof.ts`, `scripts/verify.ts` | Checks our own results. `npm run verify` needs no keys |
| `lib/handler.ts` | Checks the request, the cache and the visitor limits before an analysis starts |
| `lib/store.ts` | Upstash Redis, or memory when it is not set up |
| `fixtures/sample.json` | A real analysis recorded on 11 Dec 2026, for working without keys |

## Calling the analysis from a page

`POST /api/analyze` with `{"wallet": "<address>"}`. Use `{"wallet": "sample"}` while building: it needs no keys.

The answer is one JSON object per line (`StreamEvent` in `lib/stream.ts`):

1. `total`: how many buys are coming
2. `position`: one buy with its ten stop results, as soon as it is ready. Repeats
3. `report`: the summary, open positions and what was left out
4. `error` instead, if it stops: `busy` (try again later) or `failed`

Before the stream starts it can answer:

| Status | `error` | Show |
| --- | --- | --- |
| 400 | `not_a_wallet` | This is not a Solana address |
| 429 | `too_many` | You have run 10 analyses this hour. Try later, or look at the sample |
| 429 | `daily_limit` | Today's analyses are used up. The sample still works |
| 503 | `not_configured` | The server has no API keys |

An answer is kept for 15 minutes; asking again in that time is instant and free.

## Calling "Try one trade"

`POST /api/trade` with `{"mint", "boughtAt", "soldAt", "usd"}`. Times are unix seconds (`Date.parse(...) / 1000`);
leave `soldAt` out if the token is still held. `{"mint": "sample"}` needs no keys.

The answer is `{"trade": TriedTrade}` (`lib/trade.ts`): the same stop results as a position. The visitor did not
make this buy, so show `entryTx` as "the real trade we took the price from", never as theirs.

| Status | `error` | Show |
| --- | --- | --- |
| 400 | `bad_trade` | `field` says which box is wrong: `mint`, `boughtAt` (last 90 days), `soldAt` or `usd` |
| 404 | `no_pool` | CoinGecko does not know this token |
| 404 | `no_price_then` | This token did not trade on its main market around that time |
| 429 | `too_many`, `daily_limit` | As above |
| 502, 503 | `failed`, `busy`, `not_configured` | Try again later |

## Numbers for the Study and Proof pages

Both come from `fixtures/study.json`, which appears when the study has finished (`StudySummary` in `lib/study.ts`):

- Study page: `screened`, `wallets`, `buys`, `tokens` and `rules`. The main number is the fixed 20% rule's `helpedPct`.
- Proof page: `chain` (transactions compared with Solana) and `sells` (our pricing tested on real sales), plus
  the command `npm run verify`.

## In order

Mert + Claude:

1. Analysis endpoint that sends positions one by one, with sample data that needs no keys
2. "Try one trade"
3. Cache and visitor limits
4. The Stop-Loss Study
5. `npm run verify` and the numbers on the Proof page
6. Stop order through Jupiter. If it does not work by Sunday 18:00, link to Jupiter instead
7. Security pass, load test, README

Tarık:

1. Result page on the sample data: Open now, the one-sentence verdict, the table of stops, the list of buys
2. "Try one trade" form, then mobile, loading, error and "Can't tell" states
3. Connect Phantom and Solflare on a test page and see whether Solflare warns about the address
4. Study and Proof pages
5. Five traders try it; video, screenshots, submission text
