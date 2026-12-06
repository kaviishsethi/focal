# Bluff — Hackathon Submission & Pitch Playbook

**Solana Foundation Perps & Prediction Markets Hackathon · Consumer Track**

---

## One-Line Hook

**Bluff keeps the receipts.** Bluff joins the group chats people already use (iMessage and Telegram), stamps every take on Solana and scores it against the market — roasts by name, an all-talk board, call-vs-fade rivalries — and when someone's sure, turns their take into real Solana positions in one reply (1x Phoenix perps + Jupiter prediction markets), without ever holding their money or moving USDC to anyone else.

---

## The Problem

1. **Group chats are full of confident takes, and nobody keeps score.**
   Every day, friends drop strong views on Nvidia, Bitcoin, the Fed, and macro events in iMessage and Telegram. A week later nobody remembers who called it, and the friend who's always wrong never has to own it. Turning a take into a position means leaving the chat, picking a venue, funding a wallet and filling out order tickets, so almost every take stays free talk.

2. **Most people won't fund a wallet for a group chat — but everyone will get roasted.**
   Social-trading apps ask for money first, and they fail on distribution because friends will not migrate an active iMessage or Telegram thread to a standalone app just to put $20 on earnings. A game where the market grades your friends' takes asks for nothing, so everyone plays.

3. **Trading from chat is a trust problem, not just a UX problem.**
   Giving a bot access to your wallet normally means trusting it with open-ended token transfers or opaque leverage. Before anyone trades from a text message, they need two hard guarantees: *the bot cannot take my money*, and *I can never lose more than I called*.

---

## What Bluff Does

1. **Lives inside your existing chat — with plug-and-play sources.**
   Add Bluff to an iMessage or Telegram group, paste any X/Twitter link on the web, or click Bluff's mark in any post's action bar on X with the Bluff Chrome Extension (`extension/`). It reads threads silently like a friend — or reacts instantly on `"bluff that"` / `@bluff`. One unified intake engine (`server/src/sources/`) powers iMessage, Telegram, Web, and X/Twitter through the exact same basket, guard, and execution pipeline.

2. **Receipts and a scoreboard for every take — no wallet needed.**
   - Every take — money down or all talk — is hashed (SHA-256) and stamped on Solana via **SPL Memo v2** before the market moves (`/r/:id`).
   - Once the price moves 10%, the take's time frame ends, or its event resolves, Bluff says who was right, by name: *"sam. you said tsla dumps. it's up 12%. good thing you didn't put a dollar on it."* / *"fine. you called it."* / *"you were right, still $0 down. all talk."*
   - The board ranks members by profit and hit rate, and the **all-talk board** lists the people who are right but never put money down (`/g/:groupId`).

3. **The dare: the model reads; deterministic code builds the basket.**
   > **Sam:** *"lol jensen's cooking again, i'm not selling"*

   Bluff quotes Sam's exact message and deterministically matches live Solana liquidity: **1x Long NVDA perp (Phoenix)** + **YES on NVDA milestone (Jupiter Prediction)**, along with a pure-math 3-scenario payoff strip and exact minimum call. Bluff never gives investment advice and never lets an LLM invent legs or pick sizes.

4. **One reply to Call, Fade, or Tail — max loss equals what you called.**
   > **Sam:** `"call 20"` · **Maya:** `"fade 20"`

   The member names the amount and code splits it deterministically (`max(25%, $5 min)` event kicker + remainder in the 1x isolated perp, floor-rounded to whole lots — never `$20.01`). Because every perp is 1x isolated and every event leg is fully funded, **Sam's maximum loss is strictly the $20 he called**. Maya's `"fade 20"` flips every leg into a real market-settled rivalry — no IOUs, no house book. Anyone in the group can tail or fade from their own wallet.

5. **Track in chat, manage on the Dashboard, verify before signing.**
   - Bluff posts an update in the chat when a basket moves 10% or more, and when its event resolves.
   - The **Bluff Dashboard (`/dashboard`)** gives every member one calm workspace for all active Calls & Fades across iMessage, Telegram, Web, and X: live P&L, interactive payoff curves, 1-click **Fold / Close**, live Call-vs-Fade rivalries, open cards ready to call or fade, read-only Phantom/Solflare/Backpack mainnet balance connect, on-chain receipts, and 1-tap signer controls.
   - Every shareable card page (`/t/:id`) includes a live **"verify before signing"** guard simulator (`POST /api/takes/:id/verify`) that shows exact lots, venue legs, spend caps, and every guard check before anything is signed.

---

## How It Works

```text
Chat or Web Take (iMessage · Telegram · Web · plug-and-play sources)
  → read       LLM extracts structured belief + exact quote (never sizes or picks orders)
  → stamp      SHA-256 belief commitment stamped via SPL Memo v2 before the market moves
  → score      every take checked against the market; verdicts by name, board, all-talk board, rivalries
  ── the dare: only when someone backs the take ──
  → match      deterministic code matches live Phoenix perps + Jupiter YES/NO (incl. NO-mirror)
  → confirm    member replies "call 20" or "fade 20" (explicit amount = hard spend ceiling)
  → guard      server verifies every instruction, market rule hash & exact spend cap; refuses mismatches
  → sign       Privy embedded wallet policy permits ONLY Phoenix, Jupiter & first-trade self gas swap
  → track      live P&L synced to chat & /dashboard
```

### Provable Safety Boundaries (Explainable Refusal)

- **Zero transfer authority:** Bluff's Privy signer policy has **no SPL Token `Transfer` or `TransferChecked` rule** and **no System `Transfer` rule**. Even if compromised, Bluff's signer cannot send a member's USDC or SOL to Bluff or any external wallet. It can only open and close the member's own Phoenix and Jupiter positions (plus the one-time ~$1.10 self-swap from USDC to SOL inside the member's own wallet for account rent on their first trade).
- **Hard spend & loss cap:** `"call 20"` reserves at most `$20.00` (floor-rounded to whole lots) and caps max loss at `$20`. Expired quotes, changed settlement rules, or under-minimum calls are refused before signing with a plain-English reason.
- **1-tap revoke:** Pause or revoke Bluff's signer anytime on `/dashboard` or `/access`. Every open position remains in the member's own Solana wallet.

---

## Why Solana

- **Receipts anyone can check, for a fraction of a cent:** stamping *every* group-chat take with SPL Memo v2 is cheap enough to do for every message, and public enough that nobody can quietly edit the scoreboard.
- **Unified live liquidity on one chain:** 115 Phoenix perp markets (crypto, US equities, ETFs, commodities, FX) and Jupiter Prediction event orderbooks settle natively on Solana.
- **Economics of a $5 chat dare:** Sub-second confirmation and sub-cent fees make $5–$20 mid-conversation calls worth doing.

---

## Video Shot Lists (Both Required for Main Track)

### 1. Pitch Video (~2.5 min)
1. **0:00–0:20 · The Hook & Problem:** Real iMessage group chat banter (*"fed cuts rates in december, lock it"*). Everyone talks; nobody keeps score.
2. **0:20–0:55 · Receipts & Verdicts (`/r/:id` + Solscan, `/g/:groupId`):** The take gets its receipt: open `/r/:id` and its mainnet SPL Memo v2 stamp on Solscan. The market answers: Bluff roasts by name, credits whoever called it, and tells the friend who was right with nothing down *"you were right, still $0 down. all talk."* Show the board and the all-talk board.
3. **0:55–1:30 · The Dare:** Bluff says *"back it then"* and drops the card (exact quote, Phoenix perp + Jupiter event legs, payoff strip). Sam replies `call 20` (60s Privy setup + Apple Pay shown once). Maya replies `fade 20`. Instant rivalry.
4. **1:30–2:05 · Web app (`/`, `/g/:groupId`, `/dashboard`):** Open the board from its Telegram link, price a take on the home page and open its receipt, then open `/dashboard` showing active Calls & Fades, the interactive payoff curve, and 1-click **Fold** with explicit dollar confirmation.
5. **2:05–2:20 · Trust:** A live mainnet trade on Solscan, 1-tap Pause/Revoke, and the Privy zero-transfer policy stated clearly.
6. **2:20–2:30 · Close:** Plug-and-play sources (iMessage, Telegram, Web, and X Chrome Extension). Live URL on screen.

### 2. Technical Video (~2.5 min)
1. **0:00–0:40 · "Model Reads; Code Decides":** Walk through `server/src/sources/` (plug-and-play intake), `server/src/basket/` (multi-belief thesis baskets, deterministic NO-mirror on bearish takes, smart kicker split, floor-rounded splits, pure-math `payoff.ts`).
2. **0:40–1:30 · Signing Policy & Refusals:** Show `server/src/wallets/policy.ts` (zero `Transfer`/`TransferChecked` rules), `server/src/wallets/sign.ts` (server-side pre-sign instruction & amount guard refusing any over-spend, altered rules hash, or unauthorized transfer), and the live `POST /api/takes/:id/verify` pre-sign guard verifier on `/t/:id`.
3. **1:30–2:10 · Live Execution on Phoenix & Jupiter:** Walk through transaction assembly (`execution/plan.ts`, `phoenix.ts`, `jupiter.ts`, distinct Phoenix child PDAs for multi-leg thesis baskets, `close.ts` sweep & claim, live OrbitFlare mainnet RPC, and `receipts/` SPL Memo v2 SHA-256 stamping).
4. **2:10–2:30 · Architecture & Tests:** Show passing test suite (`945` tests: `869` server + `76` web) across engine, policy refusals, chat loop, live markets, and dashboard API.
