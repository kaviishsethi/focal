# focal

focal is one contact for every financial primitive on Solana, in the messages people already use, iMessage first and
Telegram too. In a 1:1 DM it keeps a member up with the market, turns what they think into positions and builds
Solana portfolios; in a group it keeps receipts, builds baskets and keeps the tab. These are the words the product and
the code share.

## Who's in the chat

**focal**:
The bot and the product: the calm financial companion that answers market questions, keeps the receipts, and builds a
portfolio from a belief (docs/CHARACTER.md).
_Avoid_: assistant, AI, agent (an agent is something a member makes; see below), tool

**Agent**:
A watcher a member makes in their DM ("make focal my nvda analyst", "if sol drops below $190, text me"): an analyst
beat that texts real news on what it watches, or a one-shot trigger that texts when a live price or event odds cross a
line. At most ten per member, quiet overnight. An agent only ever texts; acting on its alert takes the member's own
confirm.
_Avoid_: bot, automation, autopilot

**DM mode**:
A member's private 1:1 chat with focal, on iMessage or Telegram, where a belief becomes one portfolio proposal and only
that member's confirm fills it. DM beliefs and positions never enter a group board, verdict, rivalry or the recap.
_Avoid_: private group, channel, room

**Group**:
One group chat focal has joined (iMessage or Telegram).
_Avoid_: channel, room, server

**Member**:
A person in a group or a DM. Each member has their own wallet.
_Avoid_: user (in anything a person reads), trader, player

## From talk to trade

**Belief**:
What a member actually thinks, read from a whole thread: subject, direction, time horizon and confidence, plus the exact
quote it came from. Every belief is logged with a timestamp, traded or not. A DM belief is stamped but never logged for
the social game.
_Avoid_: take, call, prediction, signal (in the code)

**Portfolio proposal**:
The card focal posts in a DM for one belief: up to five holdings across Jupiter spot, Phoenix perps and Jupiter
prediction markets, each at an equal weight (basis points summing to 100%), each with one plain-English reason, plus the
minimum and the left-out list. Code decides every holding and weight. It chooses no amount for the member and is not
advice.
_Avoid_: recommendation, allocation advice, signal

**Spot leg**:
One unleveraged long position in an allowlisted Solana token, bought with USDC through Jupiter spot at the token's live
price. It rises and falls with the token and can lose at most what went in. The allowlist is ten pinned mints (SOL,
JITOSOL, JUP, WBTC, WETH, BONK, WIF, PYTH, RAY, HNT) plus Jupiter-verified tokenized stocks and commodities (NVDAx and
the like). A spot token can't be shorted, so a fade uses the matching Phoenix perp's short or leaves
it out.
_Avoid_: altcoin pick, token shill

**Left out**:
An asset or market the build considered and did not hold, with the plain reason: excluded by the member's rule, no live
price right now, market closed or too thin, or past the five-holding cap. Every proposal shows its left-out list.
_Avoid_: rejected, skipped

**Basket**:
The executable set of positions behind a trade: usually a Phoenix perp, plus a Jupiter event market when one matches. A
portfolio's perp and prediction holdings form one basket; its spot holdings are swapped separately. The member who buys
it owns it, in their own wallet, and holds it as long as they like. focal never holds one.
_Avoid_: bundle, portfolio (a basket is the executable part), trade

**Leg**:
One position inside a basket or a portfolio holding, with the reason it's there. A member can drop any leg before
confirming a group call.
_Avoid_: order, component

**Offer**:
A basket shown as one card in a group chat, built from one member's belief. Anyone in the group can call it.
_Avoid_: suggestion, recommendation, advice

**Proactive offer**:
A priced basket focal posts in a group chat when a member's stated conviction matches live liquidity. It quotes the
message, lists the legs and the minimum, and anyone in the group can call it or fade it. focal posts one only when
there is a real market, then stops.
_Avoid_: dare, challenge, recommendation

**Tail**:
Calling a basket built from someone else's belief, for your own amount from your own wallet.
_Avoid_: copy, follow

**Maximum loss**:
The most one portfolio or basket can lose: the amount it was invested for, because every leg is a spot long, a perp in
its own isolated account (at worst liquidated for its collateral, at any leverage) or a fully funded event deposit.
_Avoid_: budget, stake

**Setup**:
The one link a member opens the first time. They sign in with their phone number, which creates their wallet. They let
focal act for them on what they confirm, and add money.
_Avoid_: onboarding, signup, app

**Amount**:
The dollars a member puts on a portfolio or basket ("invest 100", "call 20"). Code splits it: a portfolio divides it
equally across the holdings; a basket gives a perp's event kicker 25% (at least its $5 order) and the perp the rest;
other legs split evenly; every share rounds down. A plain "call" or a 👍 gets "how much?". focal never spends more than
that on the portfolio or basket.
_Avoid_: limit, allowance, budget

**Confirm**:
A member's "invest", "buy", "call", "fade", "close" or 👍, or an amount on its own ("20") in reply to a card or its
"how much?". It's the only thing that lets focal move that member's money, and only for the amount it covers.
_Avoid_: approve, sign (in anything a person reads)

**Close**:
A member's "close", "close nvda" or "sell nvda": sells or unwinds their open positions (or the one named; "nvda"
names NVDAx too) and returns the proceeds to the wallet as USDC. "fold" and "cash out" still work.
_Avoid_: fold (in anything a person reads), exit, liquidate

## Money in the group

**Receipt**:
The on-chain record of a belief, stamped on Solana so anyone can verify what was said and when.
_Avoid_: proof, log

## Tracking

**Update**:
A message focal posts in the group about how a member's basket is doing: on a move of 10% or more since the call or
the last update (at most once a day per basket), and when an event market resolves. Never between 11pm and 9am.
_Avoid_: alert, notification, report

## Venues

**Phoenix**:
Ellipsis Labs' on-chain perps order book on Solana (115 markets: crypto, US stocks, ETFs, commodities, FX). A focal perp
leg sits in its own isolated child account. It is 1x unless the member asks for leverage ("2x" in the take, or as a
reply to the card), capped at the market's max and at 20x. Closing it sweeps the collateral back to the wallet as USDC.

**Jupiter Prediction**:
Jupiter's event markets with order books (beta). A leg can be YES or NO. Jupiter may swap the USDC deposit into JupUSD
inside the order; a sale or claim pays out in JupUSD, which focal swaps back to USDC.

**Jupiter Spot**:
Jupiter's swap into and out of the allowlisted Solana tokens: ten pinned mints plus Jupiter-verified tokenized assets.
The token registry is the one allowlist; the signing guard refuses any other mint.
