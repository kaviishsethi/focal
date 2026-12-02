# Bluff

Bluff lives in group chats, iMessage first and Telegram too. It hears what people believe, offers a basket that backs
it, keeps score and splits the bill. These are the words the product and the code share.

## Who's in the chat

**Bluff**:
The bot in the group, and the product: the deadpan friend who keeps the receipts (docs/CHARACTER.md).
_Avoid_: assistant, AI, agent, tool

**Group**:
One group chat Bluff has joined (iMessage or Telegram).
_Avoid_: channel, room, server

**Member**:
A person in a group. Each member has their own wallet, maximum loss and offer cap.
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
A basket shown to a member as one card with one button. A member gets a few a day at most, and none when no market
matches.
_Avoid_: suggestion, recommendation, advice

**Dare**:
An offer in Bluff's voice: "if you're so confident, why don't you actually put your money where your mouth is".
_Avoid_: challenge, bet (a dare is backed by real positions, not a side bet)

**Maximum loss**:
The per-member cap on what one basket can lose. Size scales with confidence and never passes it.
_Avoid_: budget, stake

**Setup**:
The one link a member opens the first time. They sign in with their phone number, which creates their wallet. They set
their limits, add money, and authorise Bluff to act inside those limits.
_Avoid_: onboarding, signup, app

**Limits**:
The dollar caps a member sets on what Bluff may spend for them: per basket, per day, and per payment. They sit on top
of the maximum loss.
_Avoid_: allowance, budget

**Confirm**:
A member's "call", "pay" or 👍 in the chat. It's the only thing that lets Bluff move that member's money, and only
inside their limits.
_Avoid_: approve, sign (in anything a person reads)

## Money in the group

**Split**:
A bill shared by members of a group, read from a chat line or a receipt photo. Every change gives it a new revision.
_Avoid_: expense, tab

**Share**:
One member's exact part of a split, in whole cents. The shares always add up to the bill.
_Avoid_: portion, cut

**Readback**:
Bluff's restatement of a split in its own words, with every number from code. The payer confirms it before any share
can be paid.
_Avoid_: summary, preview

**Receipt**:
The on-chain record of a belief, stamped on Solana so anyone can verify what was said and when.
_Avoid_: proof, log

## Tracking

**Update**:
A message Bluff posts in the group about how a member's basket is doing. What triggers one, and how often, is decided
later.
_Avoid_: alert, notification, report

## Venues

**Phoenix**:
Ellipsis Labs' on-chain perps order book on Solana (about 110 markets: crypto, US stocks, gold, FX).

**Jupiter Prediction**:
Jupiter's event markets with order books (beta), currently sourced from Polymarket. A leg can be YES or NO.
