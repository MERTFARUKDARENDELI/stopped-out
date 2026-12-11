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
