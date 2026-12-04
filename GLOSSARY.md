# Bluff

Bluff lives in group chats, iMessage first and Telegram too. It hears what people believe, offers a basket that backs
it, and keeps score. These are the words the product and the code share.

## Who's in the chat

**Bluff**:
The bot in the group, and the product: the deadpan friend who keeps the receipts (docs/CHARACTER.md).
_Avoid_: assistant, AI, agent, tool

**Group**:
One group chat Bluff has joined (iMessage or Telegram).
_Avoid_: channel, room, server

**Member**:
A person in a group. Each member has their own wallet and offer cap.
_Avoid_: user (in anything a person reads), trader, player

## From talk to trade

**Belief**:
What a member actually thinks, read from a whole thread: subject, direction, time horizon and confidence, plus the exact
quote it came from. Every belief is logged with a timestamp, traded or not.
_Avoid_: take, call, prediction, signal (in the code)

**Basket**:
The set of positions offered to back one belief: usually a Phoenix perp, plus a Jupiter event market when one matches.
The member who buys it owns it, in their own wallet, and holds it as long as they like. Bluff never holds one.
_Avoid_: bundle, portfolio, trade

**Leg**:
One position inside a basket, with the reason it's there. A member can drop any leg before confirming.
_Avoid_: order, component

**Offer**:
A basket shown as one card in the chat, built from one member's belief. That member gets a few a day at most, and
none when no market matches. Anyone in the group can call it.
_Avoid_: suggestion, recommendation, advice

**Dare**:
An offer in Bluff's voice: "if you're so confident, why don't you actually put your money where your mouth is".
_Avoid_: challenge, bet (a dare is backed by real positions, not a side bet)

**Tail**:
Calling a basket built from someone else's belief, for your own amount from your own wallet.
_Avoid_: copy, follow

**Maximum loss**:
The most one basket can lose: the amount it was called for, because every leg is a 1x perp or an event deposit.
_Avoid_: budget, stake

**Setup**:
The one link a member opens the first time. They sign in with their phone number, which creates their wallet. They set
Bluff to act for them on their calls, and add money.
_Avoid_: onboarding, signup, app

**Amount**:
The dollars a member puts on a basket when they call it ("call 20"), split equally across its legs; a plain "call" or
a 👍 gets "how much?". Bluff never spends more than that on the basket. There are no fixed spending limits.
_Avoid_: limit, allowance, budget

**Confirm**:
A member's "call", "pay" or 👍 in the chat, or an amount on its own ("20") in reply to a card or to its "how much?". It's
the only thing that lets Bluff move that member's money, and only for the amount it covers.
_Avoid_: approve, sign (in anything a person reads)

## Money in the group

**Bill**:
What a lost loser-pays bet becomes: the loser owes the winner the bet's exact amount, in USDC. It never changes once
sent.
_Avoid_: split, expense, tab

**Share**:
The loser's line on a bill: the amount they pay, which they confirm themselves before Bluff moves it.
_Avoid_: portion, cut

**Readback**:
Bluff's restatement of a bet or a bill in its own words, with every number from code. The bet's parties confirm a
bet's readback to lock it; the winner confirms a bill's readback to send it.
_Avoid_: summary, preview

**Receipt**:
The on-chain record of a belief, stamped on Solana so anyone can verify what was said and when.
_Avoid_: proof, log

## Tracking

**Update**:
A message Bluff posts in the group about how a member's basket is doing: on a move of 10% or more since the call or
the last update (at most once a day per basket), and when an event market resolves. Never between 11pm and 9am.
_Avoid_: alert, notification, report

## Venues

**Phoenix**:
Ellipsis Labs' on-chain perps order book on Solana (about 110 markets: crypto, US stocks, gold, FX).

**Jupiter Prediction**:
Jupiter's event markets with order books (beta), currently sourced from Polymarket. A leg can be YES or NO.
