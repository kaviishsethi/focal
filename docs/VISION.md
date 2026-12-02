# Bluff: vision and path

Written on 1 Dec 2026 from the concept the founder developed on a call with Grok Bot that day (Notion: Bluff HQ →
Bluff). Updated on 2 Dec 2026 with the founder's decisions:
- iMessage first
- Bluff is only a chat account
- members set up once; after that, the amount a member calls is the limit for that basket
- bill splitting
- anyone in the group can tail a basket
- Privy pays network fees
- on-chain receipts

This is the source of truth for what Bluff is and where it is going. Decisions and open questions are logged in Notion
(Bluff HQ → Decisions); when one is settled, update this file to match.

## 1. What Bluff is

**Put your money where your mouth is.**

Bluff is a chat account you add to your group chat, iMessage first. It picks up what you actually believe from normal
conversation, offers a basket of real Solana positions that backs it, and keeps the group posted on how it's doing. When
you eat out, it splits the bill.

There is no app. Everything happens in the chat, apart from one setup link the first time.

### The goal

Place in the main track of the Solana Foundation's Perps and Prediction Markets hackathon (submissions close Tue 8 Dec
2026, 4:00 PM ET) with something judges believe people would really use. Bluff fits the brief's **Consumer** category:
"social and copy trading, markets inside the apps people already use".

Judges ask one question: *could this be a real product that people will actually use?* They look for:
- a real user and problem
- a working end-to-end demo
- a reason it belongs on Solana
- quality of execution

### The insight

- **Friends live in group chats.** That's where people hold strong views and say them all day.
- **Saying a view costs nothing.** Nobody puts money behind the take.
- **So Bluff closes that gap.** It hears the view, offers a basket that backs it, and the member calls it with one reply.
  The basket then stays in the conversation as it moves.

### Why this shape

Of 24 recent perps and prediction-market hackathon winners, 13 built a social, mobile or game layer on a venue that
already existed instead of building a new venue. Bluff is that kind of layer: it creates no markets and uses existing
liquidity only.

## 2. The core loop

This is everything Bluff does with takes: read the chat, offer a basket, the member calls it and holds it, and Bluff
tracks it in the chat.

1. **Silent reader.** Bluff is a member of the group and reads every message without being tagged. In iMessage that's
   through messages.dev: members add Bluff's number to their own group, and Bluff speaks there once someone has posted.
   The Telegram bot works the same way.
2. **Infers beliefs.** It reads whole threads, not single messages, and turns them into a structured belief.
   - **A price view** has a subject, direction, time horizon and confidence. "lol Jensen's cooking again, I'm not
     selling" means bullish on NVDA, medium confidence, over a few weeks.
   - **An event view** is "the Fed cuts in December" or "no way OpenAI IPOs before 2027".
3. **Builds a basket.** It matches the belief against live markets: a perp on any Phoenix market, plus a Jupiter event
   market (YES or NO) when one matches exactly.
   - The card suggests an amount, sized by confidence.
   - Every leg shows why it's there, and the member can drop any leg.
4. **Calls in the chat.** The basket arrives as one card that quotes the message it came from. The member calls it by
   replying "call" or giving the card a 👍 for the suggested amount, or "call 20" for their own amount.
   - That amount is the limit. Bluff spends it from the member's wallet, rounded down to whole lots, and never more.
   - For a 1x perp or an event deposit, it's also the most the member can lose.
   - Anyone in the group can call the card too, for their own amount from their own wallet. Tailing a friend's take
     is copy trading inside the chat.
5. **One-time setup.** The first time, Bluff sends a setup link. The member signs in with their phone number (Privy),
   which creates their non-custodial Solana wallet, and lets Bluff act for them on their calls. They add money with
   Apple Pay or a USDC transfer. After that, everything happens in the chat.
   - A member whose chat account isn't their phone number (Telegram, or iMessage by email) gets the link privately,
     and the setup page asks them to confirm which chat account it links before anything is linked.
6. **Holds and tracks.** The member owns the basket in their own wallet and holds it. Bluff tracks how it's doing and
   posts updates in the chat:
   - when a basket moves 10% or more since the call, or since its last update, at most once per basket per day
   - when an event market resolves, win or lose
   - nothing between 11pm and 9am
7. **Offer cap.** A few offers per person per day at most. If no market matches, there's no offer.

## 3. Money in the group

Bluff also splits bills, because the group's money already lives in the chat.

1. **The payer posts the bill.** It can be "dinner was $184, split 4", or a photo of the receipt. Whoever posts the
   amount is the payer. When nobody is named and the count matches the people who've spoken in the chat in the last
   day, Bluff seats them; otherwise it asks who was in. If the message says someone else paid ("sam paid"), Bluff starts nothing and asks them: "sam,
   if you paid, say the amount and i'll split it." Only the payer can correct the amount ("wait it was $194").
2. **Bluff reads it back in its own words, with every number from code.** It replies to the bill's own message, so
   everyone sees the exact words next to Bluff's numbers. The readback names who paid and everyone in the split:
   "$184. sam paid. sam, maya, dev, jo. $46 each." Only a receipt's merchant says what it was for: "$184 at harbor
   grill." The payer confirms that readback. Two members with the same name are told apart by the end of their number:
   "maya …5678".
3. **Each member pays their share.** Each line, also a reply to the bill's message, names who it's to: "maya, you're
   $46 to sam." A member confirms their own line, and Bluff pays exactly that share in USDC from their wallet. Members
   without a Bluff wallet get a Solana Pay link instead.

Itemised receipts work the same way: members claim what they had ("i had the tacos"), and tax and tip are shared in
proportion. Any change to a split resets it to a new readback and new confirmations.

**Later: loser pays.** A bill can be tied to a market ("if btc's above 65k friday, maya buys dinner"). When the market
resolves, Bluff sends the bill to whoever lost.

## 4. Later: the social game

Not in the first build.

- **Leaderboard:** members ranked by profit on the baskets they traded plus their hit rate across every logged belief.
- **All talk board:** for people who are right but never put money down.
- **Blunt accountability:** every belief is logged with a timestamp and checked against what actually happened, traded
  or not. Each belief is also stamped on Solana as a receipt anyone can verify.
  - Wrong: "you said NVDA rips. it's down 8%. you fucked up." (with the loss, if they traded it).
  - Right: "fine. you called it."
- **Shareable cards:** every resolved belief becomes a card quoting the original message.

The persona is in [CHARACTER.md](CHARACTER.md). Banter is flavor; usability is the product.

## 5. Success criterion

A new friend goes from being added to the group to holding a live basket in under sixty seconds.

- **Join:** someone adds Bluff's contact to the group. There are no setup screens for the group.
- **Set up:** one link. The member signs in with their phone number and adds money with Apple Pay.
- **Call:** they reply "call" (or "call 20") or 👍 the card. There are no wallet pop-ups or venue screens.
- **Track:** the basket's performance shows up in the chat on its own. Nobody checks anything by hand.

## 6. Venues

- **Phoenix perps** (Ellipsis Labs): a fully on-chain order book with 115 markets covering crypto, US stocks, ETFs,
  commodities and FX. REST API, WebSocket feeds and the Rise SDK.
- **Jupiter Prediction API** (beta): event markets with order books, currently sourced from Polymarket. It lists
  sports, politics, crypto, economics, finance and tech events. Stock markets there are thin, so most stock takes become
  perp-only baskets.

**Why Solana:** both venues are on Solana, USDC moves between friends in seconds for a fraction of a cent, and fees
and confirmation are fast and cheap enough that a $5 dare taken mid-conversation is worth doing.

## 7. Principles

- **Go where the chat already is.** Nobody moves their group chat to a new app (Fora and Toaster, both past winners, ran
  into this). Bluff is a contact that joins the chats groups already use.
- **The model reads; code decides.**
  - The model turns banter into a belief and reads what a market's question means.
  - Sizes, caps, market matches, sides, orders, splits and outcomes come from deterministic code.
  - When anything is ambiguous, there's no offer.
- **Always show the quote.** Every offer carries the exact message it came from, because reading beliefs from banter
  will sometimes misfire.
- **Members own their baskets.** A member buys into a basket of perps and prediction markets and holds it in their own
  wallet. Bluff never holds a position or has a portfolio; it builds baskets and tracks them.
- **Bluff acts only on a confirmation, for the amount confirmed.**
  - Each member authorises Bluff once, at setup. After that, Bluff moves their money only when they confirm in the chat
    ("call", "call 20", "pay", or a 👍), and only for the amount that confirmation covers.
  - Privy's policies restrict which programs Bluff can touch at all.
  - Members can pause Bluff or revoke it at any time.
- **Fees and receipts.** Privy pays members' network fees where it can. Phoenix's account setup and Jupiter's event
  orders need a little SOL of the member's own. So a member's first trade starts by swapping about $1.10 of their
  USDC into SOL, inside the amount they called; the SOL stays theirs. Bluff's own small key signs only the on-chain
  receipts of beliefs, never anyone's money.
- **No investment advice.** Bluff never tells anyone what to buy. It only builds baskets from views members have
  already stated in the chat.
- **The amount is the limit.** There are no fixed spending limits. Bluff suggests an amount from confidence, the
  member's call sets it (any amount down to one lot on each venue), and Bluff never spends past it.
- **Rare offers.** A few a day at most, none without a real market.
- **Human feel, never a human claim.** Bluff feels like a person in the chat but never says it is one if asked.

## 8. The demo

Bluff reads a take in the group chat and offers a basket. A new friend gets added, sets up with one link, and calls it
within 60 seconds. Later the group splits dinner through Bluff, and Bluff posts an update on how the basket is doing.

## 9. Open risks

- **Distribution** (the biggest): answered by living in the group chats people already use.
- **Trust:** answered by a confirmation for every money movement, never past the amount confirmed, plus Privy policies
  and showing the exact quote and every number.
- **Inference misfires:** answered by showing the exact quote with every offer and failing closed on ambiguity.
- **Market coverage:** the basket is only as good as the markets it can match, so check Jupiter's live markets early.
