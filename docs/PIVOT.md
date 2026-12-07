# focal — your proactive investing assistant in your phone and group chats

**Date:** 6 December 2026  
**Status:** Shipped on `main`

**Rename complete (6 Dec 2026):** Bluff → **focal**, with the Night Graphite palette and golden-angle phyllotaxis
iris. The canonical mark, palette, type, dot language and chat footprint are in
[brand/BRAND_KIT.md](brand/BRAND_KIT.md); the name selection is recorded in
[brand/REBRAND_EXPLORATION.md](brand/REBRAND_EXPLORATION.md) §3.04. The product is focal in every user-facing place.
Internal environment variables (`BLUFF_*`) and `data/bluff.sqlite` keep their legacy names for compatibility.

**Positioning:** focal is **not** narrowly a "belief-to-investment" widget — it is **your proactive investing assistant
in your phone and group chats**. DMs are simply your private channel to the same proactive assistant: it builds
researched Solana portfolios on demand, answers market lookups, checks back in proactively when your open positions
move or settle, and in group chats listens on a lull to stamp calls, surface priced cards, track outcomes, and settle
tabs — while remaining strictly confirm-only whenever money moves.

---

## 1. Why This Pivot

focal (formerly codenamed Bluff) started as a group-chat dare and receipts bot: add it to iMessage, get your takes
stamped on Solana, get a verdict when you're wrong or all talk, and back takes with 1x Phoenix perps + Jupiter
predictions.

That product had a viral social wedge, **but it stopped short of a complete investing platform — and the dare/roast
persona felt like a casino bot rather than a trusted financial product**:
- It explicitly dropped **1-on-1 DMs**, so users could never text focal privately to express a serious investing belief.
- It only matched single-asset or explicit 1–3 belief takes, not broad investing theses (*"AI infrastructure + Solana DeFi, no TSLA"*).
- It lacked **Spot Solana holdings**, limiting users to perps and event contracts even when they simply wanted to own SOL, JUP, or JitoSOL spot.
- In group chats, framing the agent around "dares" and roasts conflicted with the calm, high-trust persona people expect from an investing & money agent.

Meanwhile, consumer AI money agents like [Flip](https://fliptexts.com/) validated the exact positioning — *"text your belief, get a researched portfolio in iMessage"* — **except TradFi chat agents still have brokerage execution stuck on waitlists**. focal already has **live, non-custodial Solana execution, a strict Privy signing policy, Apple Pay on-ramping, and P2P USDC payments**.

By distilling that 1-on-1 belief-to-portfolio model onto focal's live Solana rails — **and reframing the agent in group chats as a calm, proactive investing & money agent rather than a dare/roast bot** — focal becomes one cohesive consumer Solana investing platform living natively inside iMessage. Every existing group capability (on-chain receipts, scoreboards, call-vs-fade matchups, catalyst lookups, and group tabs/P2P USDC) stays intact underneath.

---

## 2. The Two-Mode Product Model (One Wallet, One Persona, Two Surfaces)

Every member sets up once (one link → phone sign-in → non-custodial Privy Solana wallet + Apple Pay/USDC). That single wallet — and the same calm, sharp agent persona ([CHARACTER.md](CHARACTER.md)) — powers both modes:

| Mode | User Job | How It Works | Privacy Boundary |
| --- | --- | --- | --- |
| **1-on-1 DM Investing** *(new)* | *"Turn my investing conviction into a real Solana portfolio without leaving iMessage."* | Text any belief or theme (`"AI infra + Solana DeFi, no TSLA"`). focal builds a researched portfolio across **Jupiter Spot**, **Phoenix 1x Perps**, and **Jupiter Predictions** with equal weights, sanitized 1-line rationales, and a transparent left-out list. Confirm with `invest 100` / `buy 100` / `call 100` / 👍. Manage via `portfolio`, `balance`, `fold`, `dashboard`. | Private `dm:<app>:<target>` scope. Never leaks onto public `/g/:groupId` boards, scorecards, matchups, or group recaps. Visible only on the member's own `/dashboard`. |
| **Group Chat — Proactive Agent** *(reframed & preserved)* | *"Have an investing & money agent right inside the crew's chat."* | Listens quietly to normal conversation, stamps stated convictions on Solana (SPL Memo v2), proactively drops a priced Solana card when real conviction matches live liquidity, tracks outcomes objectively on the group board, runs call-vs-fade matchups when friends disagree, answers factual catalyst/price lookups (`lookup.ts`), and splits group tabs/P2P USDC (`split 84 with sam maya`, `pay sam`) — without goading or casino banter. | Public/group-scoped per group share key. |

**The flywheel:** In group chats, focal earns trust passively by acting as a sharp, unobtrusive investing & money agent — answering market lookups, keeping verifiable receipts, proactively pricing convictions, and splitting tabs with zero setup friction. Once someone funds their Privy wallet to take a position or settle a tab, they already have a funded personal Solana investing agent waiting in their 1-on-1 iMessage DMs.

---

## 3. What Was Built (6 December 2026)

1. **Jupiter Spot Solana Rail** (`server/src/venues/spot.ts`, `server/src/basket/spot.ts`, `server/src/execution/spot.ts`, `server/src/wallets/sign.ts`)
   - Curated 10-token mainnet SPL allowlist: `SOL`, `JITOSOL`, `JUP`, `WBTC`, `WETH`, `BONK`, `WIF`, `PYTH`, `RAY`, `HNT` with live USD pricing via Jupiter Price API.
   - First-class `SpotLeg` (`kind: "spot"`, 1x long-only) integrated across sizing, payoff curves, fading (converts to matching Phoenix short perp if available), rendering, paper execution, live Jupiter `/swap/v2/build` buys & sells, tracking, and `fold`/`close`.
   - Strict server-side signer guards (`jupiter_spot_buy`, `jupiter_spot_sell`) verify mint allowlist, member-owned ATAs, spend ceiling, and zero SPL transfer injection — reusing the already-permitted `JUPITER_SWAP_PROGRAM` with **zero changes to `server/src/wallets/policy.ts`**.

2. **Belief-to-Portfolio Thesis Engine** (`server/src/portfolio/`, `server/src/http/takes.ts`)
   - Adapted from Tabbie's deterministic thesis-basket architecture (`constraints.ts`, `themes.ts`, `builder.ts`, `model.ts`, `index.ts`).
   - Deterministic code parses count (`2..5` holdings), exclusions (`without TSLA`, `no memecoins`), and named-only vs. thematic prompts; builds a grounded shortlist over focal's live Solana catalog (Spot + Phoenix 115 perps + Jupiter Predictions); sanitizes every 1-line rationale (rejecting return claims, price targets, and financial advice); assigns equal basis-point weights summing to `10,000`; lists every excluded or unavailable asset honestly in `leftOut`; and constructs an executable focal `Basket`.
   - Exposed via `POST /api/portfolio/build` and wired directly into 1-on-1 DMs through `dmPortfolioBuilder` (`server/src/bot/dm.ts`, `server/src/main.ts`), with deterministic offline fallback when `OPENAI_API_KEY` is unset.

3. **1-on-1 DM Investing & Transport Consolidation** (`server/src/bot/dm.ts`, `server/src/imessage/photon.ts`, `server/src/bot/telegram.ts`, `server/src/main.ts`)
   - Unlocked 1-on-1 DMs on local macOS Photon iMessage (`PHOTON_IMESSAGE=1`) and Telegram (`telegram.ts`), with immediate responses (no group pacing delay), dedicated DM daily cap (25/day), and full `invest` / `buy` / `portfolio` / `balance` / `fold` / `dashboard` / `help` handling.
   - **Deprecated hosted `messages.dev`**: removed from runtime startup in `server/src/main.ts` and unmounted `/messages-dev/webhook`; local macOS Photon (`PHOTON_IMESSAGE=1`) is now the sole runtime iMessage transport.

4. **Distilled Consumer Fintech UI & DM Demo** (`web/src/screens/Landing.tsx`, `Dashboard.tsx`, `Demo.tsx`, `web/src/lib/bayer.ts`)
   - Rebuilt `/` and `/dashboard` around clean consumer fintech restraint (~105 words of landing copy, zero prose walls) with focal's dot language and Night Graphite brand system.
   - Tabbed `/dashboard` (`Positions · New portfolio · Waiting · Rivalries · Settled`) supporting Spot, 1x Perp, and Prediction legs alongside inline read-back Fold confirmation and live Portfolio Studio.
   - Added interactive **1-on-1 DM** mode alongside Group Chat in `/demo`.

---

## 4. Hard Invariants & Explicitly Left Out

### Invariants Held
- **Model reads; code decides.** No LLM chooses weights, sizes, mints, or order parameters.
- **Confirm-only execution.** Money moves only after an explicit chat/web confirmation for the confirmed dollar ceiling.
- **Privy policy unchanged.** `server/src/wallets/policy.ts` has 0 lines modified; zero open transfer authority, zero System SOL transfer, and capped ≤$500 confirmed P2P USDC payment only.
- **Additive over group features.** Existing group receipts, verdicts, boards, rivalries, tabs, and catalyst/quote lookups (`server/src/bot/lookup.ts`) remain intact.

### Explicitly Left Out of This Release
- No automated workflows, recurring DCA, or standing triggers.
- No autonomous/unconfirmed trading.
- No living background research threads or unsolicited proactive nudges.
- No external MCP / Claude / ChatGPT assistant bridge.

---

## 5. Brand & Voice Follow-Ups

- **Rename: complete.** The product, docs and assets are **focal**; the canonical kit is
  [brand/BRAND_KIT.md](brand/BRAND_KIT.md). Retired Bluff plaque assets are history only.
- **Group voice string pass (`server/src/bot/voice.ts`, `server/src/social/`):** Continue aligning any remaining legacy
  dare/roast chat copy in code to the calm, proactive agent persona in [CHARACTER.md](CHARACTER.md). Docs are aligned;
  code strings are tracked separately.

---

## 6. Verification Snapshot

- `npm run typecheck` — **0 errors** (`server` + `web`)
- `npm test` — **1,535 / 1,535 passing** (`1,416` server across `78` test files + `119` web across `10` test files)
- `npm run build -w web` — clean production Vite bundle
