# Bluff

**Bluff keeps the receipts.** Bluff is a chat account you add to the group, iMessage first. When someone says what they
actually believe ("fed cuts rates in december, lock it"), Bluff stamps the take on Solana and scores it against the
market. When the price moves or the event resolves, it says who was right, by name: a roast, "fine. you called it.", or
"you were right, still $0 down. all talk." The boards rank who's up and who's all talk. None of that needs a wallet.

Money is the dare. Bluff offers a basket that backs the take: a Phoenix perp, plus a Jupiter prediction position when
an event market matches. Anyone in the group calls it with "call 20", their own amount from their own wallet: a perp
with an event kicker splits it 75/25, anything else evenly. Friends can fade each other. There is no app, and Bluff
never moves money between members: it can't transfer anyone's USDC anywhere.

Paper mode is the default: no real money moves until live execution is switched on (see running Bluff, below).
Receipts are hashed locally at once, and stamped on Solana once `BLUFF_RECEIPTS_LIVE=1` (or `BLUFF_LIVE=1`) is set
with an RPC URL and Bluff's receipt key.

Bluff is the entry for the Solana Foundation's
[Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon, in the
brief's Consumer category. Submissions close **Tue 8 Dec 2026 at 4:00 PM ET**, and judging runs through 15 Dec.

**Read first:**
- [docs/VISION.md](docs/VISION.md) is the source of truth for what Bluff is and its principles.
- [docs/CHARACTER.md](docs/CHARACTER.md) is the persona bible.
- [GLOSSARY.md](GLOSSARY.md) holds the words the product and the code share.

Planning lives in Notion under **Bluff HQ**.

## What's here

| Part | What it does | Where |
| --- | --- | --- |
| **Belief reader** | Turns whole threads into beliefs, with the exact quote | `server/src/reader/` |
| **Basket builder** | Matches a belief to markets: a Phoenix perp, plus a Jupiter event market (YES, or the NO of the opposite question) when one fits; up to three beliefs from one message make one thesis basket. It never sizes: a call's amount is split by code (sizeBasket), and the card's payoff preview is code too (payoff.ts) | `server/src/basket/` |
| **Take intake** | One take from any source (iMessage, Telegram, the web, X) read and priced the same way: beliefs, basket, payoff | `server/src/sources/` |
| **Chat loop** | One loop on iMessage (messages.dev) and Telegram: reads the group, waits and types like a person, posts offers, prices a take at once on "bluff that" or "@bluff", and takes calls ("call 20", or "20" in reply to a card or its "how much?"; a plain "call" or 👍 gets "how much?") from anyone in the group | `server/src/bot/` |
| **iMessage via messages.dev** | HTTP server, verified webhooks, a durable inbox and the messages.dev API client | `server/src/http/`, `server/src/imessage/` |
| **Text to instruments** | Every Phoenix perp, and Jupiter YES or NO legs on any event, with the model reading only and code deciding | `server/src/basket/`, `server/src/reader/` |
| **Setup and access** | The one link: phone sign-in, wallet, your name, letting Bluff act on your calls, and Apple Pay or USDC; `/access` pauses or removes Bluff | `web/`, `server/src/wallets/api.ts` |
| **Signer and amount guard** | Bluff's Privy signer under one shared policy with no token-transfer rule at all, and the server guard that holds every trade to the amount confirmed and refuses any token instruction but the gas swap's own account close | `server/src/wallets/` |
| **Live venue data** | Fresh Phoenix and Jupiter catalogs, re-quoted when an offer is made; event venues plug in behind `EventVenue` | `server/src/venues/` |
| **Execution** | Real Phoenix 1x perps (one isolated child each), Jupiter YES or NO orders and the first-trade USDC→SOL swap, each signed through the amount guard and reconciled only on proof; off until `BLUFF_LIVE=1` and every key is present | `server/src/execution/` |
| **Exit and claim** | "fold" or "close" (optionally with a ticker) closes a basket: Phoenix closes the perp and sweeps the margin, Jupiter sells or claims the event leg, and the chat gets the realized P&L | `server/src/execution/close.ts`, `server/src/bot/` |
| **Fade and rivalries** | "fade" or "fade 20" takes the other side of a card as its own basket, and every card becomes a call vs. fade matchup | `server/src/basket/fade.ts`, `server/src/social/` |
| **Social game** | "bags", "board", "all talk", "rivalries", "recap" and "dashboard", and a blunt roast for every take once the market answers it, money down or not | `server/src/social/` |
| **Belief receipts** | Each belief is hashed (SHA-256) and stamped on Solana with SPL Memo v2 by Bluff's own receipt key, which never touches funds; `/r/:id` checks the hash and the transaction | `server/src/receipts/` |
| **Cards and demo** | 1200×630 PNG receipt, rivalry and board cards (`@resvg/resvg-js`), a group's board at `/g/:groupId`, and `/demo`, a playground group chat that needs no keys | `server/src/cards/`, `server/src/http/`, `web/src/screens/` |

Two rules hold everywhere:
- **The model reads; code decides.** Sizes, caps, matches, sides, orders, payoffs and outcomes come from deterministic code.
- **Bluff acts only on a confirmation.** It moves a member's money only when they confirm in the chat, and only for the
  amount they confirmed.

Try it locally, no keys needed:

```sh
npm ci && npm run build -w web && npm run start -w server
open http://127.0.0.1:3000/demo
```

Run the checks from the repo root: `npm ci`, then `npm test` and `npm run typecheck`.

Run Bluff with `npm run start -w server`: the HTTP server, the live catalog, the iMessage loop and, with
`TELEGRAM_BOT_TOKEN` set, the Telegram loop. Calls stay in paper mode unless `BLUFF_LIVE=1` and the
signer's keys and an RPC URL are present.
The iMessage loop runs on messages.dev with `MESSAGES_DEV_API_KEY`, `MESSAGES_DEV_WEBHOOK_SECRET` and
`MESSAGES_DEV_LINE` (Bluff's line as messages.dev's `from` takes it: its +1… number or Apple ID). Point the line's
webhook at `POST /messages-dev/webhook` with `message.received`, `message.sent`, `reaction.added` and
`reaction.removed`; Bluff learns what each of its sends became from `message.sent`.
`npm run imessage:replay -w server <fixture-dir>` plays recorded messages.dev webhooks through the whole loop, with no
account (`server/test/fixtures/imessage/demo/` is the demo thread).

## Success criterion

The scoreboard asks nothing of anyone: a take has its receipt the moment it's said. Backing one has this bar: a new
friend goes from being added to the group to holding a live basket in **under sixty seconds**:
1. someone adds Bluff to the group
2. one setup link: phone sign-in and Apple Pay
3. "call 20" in the chat
