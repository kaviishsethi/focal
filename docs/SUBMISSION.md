# Bluff — Hackathon Submission & Pitch Playbook

**Solana Foundation Perps & Prediction Markets Hackathon · Consumer Track**

---

## One-Line Hook

**Put your money where your mouth is.** Bluff joins the group chats people already use (iMessage and Telegram), turns real takes into real Solana positions (1x Phoenix perps + Jupiter prediction markets), and stamps every take on-chain — without ever holding your money or moving USDC to anyone else.

---

## The Problem

1. **Conviction happens in group chats. Markets live somewhere else.**
   Every day, friends drop strong views on Nvidia, Bitcoin, the Fed, and macro events in iMessage and Telegram. Turning a 5-second take into an actual position means leaving the chat, choosing between a perp DEX and a prediction market, funding a wallet, and wrestling with order tickets. So 99% of takes stay free talk — and nobody keeps score.

2. **Nobody moves their group chat to a new crypto app.**
   Social-trading apps fail on distribution because friends will not migrate an active iMessage or Telegram thread to a standalone app just to put $20 on earnings.

3. **Trading from chat is a trust problem, not just a UX problem.**
   Giving a bot access to your wallet normally means trusting it with open-ended token transfers or opaque leverage. Before anyone trades from a text message, they need two hard guarantees: *the bot cannot take my money*, and *I can never lose more than I called*.

---

## What Bluff Does

1. **Lives inside your existing chat — with plug-and-play sources.**
   Add Bluff to an iMessage or Telegram group, paste any X/Twitter link on the web, or click **"bluff it"** directly on any tweet with the Bluff Chrome Extension (`extension/`). It reads threads silently like a friend — or reacts instantly on `"bluff that"` / `@bluff`. One unified intake engine (`server/src/sources/`) powers iMessage, Telegram, Web, and X/Twitter through the exact same basket, guard, and execution pipeline.

2. **The model reads; deterministic code builds the basket.**
   > **Sam:** *"lol jensen's cooking again, i'm not selling"*

   Bluff quotes Sam's exact message and deterministically matches live Solana liquidity: **1x Long NVDA perp (Phoenix)** + **YES on NVDA milestone (Jupiter Prediction)**, along with a pure-math 3-scenario payoff strip and exact minimum call. Bluff never gives investment advice and never lets an LLM invent legs or pick sizes.

3. **One reply to Call, Fade, or Tail — max loss equals what you called.**
   > **Sam:** `"call 20"` · **Maya:** `"fade 20"`

   Bluff sizes the basket deterministically (`max(25%, $5 min)` event kicker + remainder in the 1x isolated perp, floor-rounded to whole lots — never `$20.01`). Because every perp is 1x isolated and every event leg is fully funded, **Sam's maximum loss is strictly the $20 he called**. Maya's `"fade 20"` flips every leg into a real market-settled rivalry — no IOUs, no house book. Anyone in the group can tail or fade from their own wallet.

4. **Track in chat, manage on the Dashboard, verify every take on-chain.**
   - Every take — money down or all talk — is hashed (SHA-256) and stamped on Solana via **SPL Memo v2** before the market moves (`/r/:id`).
   - Bluff posts live updates on big moves and blunt verdicts once the market answers (*"fine. you called it."* / *"you said NVDA rips. it's down 8%. you fucked up."*).
   - The **Bluff Dashboard (`/dashboard`)** gives every member one calm workspace for all active Calls & Fades across iMessage, Telegram, Web, and X: live P&L, interactive payoff curves, 1-click **Fold / Close**, live Call-vs-Fade rivalries, open cards ready to call or fade, read-only Phantom/Solflare/Backpack mainnet balance connect, on-chain receipts, and 1-tap signer controls.
   - Every shareable card page (`/t/:id`) includes a live **"verify before signing"** guard simulator (`POST /api/takes/:id/verify`) that shows exact lots, venue legs, spend caps, and every guard check before anything is signed.

---

## How It Works

```text
Chat or Web Take (iMessage · Telegram · Web · plug-and-play sources)
  → read       LLM extracts structured belief + exact quote (never sizes or picks orders)
  → match      deterministic code matches live Phoenix perps + Jupiter YES/NO (incl. NO-mirror)
  → confirm    member replies "call 20" or "fade 20" (explicit amount = hard spend ceiling)
  → guard      server verifies every instruction, market rule hash & exact spend cap; refuses mismatches
  → sign       Privy embedded wallet policy permits ONLY Phoenix, Jupiter & first-trade self gas swap
  → prove      SHA-256 belief commitment stamped via SPL Memo v2; live P&L synced to chat & /dashboard
```

### Provable Safety Boundaries (Explainable Refusal)

- **Zero transfer authority:** Bluff's Privy signer policy has **no SPL Token `Transfer` or `TransferChecked` rule** and **no System `Transfer` rule**. Even if compromised, Bluff's signer cannot send a member's USDC or SOL to Bluff or any external wallet. It can only open and close the member's own Phoenix and Jupiter positions (plus the one-time ~$1.10 self-swap from USDC to SOL inside the member's own wallet for account rent on their first trade).
- **Hard spend & loss cap:** `"call 20"` reserves at most `$20.00` (floor-rounded to whole lots) and caps max loss at `$20`. Expired quotes, changed settlement rules, or under-minimum calls are refused before signing with a plain-English reason.
- **1-tap revoke:** Pause or revoke Bluff's signer anytime on `/dashboard` or `/access`. Every open position remains in the member's own Solana wallet.

---

## Why Solana

- **Unified live liquidity on one chain:** 115 Phoenix perp markets (crypto, US equities, ETFs, commodities, FX) and Jupiter Prediction event orderbooks settle natively on Solana.
- **Economics of a $5 chat dare:** Sub-second confirmation and sub-cent fees make $5–$20 mid-conversation calls and stamping *every* group-chat take on-chain via SPL Memo v2 viable for the first time.

---

## Video Shot Lists (Both Required for Main Track)

### 1. Pitch Video (~2.5 min)
1. **0:00–0:25 · The Hook & Problem:** Real iMessage group chat banter (*"jensen's cooking again"*). Talk is free; nobody leaves the chat to trade.
2. **0:25–0:55 · Live Chat Call & Fade:** Bluff drops the card with exact quote, Phoenix perp + Jupiter event legs, and payoff strip. Sam replies `call 20` (60s Privy setup + Apple Pay shown once). Maya replies `fade 20`. Instant rivalry.
3. **0:55–1:40 · Live Website & Dashboard (`/`, `/dashboard`, `/demo`):** Drop a take in the Take Studio, switch to `/dashboard` showing active Calls & Fades across iMessage/Telegram/Web, scrub the interactive payoff curve, and hit 1-click **Fold** with explicit dollar confirmation.
4. **1:40–2:10 · Trust & On-Chain Proof (`/r/:id` + Solscan):** Open a mainnet SPL Memo v2 receipt + live mainnet trade on Solscan. Show 1-tap Pause/Revoke and state the Privy zero-transfer policy clearly.
5. **2:10–2:30 · Close:** Plug-and-play sources (iMessage, Telegram, Web, and X Chrome Extension). Live URL on screen.

### 2. Technical Video (~2.5 min)
1. **0:00–0:40 · "Model Reads; Code Decides":** Walk through `server/src/sources/` (plug-and-play intake), `server/src/basket/` (multi-belief thesis baskets, deterministic NO-mirror on bearish takes, smart kicker split, floor-rounded sizing, pure-math `payoff.ts`).
2. **0:40–1:30 · Cryptographic Safety & Refusal Demo:** Show `server/src/wallets/policy.ts` (zero `Transfer`/`TransferChecked` rules), `server/src/wallets/sign.ts` (server-side pre-sign instruction & amount guard refusing any over-spend, altered rules hash, or unauthorized transfer), and the live `POST /api/takes/:id/verify` pre-sign guard verifier on `/t/:id`.
3. **1:30–2:10 · Live Execution on Phoenix & Jupiter:** Walk through transaction assembly (`execution/plan.ts`, `phoenix.ts`, `jupiter.ts`, distinct Phoenix child PDAs for multi-leg thesis baskets, `close.ts` sweep & claim, live OrbitFlare mainnet RPC, and `receipts/` SPL Memo v2 SHA-256 stamping).
4. **2:10–2:30 · Architecture & Tests:** Show passing test suite (`916` tests: `850` server + `66` web) across engine, policy refusals, chat loop, live markets, and dashboard API.
