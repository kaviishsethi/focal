# focal: hackathon submission and pitch

**Solana Foundation Perps and Prediction Markets hackathon · Consumer category**

## One line

**Solana put every financial primitive on one chain. focal puts them all in one contact.**

## The hook

focal is a financial companion in iMessage. Text it like a friend: ask why a market is moving, say what you think will
happen, get a portfolio across Solana spot, perps and prediction markets, and pay a friend back, all in one thread
and from one non-custodial wallet. No app, no seed phrase: a phone number and Apple Pay.

## The problem

1. **Financial life is scattered.** Stocks in one app, crypto in another, bets somewhere else, another app to pay friends. Each
   kind of asset has its own platform, account and balance.
2. **Solana unified it underneath.** Spot, perps, prediction markets and payments settle on one chain, against one
   wallet and one USDC balance.
3. **But nobody unified the front door.** Each primitive still has its own site: a swap aggregator, a perps exchange,
   a prediction market, a wallet app, an on-ramp. You have to know where to go and how each works. Most people never
   start, and the ones who do juggle five tabs to act on one idea.

## What focal does

One contact, four jobs, all by text:

1. **Keep up with the market.** "why is nvda moving?" gets live prices and a factual catalyst. "make focal my sol
   analyst" starts a beat that texts real news on what it watches. "if sol drops below $190, text me" sets a price or
   odds alert. focal checks back in when an open position moves or settles.
2. **Say what you think will happen, in financial terms.** "fed cuts in december" becomes a Jupiter prediction market
   position; "gold rips this month" becomes a Phoenix perp plus a matching prediction market, and replying `2x` reprices
   the perp with leverage. Saying a view and holding it are one step apart.
3. **Invest.**
   > **You:** AI infrastructure + Solana DeFi, no TSLA
   >
   > **focal:** one portfolio across Jupiter spot, a Phoenix perp and a Jupiter prediction market, with a reason for
   > every holding, equal weights, the minimum, and *TSLA: excluded by your rule*.
   >
   > **You:** invest 100

   Code splits the amount across the holdings and floors every share. `portfolio`, `balance` and `close` manage it in
   the same thread, and `close` returns the proceeds as USDC.
4. **Move money with friends.** In a group chat: "split 84 with sam maya", "pay sam", "send jo $15 for coffee". USDC
   from the same wallet, on the payer's own 👍.

**The same contact in a group chat** is the second act. It stays quiet until it's useful: it stamps each stated view on
Solana as a receipt anyone can check, prices a view when a real market exists so friends can join or take the other
side, keeps an objective scoreboard, and keeps the tab. None of that needs a wallet. Every friend in the group meets
focal before they ever put money down, and their private DM is one text away.

## Why it's built this way

- **The wedge is the interface, not a primitive.** focal doesn't compete with Jupiter or Phoenix; it sits on top of
  them. What it has to be excellent at is one thing: turning a message into the right financial action, safely.
- **Go where people already are.** Nobody moves their group chat to a new app. iMessage is already open; focal is just
  another contact in it.
- **The model reads; code decides.** The model turns words into a structured view. Deterministic code picks every
  holding, weight, size, order and payoff, and lists everything it left out. No model ever chooses an amount.

## Why Solana

- **One wallet reaches every primitive.** Phoenix perps (crypto, US stocks, ETFs, commodities, FX), Jupiter spot and
  Jupiter prediction markets all settle on Solana. The same USDC backs a spot buy, a perp's collateral, a prediction
  deposit and a payment to a friend, with nothing to bridge. That's what lets one conversation reach all of them.
- **Small amounts are worth doing.** Sub-cent fees and fast confirmation make a $20 portfolio split three ways, or a $5
  view backed mid-conversation, worth filling.
- **Receipts for every message.** An SPL Memo costs a fraction of a cent, so focal can stamp every view in a group
  chat and nobody can quietly edit the scoreboard.

## Trust

The first fear about a bot in your iMessage is that it can touch your money. focal is limited by construction:

- **Confirm-only.** Nothing moves until the member confirms, and the confirmed amount is the ceiling. Every leg is a
  spot long, a perp in its own isolated account (1x unless leverage is asked for) or a fully funded prediction deposit,
  so the most anyone can lose is what they confirmed.
- **The signer can't take funds.** focal's signer on each member's non-custodial Privy wallet is bound by a policy that
  allows only the trading venues, Jupiter's swap, closing the member's own token account, and one USDC transfer of at
  most $500 for a payment the member confirmed. No SOL transfer, no open token transfer.
- **The server checks before signing.** `sign.ts` binds every instruction to the confirmed plan and refuses anything
  else, including any spot token outside the allowlist. A
  Jupiter route the guard refuses is rebuilt, never signed.
- **Agents watch; they never trade.** Alerts and analyst beats only text the member.
- **Private stays private.** Nothing from a DM reaches a group.
- **One tap to stop.** Pause or remove focal on `/access`; positions stay in the member's own wallet.

## Built during the hackathon

Everything, starting 1 Dec 2026: the DM companion and portfolio builder, live execution on Phoenix, Jupiter spot and
Jupiter prediction markets, the signer policy and guard, agents and alerts, group receipts and the scoreboard, tabs and
USDC payments, iMessage (local Photon) and Telegram transports, and the web setup, access and dashboard.

Third-party components are the venues' public APIs and SDKs, Privy, and the npm dependencies in `package.json`.

## Video shot lists

### Pitch video (~2.5 min)

1. **0:00–0:20 · Scattered.** Five apps on a phone: a broker, a wallet, a DEX, a prediction market, a payments app. "Even on
   Solana, every primitive has its own site."
2. **0:20–0:40 · One contact.** Open iMessage, text focal "why is sol moving?" and get a live answer. "make focal my
   sol analyst."
3. **0:40–1:15 · A view becomes a portfolio.** "AI infra + Solana DeFi, no TSLA". The card: spot, a perp and a
   prediction leg, a reason each, equal weights, *TSLA: excluded by your rule*. `invest 100`, the fill, `portfolio`.
4. **1:15–1:35 · Setup, once.** Phone sign-in and Apple Pay. No seed phrase, no wallet app.
5. **1:35–2:05 · The group chat.** A friend says "fed cuts in december, lock it". focal stamps it, prices it, one friend
   calls 10 and another fades 10. Later: "split 84 with sam maya", paid in USDC.
6. **2:05–2:30 · Trust and close.** Confirm-only, the signer that can't move funds, one-tap pause. "Solana put every
   primitive on one chain. focal puts them in one contact."

### Technical video (~2.5 min)

1. **0:00–0:35 · The model reads; code decides.** `server/src/portfolio/` and `server/src/basket/`: the model proposes,
   code grounds candidates in the live catalog, sets equal basis-point weights and writes the left-out list.
2. **0:35–1:15 · Three venues, one wallet.** `server/src/venues/` and `server/src/execution/`: Jupiter spot swaps,
   Phoenix isolated perps and Jupiter prediction orders from the same USDC balance, each requoted and reconciled on
   proof.
3. **1:15–1:50 · Signing policy and refusals.** `server/src/wallets/policy.ts` (no open transfers; the one confirmed
   USDC payment) and `sign.ts` (per-instruction guard, spot allowlist, amount ceiling).
4. **1:50–2:15 · The companion.** `server/src/bot/` and `server/src/agents/`: DM conversation and lookups, agents that
   only text, and the wall between DM and group.
5. **2:15–2:30 · Receipts and tests.** SPL Memo commitments verified at `/r/:id`, and the full passing test suite.
