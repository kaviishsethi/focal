# focal

**focal is one contact for all your money in iMessage and group chats.** Invest on Solana, price group calls, and
split bills with friends — one proactive finance companion backed by a single non-custodial Solana wallet.

- **In a 1-on-1 DM:** your private channel to the assistant. Text an investing idea ("AI infrastructure + Solana DeFi,
  no TSLA"), ask why an asset is moving, get a researched Solana portfolio across **Jupiter spot**, **Phoenix 1x perps**
  and **Jupiter prediction markets** (with equal weights, plain-English reasons, and anything left out), confirm with
  `invest 100` (or `buy 100`, `call 100`, 👍), and receive proactive check-ins when your open positions move or settle.
  Manage anytime with `portfolio`, `balance`, `fold`, `dashboard`.
- **In a group chat:** focal listens quietly on a lull, stamps stated convictions on Solana (SPL Memo v2), proactively
  drops priced Solana cards when real views appear so friends can join or fade, answers live catalyst/quote lookups,
  tracks outcomes objectively on the group board, and splits tabs or sends USDC from that same wallet. Private DM
  positions never leak onto any group board.

focal is the entry for the Solana Foundation's
[Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon, in the
brief's Consumer category. Submissions close **Tue 8 Dec 2026 at 4:00 PM ET**, and judging runs through 15 Dec.

**Read first:**
- [docs/PIVOT.md](docs/PIVOT.md) summarizes the Dec 6 pivot to a Solana investing agent in iMessage (1-on-1 DM + group chat, Jupiter Spot, Belief-to-Portfolio, Photon iMessage, and what's left out), and the completed Bluff → focal rename.
- [docs/VISION.md](docs/VISION.md) is the source of truth for what focal is and its principles.
- [docs/CHARACTER.md](docs/CHARACTER.md) is the persona bible.
- [docs/brand/BRAND_KIT.md](docs/brand/BRAND_KIT.md) is the canonical brand kit: the phyllotaxis iris, Night Graphite palette, Inter Tight + JetBrains Mono, dot rules and chat footprint.
- [GLOSSARY.md](GLOSSARY.md) holds the words the product and the code share.

Planning lives in Notion under **focal HQ**.

> **Environment & storage compatibility:** `FOCAL_*` environment variables (`FOCAL_PUBLIC_URL`, `FOCAL_SHARE_SECRET`,
> `FOCAL_IMESSAGE_HANDLE`, `FOCAL_LIVE`, `FOCAL_LIVE_PAYMENTS`) are supported alongside legacy `BLUFF_*` fallbacks. The
> local SQLite file (`data/bluff.sqlite`) and on-chain memo prefix (`bluff:v1:`) remain compatible with existing live
> data and receipts; the product is **focal** everywhere it speaks.

## Two modes, one wallet

| Mode | What happens | Where |
| --- | --- | --- |
| **1-on-1 DM** | Your private channel to the assistant: turn an idea into a researched Solana portfolio across Jupiter spot, Phoenix 1x perps and Jupiter predictions (with equal weights, exclusions and minimum), fill on `invest 100`, manage via `portfolio`/`balance`/`fold`, and get proactive check-ins when open positions move or settle. Private: never on a group board. | `server/src/bot/`, `server/src/portfolio/`, `server/src/basket/`, `server/src/tracking/` |
| **Group chat (proactive agent)** | Listens quietly to normal conversation: stamps on-chain belief receipts, proactively surfaces priced Solana positions when conviction appears, answers market lookups, keeps objective scoreboards and matchups, and handles group tabs with P2P USDC. | `server/src/bot/`, `server/src/social/`, `server/src/ledger/` |

Both modes share **one Privy wallet per member**: the same dollars back a DM portfolio, a group call, a tab payment or
a send to a friend. One setup link, once.

## What's here

| Part | What it does | Where |
| --- | --- | --- |
| **Belief reader** | Turns whole threads into beliefs, with the exact quote | `server/src/reader/` |
| **DM portfolio builder** | Reads the ask (theme, count, exclusions, named assets), grounds candidates in the live catalog, and decides the holdings, equal weights (basis points summing to 100%), what was left out and why. The model reads and proposes; code checks and decides. It never sizes. | `server/src/portfolio/` |
| **Spot legs** | Ten curated SPL tokens through Jupiter spot: SOL, JITOSOL, JUP, WBTC, WETH, BONK, WIF, PYTH, RAY, HNT. The registry is the one allowlist; a swap into or out of any other mint is refused. | `server/src/venues/spot.ts`, `server/src/wallets/sign.ts` |
| **Basket builder** | Matches a belief to markets: a Phoenix perp, plus a Jupiter event market (YES, or the NO of the opposite question) when one fits; up to three beliefs from one message make one thesis basket. It never sizes: a call's amount is split by code (sizeBasket), and the card's payoff estimate is code too (payoff.ts) | `server/src/basket/` |
| **Take intake** | One take from any source (iMessage, Telegram, the web, X) read and priced the same way: beliefs, basket, payoff | `server/src/sources/` |
| **Chat loop** | One loop on iMessage (local macOS Photon) and Telegram: reads the group, waits and types like a person, posts offers, prices a take at once on "focal that" or "@focal", and takes calls ("call 20", or "20" in reply to a card or its "how much?"; a plain "call" or 👍 gets "how much?") from anyone in the group; in 1:1 DMs, answers immediately with researched portfolios | `server/src/bot/` |
| **iMessage via Photon** | Local macOS `chat.db` watcher + outbound AppleScript/Photon sender supporting groups, 1:1 DMs, reply threads and 👍 tapbacks (`PHOTON_IMESSAGE=1`); legacy hosted `messages.dev` is deprecated | `server/src/imessage/photon.ts` |
| **Text to instruments** | Every Phoenix perp, Jupiter YES or NO legs on any event, and Jupiter spot legs, with the model reading only and code deciding | `server/src/basket/`, `server/src/reader/` |
| **Setup and access** | Two-step onboarding (`/setup`: text `setup` via iMessage/Telegram → Privy SMS sign-in, embedded or imported Solana wallet, policy-bounded signer approval, Apple Pay or USDC top-up with `/setup?fund=` links, and Back-to-chat + Dashboard links); `/access` pauses, switches wallets, or removes focal | `web/`, `server/src/wallets/api.ts` |
| **Signer and amount guard** | focal's Privy signer under one shared policy with no open transfer authority, and the server guard that holds every trade to the amount confirmed and refuses any instruction outside the signed plan | `server/src/wallets/` |
| **Live venue data** | Fresh Phoenix, Jupiter and Jupiter spot catalogs, re-quoted when an offer is made, plus `/api/markets/chart` & `/api/markets/sparklines`; event venues plug in behind `EventVenue` | `server/src/venues/`, `server/src/http/` |
| **Execution** | Live mainnet Phoenix 1x perps (one isolated child each), Jupiter YES or NO orders, Jupiter spot buys and sells, and the first-trade USDC→SOL swap, each signed through the amount guard and reconciled only on proof; server fails closed if live keys or RPC are missing | `server/src/execution/` |
| **Exit and claim** | "fold" or "close" (optionally with a ticker) closes a portfolio or basket: Phoenix closes the perp and sweeps the margin, Jupiter sells or claims the event leg, spot sells back to USDC, and the chat gets the realized P&L | `server/src/execution/close.ts`, `server/src/bot/` |
| **Fade and rivalries** | "fade" or "fade 20" takes the other side of a card as its own basket, and every card becomes a call vs. fade matchup | `server/src/basket/fade.ts`, `server/src/social/` |
| **Social game** | "bags", "board", "all talk", "rivalries", "recap" and "dashboard", and an objective verdict for every take once the market answers it, money down or not | `server/src/social/` |
| **Tabs** | "split 84 with sam maya", "pay sam", "send jo $15 for coffee": pairwise balances, read back in the chat and paid in USDC from the payer's own wallet on their confirm | `server/src/ledger/`, `server/src/bot/` |
| **Belief receipts** | Each belief is hashed (SHA-256) and stamped on Solana with SPL Memo v2 by focal's own receipt key, which never touches funds; `/r/:id` checks the hash and the transaction | `server/src/receipts/` |
| **Cards and boards** | 1200×630 PNG receipt, rivalry and board cards (`@resvg/resvg-js`), a group's board at `/g/:groupId` | `server/src/cards/`, `server/src/http/`, `web/src/screens/` |

Three rules hold everywhere:
- **The model reads; code decides.** Sizes, weights, caps, matches, sides, orders, payoffs and outcomes come from
  deterministic code. A model never picks a holding's weight or a dollar amount.
- **focal acts only on a confirmation.** It moves a member's money only when they confirm in the chat or on the web, and
  only for the amount they confirmed.
- **Private stays private.** A DM belief is a receipt and a portfolio, never a group post: no board, verdict, rivalry or
  tab ever sees it.

## Not in this release

No automated workflows, no DCA or recurring buys, no autonomous trading, no background research nudges, and no MCP
bridge. focal builds a portfolio only when a member asks for one, and fills it only on their explicit confirm. There is
also no investment advice: focal holds only what the member's own words asked for, and shows every left-out name.

## Safety

`server/src/wallets/policy.ts` is unchanged for this release. Privy's policy allows focal's signer to call only the
trading venues (Phoenix, Ember, Jupiter prediction, Jupiter spot), the Associated Token and Compute Budget programs,
Jupiter's swap program, a close of the member's own token account back to them, and one legacy SPL Token USDC
`TransferChecked` of at most $500 for a payment the member confirmed. It has no open SOL or token transfer authority,
no Token-2022, and no other mint. The server signer (`sign.ts`) binds every instruction to the confirmed plan; a Jupiter
spot swap must be on the spot allowlist and can only move USDC from, or the allowlisted token back to, the member's own
accounts. Every dollar a member confirms is the ceiling, never a suggestion.

## Run it

```sh
npm ci && npm run build -w web && npm run start -w server
open http://127.0.0.1:3000/
```

Run the checks from the repo root: `npm ci`, then `npm test` and `npm run typecheck`.

Run focal with `npm run start -w server`: the HTTP server, the live catalog, live mainnet execution & USDC payments
(fails closed without Privy keys, signer IDs, and mainnet `SOLANA_RPC_URL`), the iMessage loop, and—with
`TELEGRAM_BOT_TOKEN` set—the Telegram loop.
The iMessage loop runs locally on macOS via Photon (`PHOTON_IMESSAGE=1`, reading `~/Library/Messages/chat.db` with
Full Disk Access, or `PHOTON_CHAT_DB_PATH`). Set `FOCAL_IMESSAGE_HANDLE` to prefill the iMessage recipient on `/setup`.
Legacy hosted `messages.dev` is deprecated and no longer started at runtime.
`npm run imessage:replay -w server <fixture-dir>` plays recorded iMessage fixtures through the whole loop offline.
Recorded threads are in `server/test/fixtures/imessage/`.

## Success criterion

A new friend goes from being added to holding a live position in **under sixty seconds**:
1. add focal to the group, or *text focal* 1:1
2. one setup link: phone sign-in and Apple Pay
3. `invest 100` in the DM, or `call 20` in the group

The scoreboard still asks nothing of anyone: a group take has its receipt the moment it's said. The DM asks only for a
belief, then shows the whole portfolio before a dollar moves.
