# focal: vision and path

This is the source of truth for what focal is and where it is going. When a decision is settled, update this file to
match.

## 1. What focal is

**Solana put every financial primitive on one chain. focal puts them all in one contact.**

Financial life is scattered: stocks in one app, crypto in another, bets somewhere else, payments in a fourth. Solana
settles spot, perps, prediction markets and payments on one chain against one wallet, but each primitive still has its
own site, so using them is as scattered as before. focal is the front door: a financial companion that is a contact in
iMessage, backed by one non-custodial Privy Solana wallet per member. No app, no seed phrase.

**1-on-1 DM (the companion).** Four jobs, all by text:
- **Keep up with the market.** Ask why an asset is moving and get live prices with a factual catalyst. Make focal an
  analyst on what you watch ("make focal my nvda analyst"), or set a price or odds alert ("if sol drops below $190,
  text me"). focal checks back in when an open position hits a meaningful move or settles.
- **Say what you think will happen.** A view about an event becomes a Jupiter prediction market position; a view about
  a price becomes a Phoenix perp.
- **Invest.** An idea — "AI infrastructure + Solana DeFi, no TSLA", "hedge a hawkish Fed with gold and rates" — becomes
  one portfolio across **Jupiter spot**, **Phoenix perps** and **Jupiter predictions**, with every holding's reason,
  equal weights, the minimum and anything left out. Confirm with `invest 100` (or `buy 100`, `call 100`, 👍); manage
  with `portfolio`, `balance`, `close` and `dashboard`. A perp is 1x unless the member asks for leverage: "gold rips
  this month", then `2x`, reprices the card.
- **Move money with friends**, from the group chat (below), out of the same wallet.

Private DM positions never appear on any group board.

**Group chat (proactive agent).** Add focal to a group, iMessage first. It listens to normal conversation as the group's
proactive investing and money agent: stamping convictions on Solana as verifiable receipts, proactively pricing
actionable Solana positions when clear views appear, answering factual catalyst/price lookups, and tracking outcomes
objectively on the group board. None of that needs a wallet. When someone wants in — or wants to take the opposite side
— they confirm in one reply from their own wallet. The group's tab (who owes whom, splits, P2P USDC sends) runs from
that same wallet. focal is calm and proactive.

There is no app. Everything happens in the chat, apart from one setup link the first time someone puts money down. One
wallet does it all: a member funds it once, and the same dollars back their portfolios and calls, pay what they owe on
the tab and send money to friends in the group.

### The goal

Place in the main track of the Solana Foundation's Perps and Prediction Markets hackathon (submissions close Tue 8 Dec
2026, 4:00 PM ET) with something judges believe people would really use. focal fits the brief's **Consumer** category:
"social and copy trading, markets inside the apps people already use".

Judges ask one question: *could this be a real product that people will actually use?* They look for:
- a real user and problem
- a working end-to-end demo
- a reason it belongs on Solana
- quality of execution

### The insight

- **The rails are unified; the front door isn't.** Solana already puts every primitive behind one wallet. What's missing
  is one place to use them, and the place people already spend their day is their messages.
- **The wedge is the interface, not a primitive.** focal doesn't compete with Jupiter or Phoenix; it sits on top of
  them. What it must be excellent at is turning a message into the right financial action, safely.
- **Group chats are the way in.** Friends hold strong views there and nobody keeps score. focal keeps score for free:
  it receipts every view and checks it against the market, so every friend in the group meets focal before they ever
  put money down, and their private DM is one text away.

### Why this shape

Of 24 recent perps and prediction-market hackathon winners, 13 built a social, mobile or game layer on a venue that
already existed instead of building a new venue. focal is that kind of layer: it creates no markets and uses existing
liquidity only.

## 2. The scoreboard

The first beat: every take counts, money down or not, and nobody has to set anything up.

1. **Silent reader.** focal is a member of the group and reads every message without being tagged. In iMessage that's
   through local macOS Photon (`PHOTON_IMESSAGE=1`): members add focal's line to their own group, and focal speaks
   there once someone has posted. The Telegram bot works the same way.
2. **Infers beliefs.** It reads whole threads, not single messages, and turns them into a structured belief.
   - **A price view** has a subject, direction, time horizon and confidence. "lol Jensen's cooking again, I'm not
     selling" means bullish on NVDA, medium confidence, over a few weeks.
   - **An event view** is "the Fed cuts in December" or "no way OpenAI IPOs before 2027".
3. **Belief receipts.** Every belief is logged with a timestamp and stamped on Solana (a SHA-256 commitment in an SPL
   Memo) as a receipt anyone can verify at `/r/:id`.
4. **Objective accountability.** Each belief is checked against the market, traded or not: once its price has moved 10%,
   at the end of its time frame, or when its event resolves. focal posts a plain receipt check in the chat, by name:
   - Wrong, nothing down: "receipt check — sam called tsla down; it's up 12% since (unfunded)."
   - Right, nothing down: "receipt check — dev called “fed cuts rates in december” (resolved yes, tracked on paper)."
   - With money down: "receipt check — sam called nvda up; it's up 12% since (+$0.60).", or what they lost.
5. **Boards:** "bags", "board", "all talk" (for people who are right but never put money down), "rivalries" and
   "recap". The board ranks members by profit on the baskets they traded plus their hit rate across every logged belief.
6. **Shareable cards:** every resolved belief becomes a card quoting the original message.

## 3. Backing a take

The escalation. focal prices the take as a basket of real positions, and anyone who's sure calls it with one reply.

1. **Builds a basket.** It matches the belief against live markets: a perp on any Phoenix market, plus a Jupiter event
   market (YES or NO) when one matches exactly.
   - The card names its instruments, never an amount, and the least a call on it takes.
   - Every leg shows why it's there, and the member can drop any leg.
2. **Calls in the chat.** The basket arrives as one card that quotes the message it came from. The member calls it by
   replying with their amount, "call 20", which code splits across the legs (a perp and its event kicker 75/25,
   anything else evenly); a plain "call" or a 👍 gets "how much?".
   - That amount is the limit. focal spends it from the member's wallet, rounded down to whole lots, and never more.
   - It's also the most the member can lose: an event deposit is fully funded, and a perp sits in its own isolated
     account, so even with leverage it can at worst be liquidated for its collateral.
   - Anyone in the group can call the card too, for their own amount from their own wallet. Tailing a friend's take
     is copy trading inside the chat.
3. **Fade and rivalries.** "fade" takes the other side of a card, and every card becomes a call vs. fade matchup.
4. **One-time setup.** A member without a wallet gets a setup link right after the card for their own take, or when
   they first call a card. The member signs in with their phone number (Privy), which creates their non-custodial
   Solana wallet, and lets focal act for them on what they confirm in the chat: their calls, and the payments they 👍.
   They add money with Apple Pay or a USDC transfer, once. After that, everything happens in the chat.
   - A member whose chat account isn't their phone number (Telegram, or iMessage by email) gets the link privately,
     and the setup page asks them to confirm which chat account it links before anything is linked.
5. **Holds and tracks.** The member owns the basket in their own wallet and holds it. focal tracks how it's doing and
   posts updates in the chat:
   - when a basket moves 10% or more since the call, or since its last update, at most once per basket per day
   - when an event market resolves, win or lose
   - nothing between 11pm and 9am
6. **Offer cap.** A few offers per person per day at most. If no market matches, there's no offer.

The persona is in [CHARACTER.md](CHARACTER.md). Banter is flavor; usability is the product.

## 4. 1-on-1 DM investing

The private line. A group trade is a call in front of friends; a DM is the member's own portfolio: a belief in, a
researched Solana portfolio out, one confirm to fill it.

1. **Text a belief.** focal reads only the member's words and the few messages before them: "AI infrastructure + Solana
   DeFi, no TSLA", "Solana ecosystem recovery, no memecoins", "hedge a hawkish Fed with gold and rates". A message
   with no belief gets a plain ask for one, not a portfolio.
2. **Code builds the portfolio.** The ask is parsed for its theme, requested count, exclusions and named assets. The
   candidates are grounded in the live catalog — **Jupiter spot** tokens, **Phoenix** perps and **Jupiter prediction**
   markets — and code alone decides what goes in:
   - equal weights in basis points summing to 100%, never a model-chosen percentage;
   - at most five holdings, and at most one event hedge;
   - anything excluded, unpriced, closed or past the cap is left out with a plain reason;
   - a spot holding is a separate unleveraged long swapped through Jupiter; the perp and event holdings form one executable
     basket. A spot token can't be shorted, so a fade uses the matching perp's short or leaves it out.
3. **The proposal card.** It shows a short name, the belief's exact quote, one sentence on the thesis, every holding
   with its venue, side, reason and share, the full left-out list, what the build checked, and the minimum. It never
   picks an amount for the member, and it never gives advice.
4. **Confirm.** `invest 100` — or `buy 100`, `call 100`, or 👍 — is the only thing that moves money. The amount is the
   ceiling: below the minimum or above the wallet's balance it's refused in plain words; at or above it, code splits it
   across the holdings, floors every share, and keeps the leftover cents in USDC. Max loss is the amount confirmed,
   because every leg is a spot long, an isolated perp or a fully funded event deposit.
   - Jupiter spot swaps go through the allowed `JUPITER_SWAP_PROGRAM`, and the server's spot allowlist holds every swap
     to the allowlisted mints and the member's own token accounts. Jupiter returns a different route on each build;
     one the guard refuses is rebuilt, never signed.
   - A confirmed fill posts a Solana receipt in the thread; nothing is signed ahead of the confirm.
5. **Manage.** `portfolio` reads the open positions with their current marks, `balance` reads cash and positions,
   `close` (or `sell nvda` for one) closes them and returns the proceeds to the wallet as USDC, and `dashboard` points at the web view. A DM belief is a
   receipt only: it is never logged for the social game, so no group board, verdict, rivalry or frozen call sees it.

## 5. Success criterion

The scoreboard asks nothing of anyone: a take has its receipt the moment it's said. Backing one has this bar:

A new friend goes from a belief to a filled portfolio in under sixty seconds — or from being added to the group to
holding a live basket.

- **Join:** someone adds focal's contact to the group, or texts focal 1:1. There are no setup screens for the group.
- **Text:** in the DM, one belief becomes one proposal with every leg, weight and left-out name already decided.
- **Set up:** one link. The member signs in with their phone number and adds money with Apple Pay.
- **Confirm:** `invest 100` in the DM, or `call 20` in the group, split by code across the legs. There are no wallet
  pop-ups or venue screens.
- **Track:** the portfolio or basket's performance shows up in the chat on its own or on `portfolio` / `dashboard`.
  Nobody checks anything by hand.

## 6. Venues

- **Phoenix perps** (Ellipsis Labs): a fully on-chain order book with 115 markets covering crypto, US stocks, ETFs,
  commodities and FX. REST API, WebSocket feeds and the Rise SDK.
- **Jupiter Prediction API** (beta): event markets with order books. It lists
  sports, politics, crypto, economics, finance and tech events. Stock markets there are thin, so most stock takes become
  perp-only baskets.
- **Jupiter spot**: ten pinned SPL tokens on Solana — SOL, JITOSOL, JUP, WBTC, WETH, BONK, WIF, PYTH, RAY, HNT — plus
  Jupiter-verified tokenized stocks and commodities (xStocks, Ondo and the like, synced every 15 minutes), bought and
  sold with USDC through Jupiter's swap. The registry is the one allowlist: code fixes the canonical mints, the
  signing guard refuses any other, and a frozen or unpriced token is left out of a build rather than quoted stale.

**Why Solana:**
- **One wallet reaches every primitive.** All three venues settle on Solana, so the same USDC backs a spot buy, a perp's
  collateral, a prediction deposit and a payment to a friend, with nothing to bridge. That is what lets one
  conversation reach all of them.
- **Small amounts are worth doing.** Fees and confirmation are fast and cheap enough that a $20 portfolio split three
  ways, or a $5 call taken mid-conversation, is worth filling.
- **Receipts for every message.** A receipt is a memo on Solana, cheap enough to stamp every take in a group chat and
  public enough that anyone can check it.

## 7. Principles

- **Go where the chat already is.** Nobody moves their group chat to a new app. focal is a contact that joins the chats groups already use — and the same contact takes a private belief.
- **The model reads; code decides.**
  - The model turns banter or a DM belief into a structured view and reads what a market's question means.
  - Sizes, portfolio weights, caps, market matches, exclusions, sides, orders, payoffs and outcomes come from
    deterministic code.
  - When anything is ambiguous, there's no offer.
- **Always show the quote.** Every offer and portfolio carries the exact words it came from, because reading beliefs
  from banter will sometimes misfire.
- **Always show what was left out.** A portfolio lists every asset or market the build considered and didn't hold, with
  the plain reason: excluded by the member's rule, no live price, market closed, past the cap.
- **Members own their positions.** A member buys into a bundle of spot, perps and prediction markets and holds it in
  their own wallet. focal never holds a position or runs a fund; it builds and tracks.
- **focal acts only on a confirmation, for the amount confirmed.**
  - Each member authorises focal once, at setup. After that, focal moves their money only when they confirm in the chat
    ("invest 100", "call", "call 20", "fade 20", "close", or a 👍; for a payment, their own 👍 or "confirm" on focal's
    readback), and only for the amount that confirmation covers.
  - **What Privy's policy enforces** (`policy.ts`, on every member's wallet, whatever focal's server asks): focal's
    signer may call only the trading venues (Phoenix, Ember, Jupiter prediction, Jupiter spot), the Associated Token and
    Compute Budget programs, Jupiter's swap for the gas swap, allowlisted spot swaps and the swap of a prediction's JupUSD payout back
    to USDC, a close of the member's own
    token account back to them, and one kind of token move: a legacy SPL Token USDC `TransferChecked` whose authority is
    the member's own wallet, at most $500, alongside a Memo instruction. No SOL transfers (the System program isn't
    allowed), no Token-2022, no other mint. The policy can't pin the recipient or the memo's text.
  - **What focal's server signer enforces** (`sign.ts`, before anything reaches Privy): a transfer is signed only under
    a payment confirmation, never a basket one. That transaction is exactly one USDC transfer of at most the amount read
    back, from the member's own USDC account to the canonical USDC account of the one group member the readback named,
    whose focal wallet is verified; one memo carrying focal's commitment to that payment; and, only if the recipient has
    no USDC account yet, the instruction that creates it. Nothing else, and never to a typed address. focal's payment
    service also refuses any payment over the $500 single-send cap before it's read back and again at the 👍. A spot
    swap must be on the token allowlist, from or into the member's own accounts, and only for the confirmed amount.
  - Members can pause focal or revoke it at any time.
- **Private stays private.**
  - A DM belief is a receipt and a portfolio, not a group post. DM positions never enter a group board, the all-talk
    board, a recap, a rivalry or a frozen call.
  - A group's cards never see the DM's portfolio, and a DM's offers have their own cap; neither kind of chat uses up the
    other's.
- **focal keeps the tab; members pay each other from the same wallet.**
  - focal records bills and IOUs in the group as pairwise balances, read back in the chat with every amount from code.
    Whoever posts a bill paid it, and an odd cent lands on them.
  - "pay sam 21" settles what the payer owes; "send sam $20 for coffee" (or "send $20 to sam") is money owed or not,
    and never touches the tab. Both are read back ("maya, $21 to sam from your focal wallet. 👍 to send.") and go only
    on the payer's own 👍, "confirm" or "send it", in USDC from their focal wallet. Anyone else's 👍 does nothing.
  - Before keeping a payment, focal checks both members have a focal wallet, neither paused, and the amount is within
    the single-send cap ($500). A typed address is refused; a name is only ever someone in this group.
  - If the payee has no USDC account yet, the payer's wallet pays the rent to create it (about 0.002 SOL, from the
    payer's own SOL), on top of the amount sent.
  - A paid payment's Solscan link is posted in the chat, so anyone there can tie both wallet addresses to the members
    named in the readback.
  - A debt paid any other way is settled by the creditor: their "maya paid me", or their 👍 or "got it" on the
    debtor's "paid sam 21 in cash".
  - Tabs stay off the scoreboard. The only crossover is the nudge: a debtor who called a basket since the tab opened
    hears about it.
- **Fees and receipts.** Privy pays members' network fees where it can. Phoenix's account setup and Jupiter's event
  orders need a little SOL of the member's own. So a member's first trade starts by swapping about $1.10 of their
  USDC into SOL, inside the amount they called; the SOL stays theirs. focal's own small key signs only the on-chain
  receipts of beliefs, never anyone's money.
- **No investment advice.** focal never tells anyone what to buy. It only builds portfolios and baskets from views
  members have already stated in their own words, and shows the reasoning and the excluded names.
- **The amount is the limit.** There are no fixed spending limits. focal never sizes a portfolio or basket: the
  member's call sets the amount (any amount down to the card's minimum, where each leg's share still buys its smallest
  order), code splits it across the holdings, and focal never spends past it.
- **Agents watch; they never trade.** A member's analyst beat or price or odds alert only texts them, never overnight,
  and acting on it takes the member's own confirm. No DCA, no recurring buys, no autonomous trading and no MCP bridge.
  focal builds and trades only when a member asks and confirms.
- **Rare offers.** A group gets a few offers a day; a DM has its own, larger cap, and neither counts against the other.
  None without a real market.
- **Human feel, never a human claim.** focal feels like a person in the chat but never says it is one if asked.

## 8. The walkthrough

The companion first, then the group chat:
1. In a **1-on-1 DM**, ask why a market is moving and get a live answer; make focal an analyst on it.
2. Say an idea ("AI infra + Solana DeFi, no TSLA"). focal answers with one portfolio across Jupiter spot, a Phoenix
   perp and a Jupiter prediction, equal weights, a reason for each, and the names it left out. `invest 100` fills it
   and posts a Solana receipt; `portfolio` and `close` manage it.
3. In a **group chat**, someone says a take. focal stamps it on Solana, and the receipt opens on Solscan. focal prices
   it; a new friend sets up with one link and calls it within 60 seconds, and another fades it.
4. The market answers. focal posts the receipt check by name, and the board shows who's up. The group splits dinner
   and pays in USDC from the same wallets.

## 9. Open risks

- **Distribution** (the biggest): answered by living in the group chats people already use, and by asking nothing of
  anyone until they want to put money down. The DM gives the same contact a private, useful first job.
- **Trust:** answered by a confirmation for every money movement, never past the amount confirmed, plus Privy policies
  and showing the exact quote, every weight, every left-out name and every number.
- **Inference misfires:** answered by showing the exact quote with every offer and failing closed on ambiguity; in a DM,
  an unclear belief gets a question, not a portfolio.
- **Market coverage:** the portfolio and basket are only as good as the markets they can match, so check Jupiter's live
  spot and event books early.
- **iMessage transport:** iMessage runs through local macOS Photon reading the Messages database on one Mac. Telegram
  is the transport that needs no Mac.
