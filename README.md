# Stopped Out

![Stopped Out: Would a stop-loss have saved you?](app/opengraph-image.jpg)

**Would a stop-loss have saved you money, or sold you too early?**

Paste a Solana wallet. Stopped Out takes the tokens it really bought and replays each one with ten stop-losses:
fixed and trailing, at −10%, −15%, −20%, −30% and −40%. For every buy it says what each stop would have done.

| Result | Meaning |
| --- | --- |
| Saved you | The stop would have sold for more than you ended up with |
| Sold too early | The stop would have sold for less |
| Never touched | The price never reached the stop |
| Can't tell | The data is missing, so we do not guess |

It does not name a best stop and does not predict anything. It shows what would have happened.

No wallet? Try one trade: give a token, a time and an amount. Holding something now? Set a real stop-loss through
Jupiter, signed by your own wallet.

**Live:** https://stopped-out.vercel.app · **Demo video (2:50):** https://www.youtube.com/watch?v=2bAiDD-OtAg · **On X:** [@_Stopped_Out](https://x.com/_Stopped_Out) · **Contact:** stoppedout27@gmail.com

## Judging? Start here

About five minutes. No keys, no wallet, no money.

1. **See a result.** Open the site and press **Try a sample wallet**. It is a real wallet recorded on 11 Dec 2026, and
   it is labelled as a sample. Open any buy marked **Saved you** to see the price, the stop and where it would have sold.
2. **Don't trust us, check it.** Under that buy, **The trade the stop would have sold into** opens the real Solana
   transaction on Solscan. Every stop sale in the sample points to one.
3. **Check all of it at once.** Clone the repo and run `npm install && npm run verify`. It checks every buy and every
   stop sale in the sample against Solana itself, adds up every total again and prints "Everything matches". It needs
   no keys.
4. **See the bigger picture.** The [Study](https://stopped-out.vercel.app/study) replays 2,559 buys from 300 wallets picked
   from random Solana blocks, wallets that made 5 to 200 buys in a month. The method was written down before the result: [STUDY.md](STUDY.md).

## Built during the hackathon

Stopped Out is a new project. All of its code was written during Long Tail, starting on 11 Dec 2026, and nothing in it
comes from an earlier project. Most of the git history is dated 11 Dec because the work started in a scratch folder
and was moved to this repository that day.

## What it looks like

The result for the sample wallet: one sentence, the tokens still held, and all ten stops side by side.

![The result page for the sample wallet](docs/result.png)

Each buy opens to show the price after it, the stop and the trade it would have sold into.

![One buy with its price chart](docs/buy.png)

The Stop-Loss Study: 300 wallets picked from random Solana blocks, trading at a human pace, every stop, published whichever way it came out.

![The Stop-Loss Study page](docs/study.png)

## What we found

We tested 2,559 real buys from 300 wallets picked from random Solana blocks, with 5 to 200 buys in a month. Busier wallets (1,777 of the 2,335 we
looked at) are left out, so this says nothing about them. With a fixed 20% stop, **46% of the wallets would have more money, 37%
less and 17% the same**. The likely range for the first number is 40% to 51%, so it could be more or less than half. That range counts each wallet as separate; many traded the same tokens in
the same weeks, so the real range is probably wider. We wrote the method down before we saw the result: [STUDY.md](STUDY.md).

> Built for the Long Tail hackathon (CoinGecko API × Superteam).

## Run it

Needs Node.js 24.

```bash
npm install
```

Start the site:

```bash
npm run dev
```

Open http://localhost:3000. With no keys, the sample wallet, a sample trade, the Study and the Proof page all work.

To analyze any wallet, copy `.env.example` to `.env.local` and fill in your own keys. `.env.local` is ignored by git.

| Name | Needed | What it is for |
| --- | --- | --- |
| `COINGECKO_API_KEY` | yes | CoinGecko API key with access to wallet trades (Analyst plan or higher) |
| `HELIUS_API_KEY` | yes | Reading transactions from Solana (the free plan is enough) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | no | Cache and visitor limits |
| `JUPITER_API_KEY` | no | Placing a stop order through Jupiter |

Analyze a wallet from the command line:

```bash
npm run analyze -- <wallet address>
```

See how much of the CoinGecko key's monthly quota is left, and whether it lasts while the site is open:

```bash
npm run quota
```

Check our recorded sample against Solana itself. This needs no keys:

```bash
npm run verify
```

What it checks:

- Each buy: the wallet really got that amount of the token, at that second.
- Each stop sale: the trade it points to is on Solana, succeeded, came within 10 seconds of the stop and traded that token.
- Each total, also at 2% and 5%: it equals the sum of its buys.

What it does not check: the price. A stop sale is what would have happened. The trade it points to is the lowest-priced
trade of that token in the same pool in those 10 seconds, a buy or a sale by someone else, so it shows that the price existed, not what a stop would have got. How close our prices are
to real sales is on the [Proof](https://stopped-out.vercel.app/proof) page: within 5% for 60% of 2,191 sales.

Checks for developers:

```bash
npm test && npm run typecheck && npm run lint && npm run build
```

## How CoinGecko API is used

Seven onchain endpoints, all on Solana. Each is called in [lib/coingecko.ts](lib/coingecko.ts).

| Data | Endpoint | Used for |
| --- | --- | --- |
| Wallet trades | `/onchain/networks/solana/wallets/{wallet}/trades` | Finding what the wallet bought and sold, and in which pool |
| Pool candles | `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | Finding the moments when a stop could have been hit |
| Pool trades in a time range | `/onchain/networks/solana/pools/{pool}/trades/range` | Finding the exact trade that would have triggered the stop, and the price after it |
| Wallet balances | `/onchain/wallets/{wallet}/balances` | The current price of tokens still held |
| Token pools | `/onchain/networks/solana/tokens/{token}/pools` | Following a token when it moves to another pool |
| Several tokens | `/onchain/networks/solana/tokens/multi/{tokens}` | The token names shown next to each buy |
| Token price | `/onchain/simple/networks/solana/token_price/{token}` | Checking that a new stop is below the price now |

Candles alone can only say that a low price happened some time in those minutes. The trades tell which second, and
at what price the next trades went through.

## How Solana is used

CoinGecko shows the route a swap took. Solana shows what stayed in the wallet. We read every transaction and take the
amount from the wallet's balance before and after it, so tokens that only passed through a route are not counted as
buys. Every position keeps its transaction signature, so anyone can check it.

A visitor can also place a real stop order through [Jupiter](https://jup.ag). Their own wallet signs it; this site never
holds a key to a wallet. The tokens wait in a vault at Jupiter until the stop is hit, the order is cancelled, or 7 days
have passed.

## How a stop is replayed

1. Buys are matched with sells, first bought first sold.
2. A token can trade in several pools and move between them, so at every moment we follow the pool with the most
   trading. Candles after the buy show where the price may have reached the stop. Prices from before the buy never count.
3. The trades of that minute are read in order. The first one at or below the stop triggers it.
4. The sale gets the **worst** price of the next 10 seconds, minus 1%. A stop rarely fills at its own price; 1% is the
   median cost of 67 real sells compared with their Solana records. The report also gives every total as it would
   be if each sale had cost 2%, and 5%, so you can see how much this guess matters. In the sample the fixed −10%
   stop adds $32.50 at 1% but loses $4.89 at 5%. Each stop sale is also put next to the dollars that really traded
   in those 10 seconds (CoinGecko's `volume_in_usd` of each trade). When the sale is bigger, the page says so: that
   price is the least certain.
5. A price that the trades around it do not confirm is ignored, so one broken price cannot trigger a stop.

## Known limits

- At most the latest 150 transactions and 25 buys of a wallet, over 30 days (90 if there are few buys).
- Tokens that left the wallet without a sale, or were sold without a visible buy, are left out and counted.
- A stop sale is priced at the worst trade of the next 10 seconds, minus 1%. Selling in size would have moved the
  price further than that, so for large positions "Saved you" can be too kind. The page flags every stop sale bigger
  than what traded in its 10 seconds; it does not guess how much less such a sale would have got.

## Safety

- API keys stay on the server. Nothing in the browser or the logs shows them.
- A visitor's address on the internet is never stored, only a hash of it that changes every day.
- Token names are written by strangers, so they are always shown as plain text.
- Found a problem? Write to stoppedout27@gmail.com. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Market data by [CoinGecko](https://www.coingecko.com/en/api).
