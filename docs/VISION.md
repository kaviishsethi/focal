# Bluff: vision and path

Written on 1 Dec 2026 from the concept the founder developed on a call with Grok Bot that day (Notion: Bluff HQ →
Bluff). This is the source of truth for what Bluff is and where it is going. Decisions and open questions are logged in
Notion (Bluff HQ → Decisions); when one is settled, update this file to match.

## 1. What Bluff is

**Put your money where your mouth is.**

A silent bot in your Telegram group chat picks up what you actually believe from normal conversation, offers a basket of
real Solana positions that backs it, and keeps the group posted on how it's doing.

### The goal

Place in the main track of the Solana Foundation's Perps and Prediction Markets hackathon (submissions close Tue 8 Dec
2026, 4:00 PM ET) with something judges believe people would really use. Judges ask one question: *could this be a real
product that people will actually use?* They look for a real user and problem, a working end-to-end demo, a reason it
belongs on Solana, and quality of execution.

### The insight

- **Crypto lives in Telegram group chats.** That's where people hold strong views and say them all day.
- **Saying a view costs nothing.** Nobody puts money behind the take.
- **So Bluff closes that gap.** It hears the view, offers a basket that backs it in one tap, and keeps the basket in the
  conversation as it moves.

### Why this shape

Of 24 recent perps and prediction-market hackathon winners, 13 built a social, mobile or game layer on a venue that
already existed instead of building a new venue. Bluff is that kind of layer: it creates no markets and uses existing
liquidity only.

## 2. The core loop

This is everything Bluff does: read the chat, offer a basket, the member buys and holds it, Bluff tracks it in the chat.

1. **Silent reader.** The bot sits in the group and reads every message without being tagged (privacy mode off in
   BotFather, or the bot made a group admin).
2. **Infers beliefs.** It reads whole threads, not single messages, and turns them into a structured belief: subject,
   direction, time horizon and confidence. "lol Jensen's cooking again, I'm not selling" means bullish on NVDA, medium
   confidence, over a few weeks.
3. **Builds a basket.** It matches the belief against live markets: a small long NVDA perp on Phoenix, plus a matching
   Jupiter event market if one exists. Size scales with confidence and is capped by a per-user maximum loss. Every leg
   shows why it's there, and the user can drop any leg.
4. **One-tap confirm.** The basket arrives as one card with one button. The position is pinned to the message it came
   from.
5. **Account funding.** Each member gets an embedded, non-custodial Solana wallet on Privy, funded with USDC by card, Solana Pay
   or a direct transfer.
6. **Holds and tracks.** The member owns the basket in their own wallet and holds it. Bluff tracks how it's doing in
   the chat and pushes updates. What triggers an update, and how often, is decided later.
7. **Offer cap.** A few offers per person per day at most. If no market matches, the bot makes no offer.

## 3. Later: the social game

Not in the first build.

- **Leaderboard:** members ranked by profit on the baskets they traded plus their hit rate across every logged belief.
- **All talk board:** for people who are right but never put money down.
- **Blunt accountability:** every belief is logged with a timestamp, traded or not, and checked against what actually
  happened. Wrong: "you said NVDA rips. it's down 8%. you fucked up." (with the loss, if they traded it). Right: "fine.
  you called it."
- **Shareable cards:** every resolved belief becomes a card quoting the original message.

The persona is in [CHARACTER.md](CHARACTER.md). Banter is flavor; usability is the product.

## 4. Success criterion

A new friend goes from being added to the group to holding a live basket in under sixty seconds.

- **Join:** one link adds the bot to the group, with no setup screens.
- **Fund:** the wallet is created on the first tap, and depositing takes one step without leaving Telegram.
- **Trade:** one card, one confirm, no wallet pop-ups or venue screens in between.

How: the card's **Call** button is a direct link (`t.me/<bot>/<app>?startapp=<basket>`) that opens Bluff's Telegram
Mini App over the chat. Privy signs the member in with their Telegram account automatically and creates their wallet.
The first time, the Mini App asks them to add funds (card, Apple Pay or a USDC transfer). Then they tap **Call** and sign
in the Mini App. Next time it's two taps. The same app works as a website.
- **Track:** the basket's performance shows up in the chat on its own. Nobody checks anything by hand.

## 5. Venues

- **Phoenix perps** (Ellipsis Labs): a fully on-chain order book with about 110 markets covering crypto, US stocks, gold
  and FX. REST API, WebSocket feeds and the Rise SDK.
- **Jupiter Prediction API** (beta): event markets with order books, aggregated from Polymarket and Kalshi. It mostly
  lists sports, politics and crypto events, so most stock takes will become perp-only baskets.

**Why Solana:** both venues are on Solana, and fees and confirmation are fast and cheap enough that a $5 dare taken
mid-conversation is worth doing.

## 6. Principles

- **Go where the chat already is.** Nobody moves their group chat to a new app (Fora and Toaster, both past winners, ran
  into this). Bluff is a bot that joins the chats crypto groups already use.
- **The model reads; code decides.** The model turns banter into a belief. Sizes, caps, market matches, orders and
  outcomes come from deterministic code.
- **Always show the quote.** Every offer carries the exact message it came from, because reading
  beliefs from banter will sometimes misfire.
- **Members own their baskets.** A member buys into a basket of perps and prediction markets and holds it in their
  own wallet. Bluff never holds a position or has a portfolio; it builds baskets and tracks them.
- **No investment advice.** Bluff never tells anyone what to buy. It only builds baskets from views members have
  already stated in the chat.
- **Small and capped.** Any amount down to one lot on each venue. Size follows confidence and never passes the per-user maximum loss.
- **Rare offers.** A few a day at most, none without a real market.
- **Members sign every trade.** Bluff never trades for anyone, not even with permission. No server-side signing.
- **Human feel, never a human claim.** The bot feels like a person in the chat but never says it is one if asked.
  Telegram labels bots anyway.

## 7. One-week path

| Days | Due | Work |
| --- | --- | --- |
| 1–2 | 3 Dec | Telegram bot that reads the whole group; LLM belief extraction; the persona bible |
| 3 | 4 Dec | Belief-to-market matching against 5–10 Phoenix markets and Jupiter's live events |
| 4 | 5 Dec | The 60-second path: add by link, wallet on first tap, one-step deposit, one-tap confirm |
| 5 | 6 Dec | In-character offers; execution on mainnet at tiny sizes; reply delays and the typing indicator |
| 6 | 7 Dec | Basket tracking: each basket's performance in the chat, with updates pushed as it moves |
| 7 | 8 Dec | Recorded demo, then submit before 4:00 PM ET |

The demo: Bluff reads a take in the chat and offers a basket. A new friend gets added, deposits and buys it within 60
seconds. Then Bluff posts an update on how the basket is doing.

## 8. Open risks

- **Distribution** (the biggest): answered by living in Telegram.
- **Inference misfires:** answered by showing the exact quote with every offer.
- **Market coverage:** check Jupiter's live markets early; the basket is only as good as the markets it can match.
