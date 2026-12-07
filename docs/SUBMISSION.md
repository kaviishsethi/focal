# focal — Hackathon Submission & Pitch Playbook

**Solana Foundation Perps & Prediction Markets Hackathon · Consumer Track**

---

## One-Line Hook

**focal is a proactive Solana investing and money agent in iMessage.** Text it 1-on-1 with a belief — "AI
infrastructure + Solana DeFi, no TSLA" — and it builds a researched Solana portfolio across Jupiter spot, Phoenix 1x
perps and Jupiter prediction markets, showing every leg's reason, its allocation, and exactly what it left out. Say
`invest 100` and it fills from your own non-custodial Privy wallet. Add the exact same agent to your group chat and it
listens proactively: stamping convictions on Solana as verifiable receipts, pricing actionable Solana baskets when
conviction shows up, answering live market lookups, tracking head-to-head positions, and splitting group tabs from the
same USDC balance.

---

## The Problem

1. **Turning a view into a position still means leaving the chat.**
   People have strong, specific beliefs all day in iMessage and Telegram — "AI infra keeps winning", "Solana DeFi is
   back", "the Fed stays hawkish". Acting on one means opening a venue app, picking assets, checking what's listed,
   working out sizing, funding a wallet and filling tickets. Most views die as talk.

2. **Group chats are full of confident takes, and nobody keeps score.**
   A week later nobody remembers who called it, and the friend who's always wrong never has to own it. Social-trading
   apps ask for money first and fail on distribution because friends won't migrate an active thread to a standalone app.
   A game where the market grades your friends' takes asks for nothing, so everyone plays.

3. **Trading from chat is a trust problem, not just a UX problem.**
   Handing a bot wallet access normally means open-ended token transfers or opaque leverage. Before anyone invests from
   a text, they need hard guarantees: *the bot cannot take my money*, *I can never lose more than I confirmed*, and
   *my private positions never show up in the group*.

---

## What focal Does

1. **1-on-1 DM: a belief becomes a researched Solana portfolio.**
   > **You:** *"AI infrastructure + Solana DeFi, no TSLA"*
   >
   > **focal:** a portfolio proposal — **NVIDIA 1x perp (Phoenix)**, **JUP / RAY / PYTH spot (Jupiter)**, and a
   > **YES prediction leg on Solana DeFi TVL** — with a plain-English reason for every holding, an equal-weight
   > allocation, the minimum, and a left-out list that says *"TSLA — excluded by your rule"*.

   The model only reads the words. Deterministic code parses the ask (theme, count, exclusions, named assets), grounds
   candidates in the live catalog, decides what can be held, sets equal weights in basis points summing to 100%, and
   lists every excluded, unpriced, closed or over-cap name. No model picks a weight, an asset's inclusion or a dollar
   amount.

2. **One reply to invest, with the amount as the ceiling.**
   > **You:** `invest 100` · or `buy 100` · `call 100` · 👍

   Code splits the amount across the holdings, floors every share, and keeps the leftover cents in USDC. Every leg is a
   1x spot long, a 1x isolated Phoenix perp or a fully funded prediction deposit, so the most that can be lost is the
   amount confirmed. A below-minimum or over-balance call is refused in plain words before anything is signed. The fill
   posts a Solana receipt in the thread. `portfolio`, `balance`, `fold` and `dashboard` manage it in the same chat.

3. **Group chat: receipts and a scoreboard for every take — no wallet needed.**
   - Every take — money down or all talk — is hashed (SHA-256) and stamped on Solana via **SPL Memo v2** before the
     market moves (`/r/:id`).
   - Once the price moves 10%, the take's time frame ends, or its event resolves, focal says who was right, by name:
     *"sam. you said tsla dumps. it's up 12%. good thing you didn't put a dollar on it."* / *"fine. you called it."* /
     *"you were right, still $0 down. all talk."*
   - The board ranks members by profit and hit rate, and the **all-talk board** lists the people who are right but never
     put money down (`/g/:groupId`).

4. **Proactive group execution: join, fade, or tail in one reply.**
   Rather than pushing anyone, focal quietly does the legwork and drops a clean Solana card quoting the
   exact message — matched deterministically to live Solana liquidity (spot, Phoenix 1x perp, or Jupiter YES/NO event
   leg) with a pure-math payoff strip. Anyone in the group can back it (`invest 20` / `call 20`) or take the other side
   (`fade 20`) as a real market-settled matchup from their own wallet — no IOUs, no house book.

5. **One wallet for investing, tabs and sends — and a wall around the DM.**
   A member funds their Privy wallet once. The same dollars back DM portfolios and group calls, pay the group's tab
   ("pay sam 21"), and send money to a friend ("send jo $15 for coffee"). Private DM positions never enter a group board,
   verdict, rivalry or the recap; group cards never see the DM portfolio.

6. **Manage and verify in chat and on the web.**
   - `portfolio` reads open positions, `balance` reads cash and positions, `fold` closes and returns proceeds.
   - The **focal Dashboard (`/dashboard`)** shows active Calls & Fades across iMessage, Telegram, Web and X: live P&L,
     payoff curves, 1-click **Fold / Close**, rivalries, open cards, read-only Phantom/Solflare/Backpack balance
     connect, on-chain receipts and 1-tap signer controls.
   - `/t/:id` includes a **"verify before signing"** guard simulator (`POST /api/takes/:id/verify`) that shows lots,
     venue legs, spend caps and every guard check before anything is signed.

---

## How It Works

```text
1-on-1 DM belief (iMessage · Telegram)
  → read       LLM extracts the theme, count, exclusions and named assets (never weights or orders)
  → build      deterministic code: live spot/perps/predictions, equal weights, left-out list, minimum
  → confirm    "invest 100" / "buy 100" / "call 100" / 👍 (explicit amount = hard ceiling)
  → guard      spot allowlist + server guard verify every step and the exact spend cap; refuse mismatches
  → sign       Privy policy permits only the venues, the allowlisted spot swap and the confirmed plan
  → fill       spot buys, 1x perps and prediction deposits; Solana receipt in the thread
  → manage     portfolio · balance · fold · dashboard

Group take (iMessage · Telegram · Web · X)
  → read       belief + exact quote (never sizes or picks orders)
  → stamp      SHA-256 commitment stamped via SPL Memo v2 before the market moves
  → score      verdicts by name, board, all-talk board, rivalries
  → match      deterministic code matches Phoenix perps + Jupiter YES/NO
  → confirm    "call 20" / "fade 20" (explicit amount = hard ceiling)
  → guard      exact instructions, market rule hash and spend cap; refuse mismatches
  → sign       the same Privy policy
  → track      live P&L in chat and on /dashboard
```

### Provable Safety Boundaries (Explainable Refusal)

- **Zero open transfer authority.** focal's Privy signer policy (`server/src/wallets/policy.ts`, unchanged for this
  release) has **no System `Transfer` rule** and **no generic SPL Token `Transfer`/`TransferChecked` rule**. It allows
  only the trading venues (Phoenix, Ember, Jupiter prediction), the Associated Token and Compute Budget programs,
  Jupiter's swap program, a close of the member's own token account back to them, and one exact legacy SPL Token USDC
  `TransferChecked` of at most **$500** for a payment the member confirmed, alongside a memo. Even compromised, the
  signer cannot sweep a member's USDC or SOL to focal or any external wallet.
- **Spot swaps stay on the allowlist.** A Jupiter spot buy or sell must be one of ten curated mints, must move USDC
  from the member's own account (or the token back to it), and is bound to the confirmed plan by `sign.ts`. It reuses
  the already-allowed `JUPITER_SWAP_PROGRAM`; no policy change was needed.
- **Hard spend and loss cap.** `invest 100` reserves at most `$100.00` (floor-rounded across holdings) and caps max loss
  at `$100`; expired quotes, changed settlement rules, a below-minimum amount or an over-balance call are refused before
  signing with a plain-English reason.
- **Confirm-only, never autonomous.** Money moves only after an explicit confirm for the confirmed amount. This release
  has no DCA, recurring buys, automated workflows, autonomous trading, background research nudges or MCP bridge.
- **1-tap revoke.** Pause or revoke focal's signer anytime on `/dashboard` or `/access`. Every open position remains in
  the member's own Solana wallet.

---

## Why Solana

- **Receipts anyone can check, for a fraction of a cent:** stamping *every* group-chat take with SPL Memo v2 is cheap
  enough to do for every message, and public enough that nobody can quietly edit the scoreboard.
- **One chain, three sources of liquidity:** 115 Phoenix perp markets (crypto, US equities, ETFs, commodities, FX),
  Jupiter's curated Solana spot tokens, and Jupiter Prediction event orderbooks all settle natively on Solana.
- **Economics of a $5 chat call:** sub-second confirmation and sub-cent fees make $5–$20 mid-conversation calls and
  small spot portfolios worth doing.

---

## Video Shot Lists (Both Required for Main Track)

### 1. Pitch Video (~2.5 min)
1. **0:00–0:20 · The Hook & Problem:** Real iMessage banter (*"fed cuts rates in december, lock it"*). Everyone has
   takes; nobody keeps score and nobody invests from a text.
2. **0:20–0:55 · DM belief → portfolio:** Text *"AI infra + Solana DeFi, no TSLA"*. focal returns the proposal: Phoenix
   NVDA perp, JUP/RAY/PYTH spot, a Jupiter prediction leg, equal weights, reasons, and *"TSLA — excluded by your rule"*.
3. **0:55–1:20 · Confirm & fill:** `invest 100`, the simulated Privy setup once, the fill, the Solana receipt, then
   `portfolio` and `fold`. State the private wall: nothing here appears in the group.
4. **1:20–1:50 · Group receipts & verdicts (`/r/:id` + Solscan, `/g/:groupId`):** The take gets its on-chain stamp; the
   market answers, focal gives the verdict by name, credits whoever called it, and tells the friend who was right with nothing
   down *"you were right, still $0 down. all talk."*
5. **1:50–2:15 · The call:** `call 20`, `fade 20`, instant rivalry, then the board. Show the group tab and a P2P USDC
   send from the same wallet.
6. **2:15–2:30 · Trust & close:** 1-tap Pause/Revoke, the zero-open-transfer policy, and the live demo URL.

### 2. Technical Video (~2.5 min)
1. **0:00–0:40 · "Model Reads; Code Decides":** `server/src/portfolio/` (constraints, themes, builder) and
   `server/src/sources/` — the model proposes, code checks the catalog and exclusions, sets equal basis-point weights,
   and writes the left-out list.
2. **0:40–1:20 · Spot, perps and predictions:** `server/src/venues/spot.ts` (the ten-token allowlist), `basket/`
   (deterministic sizing and payoff), and `execution/` (Jupiter swap, Phoenix isolated child, prediction order).
3. **1:20–1:55 · Signing policy & refusals:** `server/src/wallets/policy.ts` (no open transfer rules; the one confirmed
   USDC payment), `sign.ts` (pre-sign instruction, mint allowlist and amount guard), and the live
   `POST /api/takes/:id/verify` simulator.
4. **1:55–2:20 · DM loop & privacy:** `server/src/bot/` — DM intent parsing, the portfolio card, confirm-only fills,
   `portfolio`/`fold`, and DM beliefs never entering the social board.
5. **2:20–2:30 · Architecture & tests:** receipt stamping, reconciliation on proof, and the full passing suite
   (`1,535` tests: `1,416` server + `119` web) across the engine, spot allowlist & policy refusals, DM & group chat
   loops, live markets, portfolio builder and dashboard.
