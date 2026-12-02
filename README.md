# Bluff

**Put your money where your mouth is.** A silent bot in your Telegram group chat picks up what you actually believe
from normal conversation, offers a basket of real Solana positions that backs it, and tells you bluntly when you were
wrong.

Bluff is the entry for the Solana Foundation's
[Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon.
Submissions close **Tue 8 Dec 2026 at 4:00 PM ET**, and judging runs through 15 Dec.

**Read first:** [docs/VISION.md](docs/VISION.md) is the source of truth for what Bluff is, the principles, and where it
stands. [docs/CHARACTER.md](docs/CHARACTER.md) is the persona bible. [GLOSSARY.md](GLOSSARY.md) holds the words the
product and the code share. Planning lives in Notion under **Bluff HQ**: the concept page, plus the Decisions, Ideas and
Roadmap databases.

## What's here

Nothing is built yet. Bluff does one loop: read the chat, offer a basket, the member buys and holds it, Bluff tracks it
in the chat. The parts below are that loop.

| Part | What it does | Where |
| --- | --- | --- |
| **Telegram bot** | Joins the group by one link and reads every message without being tagged (privacy mode off, or group admin). Waits, types, sometimes only reacts | — |
| **Belief reader** | Turns whole threads into beliefs: subject, direction, time horizon, confidence, plus the exact quote | — |
| **Basket builder** | Matches a belief to live markets: a Phoenix perp, plus a Jupiter event market when one exists. Size from confidence, capped by a per-user maximum loss | — |
| **Mini App** | Opens over the chat from the card's Call button. Signs the member in with Telegram (Privy), creates their wallet, adds funds the first time, and has them sign the basket | — |
| **Tracking** | Follows each basket a member bought and posts updates on how it's doing in the chat | — |

Two rules hold everywhere: **the model reads; code decides** (sizes, caps, matches, orders and outcomes come from
deterministic code), and **members own their baskets** (Bluff builds them and tracks them in the chat; it never
holds a position).

## Success criterion

A new friend goes from being added to the group to holding a live basket in **under sixty seconds**: one link to join,
a wallet on the first tap, a one-step deposit, one card and one confirm.
