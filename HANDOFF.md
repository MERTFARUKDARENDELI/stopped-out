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
| `lib/stop.ts`, `lib/jupiter.ts` | Stop order at Jupiter, server side |
| `lib/wallet.ts` | Stop order in the browser: finds the visitor's wallet and asks it to sign |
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
| `fixtures/sample.json` | A real analysis recorded on 11 Dec 2026 (25 buys), for working without keys |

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
| 503 | `busy` | Many people are here right now. Try again in a minute, or look at the sample |
| 503 | `not_configured` | The server has no API keys |

An answer is kept for 15 minutes; asking again in that time is instant and free.

## What the page shows

**Names of the results.** Everywhere on the page: `saved` is "Saved you", `too_early` is "Sold too early", `untouched` is
"Never touched" and `unknown` is "Can't tell".

**`chainCheck: "corrected"`.** CoinGecko and Solana did not agree on what was bought or sold, so we used what Solana
recorded. These buys count like any other: do not hide them and do not show "Can't tell". A transaction we could not read
from Solana at all is not counted; it is in `excluded` as `unreadable`. "Can't tell" means only `unknown`.

**The stop's sale.** A wallet may sell part of a buy before the stop. `soldBeforeUsd` is what it had already got, and
`fillUsd` is what the stop gets for the rest. When `soldBeforeUsd` is above zero say both, or the numbers look wrong: "You had
already got $15.81 from selling part of it. The stop would have sold the rest for $5.49: $21.30 in all." That total minus
`actualUsd` is `deltaUsd`. On the chart the sale is at `fillPrice`; never divide `fillUsd` by `amount`.

**What the 1% changes.** Each `summary` entry has `deltaAt2PctUsd`: the same total if every stop's sale had cost 2%
instead of 1%, and `deltaAt5PctUsd` the same at 5% (missing in reports cached before 13 Dec). "Every stop we tried"
shows both under each total ("−$13.28 if each sale cost 2%, −$27.06 at 5%"), with
`STOP_SALE_RULE` under the table. Both come from `components/words.ts`. The home page gives the Study's main result in one
line (`studyLine`), and an opened buy links the trade the stop would have sold into next to the stop's sentence.

**When a stop's sale is bigger than the market.** A stop result can carry `windowUsd`: the dollars that traded in the
10 seconds the stop sells into (missing in reports made before 13 Dec, so the sample has none). `thinSale(r)` in
`components/words.ts` gives the sentence for one buy when the sale is bigger; `thinCount` counts them for the stop table
and "Try one trade". We never guess how much less such a sale would have got.

**The logo** is `public/logo.png` (512 px, black square), for the header if you want it: `<Image src="/logo.png" …>`.
The tab icon, the phone icon and the picture shown when the link is shared come from files in `app/`
(`favicon.ico`, `icon.png`, `apple-icon.png`, `opengraph-image.jpg`, `twitter-image.jpg`); they need no code.

**The sample wallet** belongs to somebody we do not know. Call it "Sample wallet", do not show its address or link to its
own transactions (`buyTx`), and do not use it in the video. The video needs a wallet whose owner said yes.

**Recording a new sample** (for example a wallet whose owner said yes). Nothing in the code names a token of the sample:
the date on the page comes from the record, and "Try one trade" picks its buy by a rule (`pickSampleTrade`).

1. `npm run analyze <address>` (needs the keys in `.env.local`). It writes `probe-output/analysis.json`, which git ignores.
2. Copy it into the sample, one line, without the run's timings:
   `node -e "const [r]=require('./probe-output/analysis.json');delete r.seconds;delete r.cgCalls;delete r.rpcCalls;require('fs').writeFileSync('fixtures/sample.json',JSON.stringify(r))"`
3. `npm run verify` must say "Everything matches", then `npm test`.
4. Update the numbers that quote the sample: README ("Judging? Start here", the screenshots in `docs/`) and the video script.

**Comparing with the study.** Show that part only when `crowd` is not null. Today it is always null.

## Calling "Try one trade"

`POST /api/trade` with `{"mint", "boughtAt", "soldAt", "usd"}`. Times are unix seconds (`Date.parse(...) / 1000`);
leave `soldAt` out if the token is still held. `{"mint": "sample"}` needs no keys.

The answer is `{"trade": TriedTrade}` (`lib/trade.ts`): the same stop results as a position. The visitor did not
make this buy, so show `entryTx` as "the real trade we took the price from", never as theirs.

| Status | `error` | Show |
| --- | --- | --- |
| 400 | `bad_trade` | `field` says which box is wrong: `mint`, `boughtAt` (last 90 days), `soldAt` or `usd` |
| 404 | `no_pool` | CoinGecko does not know this token |
| 404 | `no_price_then` | We found no trade of this token around that time |
| 429 | `too_many` | You have tried 30 trades this hour. Try later |
| 429 | `daily_limit` | As above |
| 502, 503 | `failed`, `busy`, `not_configured` | Try again later |

## "Set this stop"

For a token in `openNow`. Everything is in `lib/wallet.ts`, which runs in the browser; no package to install.

1. `findWallets(setWallets)` in an effect: the list of wallets to show (`name`, `icon`). Returns the clean-up function
2. On a click, `const signer = await openWallet(wallet)`. Offer the button only if `signer.address` is the analyzed wallet
3. `const ready = await prepareStop({ signer, mint, stopPriceUsd })`. The wallet asks to sign a message. Nothing moves yet
   Next to the price box show `priceUsd` from `openNow` as "Price when we looked"; it can be 15 minutes old
4. Show the summary below with a "Place the stop" button
5. `const { tx } = await placeStop(ready)`. The wallet asks to sign, the tokens move and the order starts

Summary: "Sell all {tokens} {symbol} (about ${valueUsd}) if the price falls to ${stopPriceUsd}. Now it is ${nowUsd}.
Your tokens move to a vault at Jupiter until then. After 7 days without a sale they come back. In a fast fall the sale can
be up to 20% below the stop price, or not happen at all. See or cancel it on jup.ag." Never suggest a stop price ourselves.

Both functions throw `StopError`. Its `code`:

| `code` | Show |
| --- | --- |
| `cancelled` | Nothing. The visitor closed the wallet |
| `unsure` | We did not get an answer. Check your orders on jup.ag **before trying again** |
| `sign_in_again` | That took too long. Start again (step 3) |
| `not_below_price` | The stop must be below the price now |
| `too_small` | Jupiter takes orders from $10 |
| `no_tokens`, `no_account`, `no_price` | This wallet does not hold the token; no Solana account; no price now |
| `refused` | Jupiter does not accept an order for this token |
| anything else | Try again later, or set it on jup.ag |

## Numbers for the Study and Proof pages

Both come from `fixtures/study.json` (`StudySummary` in `lib/study.ts`). The study is finished; `STUDY.md` has the result in words:

- Study page: `screened`, `wallets`, `buys`, `tokens` and `rules`. The main number is the fixed 20% rule's `helpedPct`.
  Always show `hurt`, `same` and the range (`helpedLow` to `helpedHigh`) next to it, and keep the stops in their order: no
  ranking, no "best".
- Proof page: `chain` (transactions compared with Solana) and `sells` (our pricing tested on real sales; show it even though
  it is not perfect), plus
  the command `npm run verify`.

## Publishing

Everything merged into `main` goes live at https://stopped-out.vercel.app by itself, in about a minute. So merge only
when the checks are green. Every other branch gets its own preview address, shown on its pull request.

The API keys are in Vercel and in Mert's `.env.local`. Pages need no keys: work on them with the sample data.

## In order

Mert + Claude:

1. Analysis endpoint that sends positions one by one, with sample data that needs no keys
2. "Try one trade"
3. Cache and visitor limits
4. The Stop-Loss Study
5. `npm run verify` and the numbers on the Proof page
6. Stop order through Jupiter: coded and tested; the sign-in step was checked live on 12 Dec. No real order was placed,
   because neither of us had a wallet holding a recently bought token worth $10 or more. Do not claim one was.
7. Security pass, load test, README

Tarık:

1. Result page on the sample data: Open now, the one-sentence verdict, the table of stops, the list of buys
2. "Try one trade" form, then mobile, loading, error and "Can't tell" states
3. Connect Phantom and Solflare on a test page and see whether Solflare warns about the address
4. Study and Proof pages
5. Five traders try it; video, screenshots, submission text
