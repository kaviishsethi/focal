# Bluff

Bluff lives in Telegram group chats: it hears what people believe, offers a basket that backs it, and keeps score. These
are the words the product and the code share.

## Who's in the chat

**Bluff**:
The bot in the group, and the product: the deadpan friend who keeps the receipts (docs/CHARACTER.md).
_Avoid_: assistant, AI, agent, tool

**Group**:
One Telegram group chat Bluff has joined.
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
_Avoid_: limit, budget, stake

## Tracking

**Update**:
A message Bluff posts in the group about how a member's basket is doing. What triggers one, and how often, is decided
later.
_Avoid_: alert, notification, report

## Venues

**Phoenix**:
Ellipsis Labs' on-chain perps order book on Solana (about 110 markets: crypto, US stocks, gold, FX).

**Jupiter Prediction**:
Jupiter's event markets with order books (beta), aggregated from Polymarket and Kalshi.
