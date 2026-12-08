# focal

**focal is one contact in iMessage for all your money.**

**Website:** [focal-production-82a15b54.up.railway.app](https://focal-production-82a15b54.up.railway.app) ·
**Proof:** every trade from the demo is [linked on Solscan](#live-on-mainnet).

focal is a financial companion that lives in iMessage. Text it like a friend to keep up with the market, say what you
think will happen, hold a portfolio across Solana spot, perps and prediction markets, and pay friends back, all from
one conversation and one non-custodial wallet. There is no app to download and no seed phrase: a phone number and
Apple Pay are enough.

Built for the Solana Foundation's
[Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon,
Consumer category. This repo was built during the hackathon, starting 1 Dec 2026.

## The problem

1. **Financial life is scattered.** Stocks live in one app, crypto in another, bets somewhere else and paying friends
   in a fourth. Each kind of asset has its own platform, account and balance.
2. **Solana fixed this underneath.** Spot tokens, perps, prediction markets and payments all settle on one chain,
   reachable from one wallet.
3. **Using it is still scattered.** Each primitive has its own site: a swap aggregator, a perps exchange, a prediction
   market, a wallet app and an on-ramp. You have to know where to go and how each one works, so most people never
   start.

## focal: one contact for all of it

Everything happens in a text thread. The model reads what you said; deterministic code decides every holding, weight,
amount and order.

| You want to… | You text | focal |
| --- | --- | --- |
| **Keep up with the market** | "why is nvda moving?" · "make focal my sol analyst" · "if sol drops below $190, text me" | Answers with live prices and a factual catalyst, runs an analyst beat that texts you real news, fires a price or odds alert, and checks in when your positions move or settle |
| **Say what you think will happen** | "fed cuts in december" · "gold rips this month", then `2x` | Turns the view into positions you can hold: a Jupiter prediction market for an event, a Phoenix perp for a price. A perp is 1x unless you ask for leverage ("2x", up to the market's max), and the card reprices |
| **Invest** | "AI infrastructure + Solana DeFi, no TSLA", then `invest 100` | Builds one portfolio across Jupiter spot, Phoenix perps and Jupiter prediction markets, with a reason for each holding, equal weights and everything it left out. `invest 100` places it; `portfolio`, `balance` and `close` manage it |
| **Move money with friends** | "split 84 with sam maya" · "pay sam" · "send jo $15 for coffee" | Keeps the group's tab and pays in USDC from the same wallet, on the payer's own 👍 |

**The same contact in your group chat.** Add focal to a group and it stays quiet until it's useful. It records each
stated view and anchors a SHA-256 hash of it on Solana as a receipt, prices a view when there's a real market for it so
friends can back it or take the other side from their own wallets, ranks the group by who was right on resolved calls,
and keeps the tab. None of that needs a wallet; money is
one reply away when someone wants in. Private DM positions never show up in a group.

## Why Solana

- **One wallet reaches every primitive.** Phoenix perps (crypto, US stocks, ETFs, commodities, FX), Jupiter spot and
  Jupiter prediction markets all settle on Solana. The same wallet's USDC funds a spot buy, a perp's collateral, a
  prediction deposit and a payment to a friend, with nothing to bridge between them. That is what lets one conversation reach all
  of them.
- **Small amounts are worth doing.** Sub-cent fees and fast confirmation make a $20 portfolio split three ways, or a $5
  view backed mid-conversation, worth filling.
- **Receipts for every take.** A view's hash is stamped as an SPL Memo for a fraction of a cent, so focal can stamp
  every one and nobody can quietly rewrite a past take.

## Trust

A bot in your iMessage that touches your money needs hard limits.

- **focal acts only on a confirmation, for the amount confirmed.** Nothing moves until you say `invest 100`, `call 20`,
  `close` or 👍 on a readback, and the amount you confirmed is the ceiling. Every leg is a spot long, a perp in its own
  isolated account (1x unless you ask for leverage) or a fully funded prediction deposit, so the most you can lose is
  what you confirmed.
- **The signer can't take your money.** Each member's wallet is a non-custodial Privy wallet. focal's signer works under
  a Privy policy that allows only the trading venues (Phoenix, Ember, Jupiter prediction, Jupiter spot), the Associated
  Token and Compute Budget programs, Jupiter's swap program, closing the member's own token account back to them, and
  one USDC `TransferChecked` of at most $500 for a payment the member confirmed. It has no SOL transfer, no open token
  transfer, no Token-2022 and no other mint.
- **The server checks every transaction before signing.** `sign.ts` checks every top-level instruction against the confirmed step: a spot
  swap must be an allowlisted token, moving USDC from, or the token back to, the member's own accounts. Jupiter picks a
  different route on each build, so a route the guard refuses is rebuilt (up to four tries) rather than signed; the
  guard itself never loosens.
- **Agents watch; they never trade.** An analyst beat or a price alert only texts you. Acting on it takes your own
  confirm, like everything else.
- **Private stays private.** A DM view and portfolio never reach a group board, verdict, rivalry or recap.
- **One tap to stop.** Pause or remove focal's signer at any time on `/access`. Positions stay in the member's own
  wallet.

## Live on mainnet

The trades in the demo video are real money on Solana mainnet, placed from one iMessage DM on 8 Dec 2026 and closed
back to USDC the same day. Every link opens the transaction on Solscan.

| Position | Venue | Opened | Closed |
| --- | --- | --- | --- |
| NVIDIA (NVDAx) | Jupiter spot | [buy](https://solscan.io/tx/2TyQ6RiXUYsPk8gyU54rrgwaLSj5mnERKC3LzzxKeZWfwbwpzjJgwoWkHs1wbYEzJ2Y1dtRmepNJuExGmg7MqFkR) | [sell](https://solscan.io/tx/2DutFXMqbp4hxCuwAoUwQk8pWnsDauwDrcZed9cFhih5kNx4qTZiGUMDHVFpd33EaiJWL4xcZC7rniJSmYAbrNgU) |
| Broadcom (AVGOx) | Jupiter spot | [buy](https://solscan.io/tx/g111ESNxraAonFJoQSzGLk3xHrS1rBMTzpj7GYbVwFvtAGNHrxoEU6NDMmW8tmSKLmPZuLrBDfsa3NJV1NpwfrK) | [sell](https://solscan.io/tx/2kAFa42VKnDu6WzsgkBbM11kPfEnzhCecEAPwviw2LzXosSpeSVmP9GmyEesYUodJpWPXuBF6zvKKP7AxuxUyvnC) |
| AMD | Jupiter spot | [buy](https://solscan.io/tx/33BWXi3tcS2zPf7RpqeSbbcoBBwaussVU7Ja7zjqUwrqMAzdWNc9VxogDwHjUixm3QcpnpochYYr5qkvp1u1CLja) | [sell](https://solscan.io/tx/2PJ92kprukTAFLWkKBwXmsa39yCuUPJG5XULghsnJynL8stvJBqdqpxKvZhT8roehk3pmBTYeJ2PNui2vEkGZppo) |
| TSMC | Jupiter spot | [buy](https://solscan.io/tx/5STBz4jtCtZo4MMMokh6WKZdLxw84m6srwT1uBXbHqkDWjChQg5exAe2PXuYDUp8mf5CC5ty6HtcHCupP9TTXVGY) | [sell](https://solscan.io/tx/4XGUsLMtsTFn3GBULz1ZK6F2c9Ygqa9pCjX8aSBeAP4rnH8QZzvz4SNubp4mtGZXThvonZ5K1taUKg4pHMzsLCN1) |
| Gold perp, 2x, isolated | Phoenix | [open](https://solscan.io/tx/42Sq2RoHMCBgXygBWovDBLbNyFtoE9d2X3e1UoE4JuCqwMTd5mVUnmA9SeC7nrUgj7TqNviMPyTcxK1VshRRt4YZ) | [close](https://solscan.io/tx/rUzLiztwGtYkj7mZ1j9mrGBVvZmzTrAz7XfmcJkU6UXZoqTj8WPaBGEyk82UsYq8de2uZgE6oLksYMHH7Bs3giE) |
| Gold prediction market, YES | Jupiter Prediction | [order](https://solscan.io/tx/3nzWoJufUVsDKF1885firZ6BC4K7kyXgcg4kw8zjzdJtDo6CCc8264eom9mkPtmP4YzhCkVsnkEGvgiFrHntgXuS) | [sell](https://solscan.io/tx/4ef7vchc6Dt5caeSsKyCG5tEdBdF3zDnZkBx4knnkJ2s1Kxk5dw2gUmV8ssEFFaFmW81URPLjvADpCZtbj2eX94N) |

Each view behind those trades was stamped first as an SPL Memo receipt:
[NVIDIA](https://solscan.io/tx/56APzjWLvDQ3uqgXEowva7NybVTn9ut3B7T596gqnp9H6fqUsgqRB5tV7bNZU3bARF43ENYuRxVvM1wtQ8UShWgh),
[Broadcom](https://solscan.io/tx/35zB8rftNRTEDwRTHokaeg55cekVLoowBwCRJNwdHSDuT36LwQe9EPHBnRLLoq79JTiifDpcEZrUbyJbVS5LGtGv),
[AMD](https://solscan.io/tx/4HPBQpJGTfxysXvn4b4NfRxJvkM1zhCXdG6d7B4RazVjjecXcsVJXe2EW6Eiwf3eKcrqeq7VaG9wtUHhexbzar57),
[TSMC](https://solscan.io/tx/Q3sL98bxqmpcrESJG8ZoTUxKvebrS27SdymgVEGf4AGqRwsgBy1oAZL1SYeL59DEyPYhtGo2MqRYKSwMpGzuQ9k),
[gold](https://solscan.io/tx/yc5djyfw4P94AYn6UD6K83C6yWUyWwD9vAd4Wp3iW7jcM8fAPAv3iaPMAwF7a1UkHi2bt8ezguoY36PLeLV3kUs).

## What's here

| Part | What it does | Where |
| --- | --- | --- |
| **DM companion** | Conversation, live market research and lookups, and the handoff of a view to the portfolio builder | `server/src/bot/dm.ts`, `server/src/bot/dm-chat.ts`, `server/src/bot/lookup.ts` |
| **Portfolio builder** | Reads the ask (theme, count, exclusions, named assets), grounds candidates in the live catalog, and sets the holdings, equal weights and the left-out list. The model proposes; code decides | `server/src/portfolio/` |
| **Basket builder** | Matches a view to a Phoenix perp and, when one fits, a Jupiter prediction market (YES, or the NO of the opposite question). Code sizes every leg and computes the payoff | `server/src/basket/` |
| **Agents** | Analyst beats that text real news on what they watch, and one-shot price or odds triggers; up to ten per member, quiet overnight | `server/src/agents/` |
| **Belief reader** | Turns a whole thread into a structured view with its exact quote | `server/src/reader/` |
| **Venues** | Live Phoenix, Jupiter prediction and Jupiter spot catalogs, requoted before every offer and fill | `server/src/venues/` |
| **Execution** | Phoenix perps (one isolated child each, 1x unless leverage is asked for), Jupiter YES or NO orders, Jupiter spot buys and sells, and the first-trade USDC→SOL gas swap, each reconciled only once confirmed on-chain. `close` (or `sell`) closes and returns the proceeds to the wallet as USDC: Phoenix collateral is withdrawn back through Ember, and a prediction's JupUSD payout is swapped back | `server/src/execution/` |
| **Wallets and signer** | Privy wallets, the signer policy and the server's per-transaction guard | `server/src/wallets/` |
| **Group game** | Receipts by name, the board, call vs. fade matchups and the recap | `server/src/social/` |
| **Tabs** | Splits, IOUs and USDC payments between members | `server/src/ledger/` |
| **Receipts** | SHA-256 commitments stamped with SPL Memo v2 by focal's own receipt key, which never touches funds; `/r/:id` verifies the hash and the transaction | `server/src/receipts/` |
| **Chat transports** | iMessage through local macOS Photon (groups, DMs, replies, 👍 tapbacks) and Telegram | `server/src/imessage/`, `server/src/bot/` |
| **Web** | `/setup` (phone sign-in, wallet, signer approval, Apple Pay or USDC), `/access`, and `/dashboard` (Home, Explore, Portfolio, Agents, Activity) | `web/` |

[GLOSSARY.md](GLOSSARY.md) holds the words the product and the code share. [docs/VISION.md](docs/VISION.md) is the
source of truth for what focal is, and [docs/CHARACTER.md](docs/CHARACTER.md) is its voice.

## What's not here

- **No autonomous trading.** No DCA, recurring buys or trades an agent makes on its own. focal builds and trades only
  when a member asks and confirms.
- **No investment advice.** focal holds only what the member's own words asked for and shows every name it left out.
- **A curated spot list.** Spot is limited to ten pinned tokens (SOL, JITOSOL, JUP, WBTC, WETH, BONK, WIF, PYTH, RAY,
  HNT) plus Jupiter-verified tokenized stocks and commodities (xStocks, Ondo and the like), synced every 15 minutes.
- **Prediction legs fill asynchronously.** A Jupiter prediction order is placed with the rest of the portfolio and filled
  by Jupiter shortly after; focal reports it as waiting until it fills.
- **iMessage runs on a Mac.** The iMessage transport reads the local Messages database through Photon; Telegram needs no
  Mac.
- **Not audited.** Hackathon code.

## Run it

```sh
npm ci && npm run build -w web && npm run start -w server
open http://127.0.0.1:3000/
```

`npm test` and `npm run typecheck` run from the repo root (1,706 tests: 1,539 server, 167 web).

Configuration is through environment variables. The server runs live on mainnet (execution, receipts and USDC payments)
and refuses to start without Privy keys, signer IDs and a mainnet `SOLANA_RPC_URL`; `FOCAL_LIVE_PAYMENTS=0` turns off
payments. iMessage needs `PHOTON_IMESSAGE=1` and Full Disk Access for `~/Library/Messages/chat.db` (or
`PHOTON_CHAT_DB_PATH`); `FOCAL_IMESSAGE_HANDLE` prefills the iMessage recipient on `/setup`. `TELEGRAM_BOT_TOKEN`
starts the Telegram loop.

`npm run imessage:replay -w server <fixture-dir>` plays recorded iMessage threads from `server/test/fixtures/imessage/`
through the whole loop offline.
