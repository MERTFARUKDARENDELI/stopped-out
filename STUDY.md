# The Stop-Loss Study: method

Written on 11 December 2026, before the study was run. Any later change is listed at the bottom, with the reason.

## The question

Take ordinary Solana wallets and the buys they really made. Would a stop-loss have left them with more money or less?

## Which wallets

1. **From random Solana blocks, 30 days back.** We take random blocks from 11 November 2026 (UTC) and list the wallets that bought a token in them with SOL or dollar coins. We do not pick wallets from today's popular tokens, because that would leave out people whose tokens died.
2. **In random order.** The random numbers come from the seed `stopped-out-2026-11-11`, so anyone can draw the same blocks and the same order.
3. **With 5 to 200 buys in the last 30 days.** Fewer says little. More is most likely a bot.
4. **With at least 3 buys we could replay.**
5. **The first 300 wallets that pass.** If fewer than 100 pass, we do not publish the study.

We also publish how many wallets were looked at and why the others were left out.

## Which buys

Up to 10 random buys from each wallet, so busy traders do not decide the result. A buy is left out if it cost under $1, if the tokens left the wallet without being sold, or if the price data is missing.

## How a buy is replayed

With the same code the website uses. Ten stops are tested on every buy: fixed and trailing, each at 10, 15, 20, 30 and 40 percent.

- A token can trade in several pools and move between them. At every moment we follow the pool with the most trading.
- A stop counts as hit only when a real trade happened at or below its level.
- It sells at the worst real price of the next 10 seconds, minus 1% for fees and price impact.
- The result is compared with what the wallet really got. Tokens it still holds are counted at the latest price, minus the same 1%.
- When the data cannot answer, the result is "Can't tell" and is counted as that.

## What we report

**The main number, chosen in advance: the share of wallets that would have more money with a fixed 20% stop.** It comes with the share that would have less, the share with no change, and a 95% range.

For all ten stops we report the same, plus:

- the middle wallet's change, as a share of what it spent. We use the middle and not the total, because one large wallet could decide a total;
- how many buys were saved, sold too early, untouched, or "Can't tell".

We publish the result whichever way it comes out. We do not call any stop the best. We do not show wallet addresses.

## How we check ourselves

- Every transaction is read from Solana. We report how many matched CoinGecko's record and how many we corrected.
- We test our pricing on the wallets' real sales. For each one we pretend a stop was hit by the trade just before it, price that stop the usual way, and compare with what the sale really made. We report the middle error and how often we were within 2% and 5%.

## What this cannot show

- It covers about one month. Another month could look different.
- The likely range counts each wallet as separate. Many of them traded the same tokens in the same weeks, so the real range is probably wider.
- Busy wallets have more trades in a block, so they are more likely to be picked.
- Wallets that quit after fewer than 5 buys are left out, and some of them quit because they lost. Their number is published.
- People might have traded differently if they had used a stop.
- Only each wallet's newest 150 transactions are read.

## Before the study

We tested the program on ten other wallets while building it, and saw their results. Those wallets were picked by hand. Any of them that comes up in the random draw is skipped.

## Result

Run on 11 December 2026. The numbers are in [fixtures/study.json](fixtures/study.json).

**With a fixed 20% stop, 46% of the 300 wallets would have more money, 37% would have less and 17% the same.** The 95%
range for the first number is 40% to 51%. It includes half, so we cannot say whether this stop helps most wallets.

| Stop | Wallets with more money (95% range) | Less | Same | Buys saved | Sold too early | Untouched | Can't tell |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Fixed 10% | 47% (41–53%) | 45% | 8% | 884 | 613 | 1,028 | 34 |
| Fixed 15% | 47% (42–53%) | 40% | 13% | 779 | 512 | 1,231 | 37 |
| Fixed 20% | 46% (40–51%) | 37% | 17% | 695 | 427 | 1,397 | 40 |
| Fixed 30% | 45% (40–51%) | 31% | 23% | 589 | 305 | 1,624 | 41 |
| Fixed 40% | 39% (34–45%) | 27% | 33% | 502 | 234 | 1,782 | 41 |
| Trailing 10% | 48% (43–54%) | 45% | 6% | 1,075 | 878 | 575 | 31 |
| Trailing 15% | 48% (42–53%) | 44% | 9% | 986 | 776 | 765 | 32 |
| Trailing 20% | 50% (44–56%) | 40% | 10% | 914 | 642 | 966 | 37 |
| Trailing 30% | 48% (43–54%) | 38% | 14% | 754 | 478 | 1,279 | 48 |
| Trailing 40% | 47% (42–53%) | 31% | 22% | 654 | 327 | 1,531 | 47 |

The order is the one we tested in, not a ranking. For every stop the middle wallet's change rounds to 0%.

**The wallets.** We looked at 2,335 to find 300. Of the others, 1,777 were too busy, 175 had fewer than 5 buys and 83
had fewer than 3 buys we could replay. The 300 wallets made 2,559 of the buys we tested, in 1,262 tokens.

**Checking ourselves.** Of 21,514 transactions read from Solana, 17,858 matched CoinGecko's record and we corrected
3,656. On 2,191 real sales our price was 1.9% too low in the middle case. It was within 2% on 40% of them and within 5%
on 60%. So our prices are rough for a single buy, and our stops probably look a little worse than they really were.

## Changes

**11 December 2026, before the first run.** A trial on six wallets checked that the program works. We did not look at
what the stops did, only at how well our pricing matched real sales. That showed a bug: prices were read only from the
pool of the buy, but 28% of sales in our earlier test data happened in another pool. The rule about following the pool
with the most trading was added because of this. The trial's records were thrown away.

**11 December 2026, after the run.** The method did not say what to do with a wallet that has more trades than we read.
The program counted those as too busy. For 47 of the 1,777 we had seen 200 buys or fewer, so this is why they were left
out. The result was not changed.

**13 December 2026, after the run.** Added a limit to "What this cannot show": the likely range counts each wallet
as separate, although many traded the same tokens in the same weeks. Nothing was recomputed and the result was not changed.
