# Bluff brand kit and consumer UI system

Written 4 Dec 2026 for the Phase 3 frontend build. This is the single source for Bluff's logo, colour, type, motion
and the consumer website (`/`, `/dashboard`, `/t/:id`, `/demo`, `/g/:groupId`, `/r/:id`, `/setup`, `/access`).
Who Bluff is and how it talks stays in [CHARACTER.md](../CHARACTER.md); what it does stays in
[VISION.md](../VISION.md). Where this file and those disagree on behaviour, those win.

**Who the website is for.** Two people. A friend who just saw a Bluff card in a group chat and tapped the link: they
need to get "what is this, is my money safe, how do I call it" in five seconds on an iPhone. And a member who already
holds baskets: they want their number, their open cards and their rivals, with no marketing in the way. Every page
below serves one of those two people. Hackathon judges are the first visitors of the first kind.

---

## 1. Audit of the old chip

Rendered at 16, 24, 32, 64, 128 and 200 px on bone and on obsidian (headless Chrome, 1× pixels, upscaled 6× for
inspection). What it showed:

| Problem | Where it comes from | What it costs |
| --- | --- | --- |
| Muddy at 16–24 px | Five concentric elements (outer rim, 8 inserts, 9 px ink ring, inner disc, dashed ring) all inside 16 px. The 9 px outline becomes 0.28 px at 16 px and turns into a grey halo. | The favicon reads as a pinkish smudge. You can't see a face. |
| Cartoon, not iconic | Uniform 9 px ink strokes round every shape, sclera, pupils clipped by red "lid" rects: the language of a sticker, not a mark. | It looks like an emoji pack, not a fintech product people trust with money. |
| The face dies first | Eyes are ellipse + pupil + lid + stroke: four parts per eye. At 24 px that's under 1 px each. | The one memorable thing (the deadpan) is the first thing lost. |
| Dashed inner ring | A 7 px dashed stroke with round caps reads as "clipart coupon". | Noise. It adds no meaning the inserts don't already give. |
| The face sits on a 1.38× transform | The face is scaled after being drawn, so stroke weights don't match the rim's. | Weights look inconsistent next to each other at 128 px and up. |
| Cream `#F4EBD9` | Warm, low-chroma, close to the crimson's value at small sizes. | The inserts lose contrast against the red, and the whole site reads beige. |

What carried into The Tell (§3): a face people meet in the chat, an avatar that fills the round crop, and three
expressions. The craft was what was wrong.

---

## 2. What makes the best consumer money products feel iconic

These come from studying the products named and from Appllama screens of the same kind (referenced by id so
they can be pulled again). Each line ends in a rule Bluff follows.

| Product | What actually does the work | Rule for Bluff |
| --- | --- | --- |
| **Robinhood** | The number is the hero. One chart, and scrubbing it rewrites the headline number. The cents are dimmer than the dollars. | Net equity is the biggest thing on `/dashboard`. Scrubbing a payoff curve rewrites the P&L above it. |
| **Cash App** | The amount *is* the interface: one huge figure, a keypad, one brand colour, nothing else. | The Call/Fade amount selector is a big figure plus presets, not a form. |
| **Kalshi / Polymarket** | A market is one sentence plus one percentage. The two sides are two buttons, each carrying its own price. | A card is the quote plus what it backs. Call and Fade are a pair, each stating what it buys. |
| **Family** | Motion explains where you came from: sheets grow out of the thing you tapped, physics feels tactile, and nothing animates for decoration. | A card opens from the card itself. Motion only ever shows cause and effect. |
| **Phantom** | One mascot-grade mark, one brand colour and friendly copy make a wallet feel safe and personal. | The Tell is the face of every page. Copy is Bluff's own voice: lowercase, short, deadpan. |
| **Linear** | Restraint: hierarchy from weight and value instead of size, 1 px hairlines, dense lists that stay calm, keyboard shortcuts. | Dashboard rows are dense, hairline-separated and keyboard-operable. No boxes around everything. |
| **Stripe** | The product is the illustration. Real UI shown, typeset editorially, instead of stock art or abstract 3D. | The landing hero is a real chat turning into a real card. No illustrations, no 3D chips. |
| **Mercury** | Trust by calm: a monochrome base, tabular numbers everywhere, colour only when it means something. | Colour only carries meaning: crimson = money at stake, emerald = up. Everything else is ink on bone. |

From Appllama, the screens this system is based on:
- **Rainbow, Perps home** (`1457119021/oth_kida5`): balance, then open positions, then markets in one column, with the
  primary action pinned. → the order of `/dashboard`.
- **Jupiter Mobile, Market buy** (`6484069059/oth_xz08h`): a side toggle carrying the price, a huge `$` amount,
  receipt rows (size, payout, fees) and MAX/75%/50% presets. → the Call/Fade amount sheet.
- **fomo, Home** (`6741115427/oth_ttn0i`): a big balance top-left and underline tabs straight under it. → the
  equity strip and source tabs.
- **Kraken, Home** (`1481947260/onb_4lkj3`): total balance with dimmed cents. → money formatting.
- **OptionStrat, Positions** (`1541714905/oth_metaw`): Open/Closed segmented control, a single "total unrealized"
  line in loss colour. → the Open/Settled switch.
- **Webull, Prediction Markets** (`1179213067/oth_lj004`): a counter-example. A decorative 3D hero banner sits above
  the markets and pushes the product below the fold. `/dashboard` never does this.

None of these apps has a "your trade failed" screen or a celebration overlay. Errors are a short inline line next to
the control that caused them. Bluff follows that.

---

## 3. The mark: D · The Tell

**Decided 4 Dec 2026: the founder picked concept D, The Tell, as Bluff's flagship mark.** It has the most brand range
and is the most memorable of the four. A notched casino plaque, one bone eye-slit, a crimson pupil pushed to the
right: side-eye. Bluff noticing your tell. The notches sit on the eye's horizontal axis, so the tear line of the
ticket runs straight through the eye.

The other three concepts stay in `docs/brand/concepts/` for the record only. Don't use them anywhere: A (deadpan
chip), B (call/fade split chip), C (stacked-chip B monogram).

### Files

Every file is in `docs/brand/`, solid fills only (no strokes, masks, clip paths or ids, so the files can be inlined
anywhere without id collisions), and was checked at 16, 24, 32, 40, 64 and 180 px on bone `#F7F4EE` and obsidian
`#0B0C0E`.

| File | Canvas | What it is | Use it for |
| --- | --- | --- | --- |
| `bluff-mark.svg` | 512² | Obsidian plaque, bone slit, crimson pupil | The mark on bone, white and `--card`. The favicon. |
| `bluff-mark-dark.svg` | 512² | Crimson plaque, bone slit, obsidian pupil | The mark on obsidian and felt. |
| `bluff-avatar.svg` | 512² | Full-bleed obsidian square, the same eye, no notches | Chat contact photos (iMessage, Telegram) and the 180 px `apple-touch-icon`. |
| `bluff-poker-face.svg` | 512² | Notched round token, the default eye | Bluff's face in the product: cards, `/setup`, `/access`, the receipt. |
| `bluff-smirk.svg` | 512² | Token, squinted side-eye | A basket is down. |
| `bluff-nod.svg` | 512² | Token, closed lid | A basket is up. |
| `bluff-wordmark-light.svg` | 1340 × 512 | Obsidian plaque, crimson pupil, ink letters | The lockup on light surfaces: the nav, the footer. |
| `bluff-wordmark-dark.svg` | 1340 × 512 | Crimson plaque, ink pupil, bone letters | The lockup on obsidian: the landing stage, the dark dashboard. |

The three expressions keep their names and paths, so `web/` and `server/src/cards/render.ts` pick up The Tell
with no code change. They carry no `<title>`, because the card renderer inlines their contents.

### Geometry (512 units)

One eye is drawn once and reused in the mark, the avatar and the poker face. If it's ever changed, change it in all
of them.

- **Plaque:** 480² at (16, 16), corner radius 120. Notches are radius 32 half-circles centred on the left and right
  edges at y = 256.
- **Eye-slit:** a flat upper lid at y = 208 from x = 76 to 436, and a circular lower lid (radius 200.64) that bottoms
  out at y = 320. That makes it 360 × 112, about 3.5 px tall at 16 px.
- **Pupil:** radius 54, centred at (322, 224), so the lid hides its top 38 units. It sits 66 units right of centre,
  with 23 units of bone under it.
- **Changes from the concept:** the slit is 20 units taller and 16 wider. The pupil is 4 units bigger and sits 12
  further right and 8 higher under the lid. The notches went from 28 to 32. At 16 px the concept was a black square
  with a white sliver. Now the slit is 3–4 px tall and the pupil is a clear 3 × 2 px red dot off-centre, so the
  side-eye holds even in a favicon.

### Avatar and expressions

Chat apps crop contact photos to a circle, which cuts off a square plaque's corners and notches. So:
- **`bluff-avatar.svg`** is a full-bleed obsidian square with the eye. It's opaque, so it survives JPEG conversion,
  and any crop (circle, squircle, square) shows a clean obsidian field. It has no notches because a crop can never
  show them; the eye carries the identity on its own. At 40 px in an iMessage thread the slit is 28 px wide and the
  pupil 8 px. On dark-mode chat the obsidian field melts into the background and the eye floats, which is the point.
  Export a 1024 px PNG for upload.
- **The expressions** are a round token (radius 256) with the same two notches bitten out of 3 and 9 o'clock,
  transparent. Use them only on bone, white and `--card`. On obsidian, use `bluff-mark-dark.svg` instead.
  - *Poker face* (default): the mark's eye.
  - *Smirk* (a basket is down): the same lower lid, with the upper lid dropped 28 units and tilted down toward the
    pupil (slope 0.08). The slit narrows to 326 × 84 and the radius-52 pupil sits tucked under the lid.
  - *Nod* (a basket is up): the eye closed. A 44-unit, round-ended crescent spanning x = 74 to 438 dips to y = 312
    in the middle. No pupil: nothing to watch.

### The tear-ticket motif

The notches are the one shape Bluff owns besides the eye, and they mean "this is a ticket": something you hold
that can be torn off and kept. They show up on exactly two objects, and nowhere else:
- **Conviction card:** a pair of notches on the line between the legs and the Call/Fade row, so the action row reads
  as the stub you tear off. The line between them is a plain 1 px `--line` hairline, never dashed.
- **Receipt (`/r/:id`):** one pair of notches on the line above the felt stamp block, so the stamp is the stub you
  keep.

```css
/* --tear is the y of the tear line, measured from the top of the object */
.ticket {
  --notch: 8px;
  -webkit-mask: radial-gradient(circle var(--notch) at 0 var(--tear), #0000 98%, #000) left / 51% 100% no-repeat,
                radial-gradient(circle var(--notch) at 100% var(--tear), #0000 98%, #000) right / 51% 100% no-repeat;
          mask: radial-gradient(circle var(--notch) at 0 var(--tear), #0000 98%, #000) left / 51% 100% no-repeat,
                radial-gradient(circle var(--notch) at 100% var(--tear), #0000 98%, #000) right / 51% 100% no-repeat;
}
```
- One tear line per object, an 8 px notch radius at every size, and no outline round the notch.
- Never on buttons, sheets, rows, avatars, inputs or section backgrounds. If everything is a ticket, nothing is.
- The server-rendered card and receipt PNGs (`server/src/cards/`) should carry the same pair of notches, so a card
  shared in chat matches the web one.

### Using the mark

- **Clear space:** one slit height (112 of 512 units, 22% of the mark) on every side.
- **Minimum size:** the mark 16 px, the lockup 24 px tall. Below 24 px, don't put the mark next to text smaller than
  13 px.
- **Pick by background, never recolour:** use `bluff-mark` on bone, white or `--card` and `bluff-mark-dark` on
  obsidian or felt. Never put either on crimson.
- **Never:** add strokes, shadows, gradients or a bevel; rotate it; move the pupil left (left-eye reads as nervous,
  not knowing); add a second eye; put text inside it; show the plaque without its notches.
- **Favicon:** `web/public/favicon.svg` is `bluff-mark.svg` as is. Add a 32 px PNG from it, and a 180 px
  `apple-touch-icon` PNG from `bluff-avatar.svg`, because iOS fills transparency and rounds the corners itself.

### Wordmark lockup

`bluff` in custom geometric letterforms drawn for this lockup: lowercase because Bluff is always lowercase, circular
bowls, a 48-unit monoline stroke, and an **ff ligature with one shared crossbar**, the single detail that makes it
ownable. The letters are one path, so the joins between stems and bowls never show a seam.

- **Layout on `0 0 1340 512`:** the plaque is drawn at 340 units (82–422 across, 86–426 down), which looks the same
  size as the old 384-unit round chip, since a square looks bigger than a circle of the same width. The letters run
  from x = 502 to 1258, an 80-unit gap from the plaque and an 82-unit margin on both sides. The cap line (126) and
  baseline (386) are centred on the mark's centre line, y = 256, which is also the notch line.
- **Colours:** light is an obsidian plaque, crimson pupil and ink `#111214` letters. Dark is a crimson plaque, ink
  pupil and bone `#F7F4EE` letters.
- In the site nav the lockup is 28 px tall. Never set "bluff" in a font as a stand-in for the lockup.

---

## 4. Colour

Bone card stock and ink for everything, felt and obsidian for the few moments that should feel like the card room,
and two colours that only ever mean something.

**Meaning, strictly:**
- **Crimson = money at stake.** The Call action, the Tell's pupil (its plaque on dark), and money you've lost. Never decoration, never a
  section background.
- **Emerald = money made.** Gains, a resolved "you called it". Never a button.
- Every signed figure always carries its sign and an arrow (`▲ +$4.20` / `▼ −$1.10`), so colour is never the only
  signal.

```css
:root {
  /* surfaces */
  --bone: #F7F4EE;          /* page */
  --card: #FFFFFF;          /* raised: cards, sheets, the nav when scrolled */
  --sunk: #EEEAE2;          /* wells: inputs, tab tracks, amount presets */
  --felt: #0E3B2E;          /* card-room moments: Live Arena band, receipt stamp. Mark: bluff-mark-dark */
  --obsidian: #0B0C0E;      /* dark page */

  /* text: ratios are vs --bone / --card */
  --ink: #111214;           /* 17.1 / 18.7 */
  --ink-2: #55534E;         /* 7.0 / 7.7  secondary text, labels */
  --ink-3: #6E6A63;         /* 4.9 / 5.4  meta, timestamps. Not on --sunk (4.48) */

  /* meaning */
  --crimson: #D7263D;       /* fills only: Call button, the Tell's pupil, loss bar. 4.5 vs bone as a fill */
  --crimson-press: #BF1E36;
  --loss: #BF1E36;          /* loss text: 5.5 / 6.1, 5.1 on --sunk */
  --gain: #0C6E4D;          /* gain text: 5.7 / 6.3, 5.2 on --sunk */
  --emerald: #0F7B57;       /* gain fills: curve area, bars */
  --on-crimson: #FFFFFF;    /* 4.96 on --crimson */

  /* lines */
  --line: rgba(17, 18, 20, 0.10);
  --line-strong: rgba(17, 18, 20, 0.18);
  --focus: #111214;

  color-scheme: light;
}

:root[data-theme="dark"],
.on-dark {
  --bone: #0B0C0E;          /* page */
  --card: #151619;
  --sunk: #1E2024;
  --ink: #F3F0EA;           /* 17.2 / 15.9 */
  --ink-2: #A7A49D;         /* 7.9 / 7.3 */
  --ink-3: #8C8981;         /* 5.6 / 5.2. Not on --felt (3.6) */
  --loss: #FF5A6E;          /* 6.5 / 6.0 */
  --gain: #34C98E;          /* 9.2 / 8.5 */
  --line: rgba(243, 240, 234, 0.10);
  --line-strong: rgba(243, 240, 234, 0.18);
  --focus: #F3F0EA;
  color-scheme: dark;
}
```

- The site is **light by default** (bone), with three dark moments: the landing hero, the Live Arena band (felt) and
  the receipt stamp. The dashboard follows `prefers-color-scheme` and is fully specified for both.
- **On felt**, use only `--ink` and `--ink-2` (dark values). `--loss` is 4.1 there, so signed figures on felt are ink
  with their sign and arrow.
- Old tokens in `web/src/styles.css` map as `--chip → --crimson`, `--cream → --bone`, `--paper → --card`,
  `--muted → --ink-2`. `--emerald` stays `--emerald`.
- `theme-color` meta: `#F7F4EE` (light) and `#0B0C0E` (dark), set per scheme.

---

## 5. Typography

Two Google Fonts, no third:
- **Archivo** (variable, width + weight) for words that carry the brand: headlines, the quote on a card, big labels.
  Its expanded widths (112–125) at 800 feel like card-room signage without being a costume font.
- **Inter** for everything else, and for **every number** on the site, at any size, with
  `font-variant-numeric: tabular-nums` so figures never jitter as they tick.

```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@100..125,500..900&family=Inter:wght@400..700&display=swap" rel="stylesheet">
```

```css
:root {
  --font-display: "Archivo", "Helvetica Neue", Arial, sans-serif;
  --font-ui: "Inter", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
}
.num { font-family: var(--font-ui); font-variant-numeric: tabular-nums; }
.addr { font-variant-numeric: tabular-nums slashed-zero; } /* wallet addresses, hashes */
```

**Scale.** Body has exactly three sizes plus one compact step for dense rows. Display sizes are separate.

| Role | Font | Size / line | Weight | Tracking | Notes |
| --- | --- | --- | --- | --- | --- |
| Hero display | Archivo wdth 118 | `clamp(56px, 10vw, 156px)` / 0.92 | 800 | −0.035em | Landing only. Lowercase. Max 2 lines. |
| Equity numeral | Inter | `clamp(44px, 6vw, 72px)` / 1 | 600 | −0.03em | Cents at `--ink-3`, 0.62em. |
| H1 | Archivo wdth 112 | 40 / 44 | 800 | −0.025em | One per page. |
| H2 | Archivo wdth 100 | 28 / 32 | 700 | −0.015em | Section titles. |
| Quote | Archivo wdth 100 | 22 / 28 | 600 | −0.01em | The take on a card, in curly quotes. |
| Body L | Inter | 18 / 28 | 400 | 0 | Landing paragraphs. |
| Body | Inter | 16 / 24 | 400 / 600 | 0 | Default UI text and buttons (600). |
| Small | Inter | 14 / 20 | 400 / 500 | 0 | Labels, meta. |
| Compact row | Inter | 13 / 18 | 500 | 0.005em | Dashboard history rows and the board table only. |

- Everything is **lowercase** in Bluff's voice, apart from tickers (NVDA), names and proper nouns from markets.
- No all-caps letter-spaced labels anywhere. Hierarchy comes from weight and `--ink-2`, not from tiny capitals.
- Money: `$1,240.50` with the cents dimmed only on the equity numeral; everywhere else cents are plain. Negative uses a
  true minus `−` (U+2212), never a hyphen.

---

## 6. Layout, surfaces and the anti-slop rules

- **Grid:** 12 columns, max content width 1200 px, gutter 24 px; 16 px side gutter on phones; no horizontal scroll at
  320 px.
- **Spacing:** 4 px base, using only 4, 8, 12, 16, 24, 32, 48, 72, 120.
- **Radii:** 8 (inputs, tabs), 14 (buttons, amount presets), 20 (cards, sheets), 999 (avatars only).
- **Elevation:** surfaces are separated by value (`--card` on `--bone`) and 1 px `--line`. One shadow exists, for
  floating sheets only: `0 12px 32px -12px rgba(17,18,20,.24)`.
- **Hit targets:** 44 px minimum. The focus ring is 2 px `--focus` with a 2 px offset on every control.

**Not allowed anywhere** (these make a page look generated):
- a 50/50 split hero with a three-stat row under it
- small capitals "eyebrow" text above headings
- decorative pills or tags that do nothing when tapped (a chip is either a filter, a preset or a button)
- a card inside a card; lists inside a card are hairline rows, not boxes
- a pulsing "LIVE" dot. Freshness is a real timestamp ("updated 12s ago"), shown only when the data is a live feed
- a row of more than two buttons. One primary and at most one secondary per view
- emoji as icons, gradients on text, glassmorphism, 3D chips, confetti
- sample data that isn't labelled. Every demo figure sits under a visible "demo" label (see `/demo`)

**Icons:** one 1.75 px-stroke, 24 px grid set (Lucide at `stroke-width=1.75`), ink-coloured, only where a word
would be slower.

---

## 7. Core components

### Conviction card
The object everything else is built around: the same thing Bluff posts in the chat, rendered on the web.

```
┌──────────────────────────────────────────────┐
│ (sam's avatar) sam · imessage · 2h           │   Small, ink-2
│                                              │
│ “lol jensen's cooking again, i'm not selling”│   Quote, Archivo 22/600
│                                              │
│ bullish nvda · a few weeks · medium          │   Small, ink-2
│ ─────────────────────────────────────────────│
│ long NVDA perp                         50%   │   Leg rows: what + share
│ yes · NVDA hits $176 by dec 31         50%   │
│ ─────────────────────────────────────────────│
│ [  call  ]  [ fade ]           min $10       │   Pair + minimum
└──────────────────────────────────────────────┘
```
- The quote is always the first thing after the author and is never truncated in the card view (clamp at 4 lines
  only in lists, with the full text on `/t/:id`).
- A leg row is the instrument in words, then its share. No logos for venues; the venue name appears in the leg's
  detail only.
- **Call** is the crimson fill button; **Fade** is ink-on-`--sunk`. They're the same width. Each opens the amount
  sheet for its side.
- Confidence is a word ("medium"), never a meter or a percentage Bluff doesn't have.
- The hairline above the Call/Fade row is the card's tear line, with one pair of 8 px notches (`.ticket`, §3). The
  card has no other ornament.

### Amount sheet (Call or Fade)
Based on Jupiter Mobile's market buy (`oth_xz08h`) and Cash App: the amount is the interface.
- A side switch at the top (`call` / `fade`), carrying what each side buys.
- One huge figure (Inter 600, 64 px), typed directly. Presets under it: `$5 $10 $20 $50 max`, each a 44 px `--sunk`
  key. Presets below the card's minimum are disabled, not hidden.
- Receipt rows read the number back in Bluff's words before anything moves: "long NVDA $10 · yes on NVDA $176 by dec 31
  $10". A first trade adds "about $1.10 to sol for network fees, stays yours."
- One button: "call $20" / "fade $20". Errors are a single inline line in `--loss` under the figure, using
  CHARACTER.md's lines ("that's more than you've got. add money or call less.", "$3 is under the minimum for this one.
  call 10 or more.").
- On phones it's a bottom sheet; on desktop it's an anchored popover under the card. No modal page.

### Payoff curve
A small SVG per basket: x = underlying price (or event probability), y = P&L at that point, zero line in
`--line-strong`, the area above zero in `--emerald` at 14% and below in `--crimson` at 14%, the curve 2 px `--ink`.
- A vertical scrubber follows the pointer (or arrow keys when focused). While scrubbing, the row's P&L figure shows
  the value at that point in `--ink-2` with "at $182". On release it returns to the live figure.
- A dot marks the current price. Entry is a 1 px dashed tick on the x-axis, its only dashed line.
- `role="img"` with an `aria-label` giving the current P&L; the scrubber is a `slider` for keyboard use.

### Figures
- Signed: `▲ +$4.20` in `--gain`, `▼ −$1.10` in `--loss`, `$0.00` flat in `--ink-2`.
- Percentages always say what they're since: "+6% since the call".

### Source tabs
`all · imessage · telegram · web`. Underline tabs (2 px `--ink` under the active one), with counts in `--ink-3`. A
tab with zero items stays but is dimmed.

### Signer status
One line, not a widget: a 8 px dot (`--gain` on, `--ink-3` paused) + "bluff can act on your calls" / "paused" +
a text button "pause" or "turn back on". Links to `/access`.

### Inline errors and toasts
Errors sit next to the control that caused them. Toasts exist for one thing only: something finished that you
started and then left (a fill completed while you were on another tab). They use Bluff's lines verbatim.

---

## 8. Pages

Every page shares one nav: a single line, no border, transparent at the top of the page and `--card` with a hairline
once scrolled. Left: the lockup at 28 px. Right: the page's text links (`live demo` unless it names its own) and one
action button (`open dashboard` unless it names its own), and nothing else.

### `/` Landing

The judge's and the curious friend's page. Scoreboard first, money as the dare (founder, 4 Dec 2026): show that Bluff
keeps the group chat's receipts and scores every take, make backing a take the escalation, and get them into `/demo` or
a group. Each fact has one home (founder, 4 Dec 2026: "kinda verbose"): the lede previews the sections, and no section
repeats a line, a figure or a link that another already shows.

```
┌─────────────────────────────────────────────────────────────────┐ obsidian, bleeds to y=0
│ (lockup)                         live demo   [ open dashboard ] │ nav over the stage
│  bluff keeps the receipts.                                      │
│  every take in your group chat gets stamped on solana and       │
│  scored against the market. when you're sure, back it in one    │
│  reply.                                                         │
│  [ try the live demo ]  see the receipts                        │
│ ┌ 1. the take  2. the dare  3. the verdict ───────────────────┐ │
│ │ dev: fed cuts rates in december…    ┌ scoreboard ··· demo ┐ │ │
│ │ bluff: back it then                 │ 1  sam    ▲ +$16.45 │ │ │
│ │ sam: call 10   maya: fade 10        │ 2  maya     ▼ −$10  │ │ │
│ │ bluff: 25 bps decrease. sam +$5.58… │ 3  jo     ▼ −$10.64 │ │ │
│ │ bluff: dev. … you were right, still ├ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┤ │ │
│ │        $0 down. all talk.           │ all talk  dev $0 dn │ │ │
│ └─────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
  the market settles it (verdicts)     bone
  every take leaves a receipt          obsidian
  your turn (studio)                   bone
  call it or fade it (public takes)    felt
  footer
```

1. **Stage** (obsidian). The headline, the lede, one primary button and one text link, then a framed showcase of the
   demo crew, headed only by its three steps: the take, the dare and the verdict. The chat plays the fed take from
   CHARACTER.md §8 through them and opens with the verdict arriving. Beside it, the crew's scoreboard is a tear ticket:
   members with money down ranked above the tear by signed P&L, the all-talk leader below it with "$0 down". It's
   labelled "demo", or "sample" when the server can't be reached. On phones the scoreboard sits under the chat.
2. **The verdicts** (bone). Bluff's verdicts as they land in the chat (the roast, "fine. you called it."), from the
   demo board, and one link to the full board.
3. **The receipt** (obsidian). A labelled sample receipt for the stage's fed take, stamped with SPL Memo v2, and a link
   to a live demo receipt at `/r/:id`, where anyone can check the hash. Demo receipts are hashed but never stamped, and
   the page never shows one as stamped.
4. **The studio** (bone). One input: say a take or paste an x.com link. It opens on a take the server already priced.
   The answer arrives as a conviction card labelled "demo, no real money", with Call/Fade live against the sandbox, its
   payoff at any amount and its receipt link. Under Call/Fade sits the page's one line on money: "your money stays in
   your wallet. bluff only spends what you call." It claims no more than the policy enforces: Bluff never holds or sends
   money between members, and its only swap is the member's own USDC to SOL for fees, inside their wallet and the amount
   called. If no market matches, the card says what Bluff says: nothing offered, with one line why. Below the card, the
   live markets strip names each venue once with its market count, and a ticker prices a take on it.
5. **Public takes** (felt). Three takes from the web and X as conviction cards. Only takes with a basket to call
   appear, and never the take the stage or the studio already shows. **Never show a private group's messages here.**
   Each card shows its age; nothing pulses.
6. **Footer:** lockup, "bluff never tells anyone what to buy.", `demo · dashboard · scoreboard`, `setup · access`, and
   the wordmark.

Left out on purpose: feature grids, testimonials, a pricing table, logo walls, stat counters, an FAQ accordion, a "your
rank" row (a visitor isn't in the crew), the crew's name and member count over the stage's chat (founder, 5 Dec 2026:
"unnecessary info"), a second take input in the stage, a call-vs-fade graphic (the stage's chat already shows the dare),
example-take chips in the studio, and a safety section of guarantees, policy facts and a guard to poke (founder, 5 Dec
2026: "kinda useless"): the payoff shows the capped loss, the money line says where the money stays, and each take's
`/t/:id` runs the guard before anything is signed.

### `/dashboard` Baskets and fades

Opens straight into the member's workspace. No hero, no welcome banner, no onboarding cards.

```
┌──────────────────────────────────────────────────────────────────┐
│ (lockup)                          demo account ◐   (avatar) sam  │
│                                                                  │
│ $1,240.50                ▲ +$84.20 open p&l   62% hit rate       │ equity strip
│ net equity                 since the calls      13 of 21 takes   │
│ ● bluff can act on your calls · pause                            │
│                                                                  │
│ all 9 · imessage 6 · telegram 2 · web 1                          │ source tabs
│ ──────────────────────────────────────────────────────────────── │
│ open baskets                                       open │ settled│
│ “lol jensen's cooking…”  long NVDA · yes $176   ╱‾‾  ▲ +$4.20  [fold]
│ “fed's not cutting”      fade · no on dec cut  ‾‾╲  ▼ −$1.10  [fold]
│                                                                  │
│ waiting for you (2)                                              │
│ [conviction card]  [conviction card]          → rail, call/fade  │
│                                                                  │
│ rivalries                                                        │
│ you vs maya · nvda · you lead +$3.10                             │
│                                                                  │
│ wallet  7xKq…3fP2 · $412.00 usdc · add money · access           │
└──────────────────────────────────────────────────────────────────┘
```
- **Equity strip:** net equity (the hero numeral), open P&L, hit rate with its denominator, and the signer line under
  it. Four facts, one row on desktop, two rows on phones. No sparkline in the strip.
- **Source tabs** filter every section below them at once.
- **Open baskets:** one hairline row each: the quote (1 line, truncated), the legs in words, a 120 × 32 payoff curve,
  the P&L, and **Fold**. Clicking the row expands it in place to a full-width curve with the scrubber and each leg's
  own P&L. Open / Settled is a two-option segmented control (from OptionStrat's Positions).
- **Fold (close):** one click turns the button, in place, into a read-back confirm: "fold for about $14.20 back to your
  wallet?" with "fold" and "keep". Same rule as the chat: the member sees the number before money moves. On success
  the row collapses upward and moves to Settled; on failure it says "didn't go through. nothing moved." inline. This
  needs a server endpoint that closes a member's basket only on that confirmation; the endpoint is Phase 1's call.
- **Waiting for you:** cards from the member's groups that they haven't called or faded and that haven't expired,
  as a horizontal rail with the amount sheet. Empty state: "nothing waiting. say something in the chat."
- **Settled history:** compact 13 px rows: date, quote, result line in Bluff's words, final P&L. Paginated by month.
- **Rivalries:** one line per matchup, from the public board data: "you vs maya · nvda · you lead +$3.10".
- **Wallet:** the address (tap to copy), USDC balance, "add money" (opens the existing AddFunds flow) and "access".
- **Demo account:** a switch in the nav. On, the whole dashboard reads the same sandbox `/demo` uses (same cookie),
  every figure is real sandbox state, and a 1-line bone-on-ink bar under the nav says "demo account. no real money."
  Off, it's the signed-in member's real data. No sign-in needed for demo.
- **States:** signed out (sign in with your number, or open the demo account), loading (skeleton rows at final
  heights, no shimmer), empty (one line in Bluff's voice), paused signer (the signer line in `--ink-2` and Call
  buttons disabled with "you paused me. /access to turn me back on.").
- **Keyboard:** `j`/`k` move between rows, `enter` expands, `f` folds (opens the confirm), `/` focuses source tabs.

Left out: watchlists, market browsing, charts of anything the member doesn't hold, notifications centre, settings
beyond `/access`.

### `/t/:id` Conviction card page

What a card link opens. The conviction card at full size, centred, max 560 px. Under it: everyone who called (left) and
faded (right) with amounts and P&L, then the payoff curve, then the belief receipt link. Call/Fade work here for a
set-up member; otherwise the button says "set up to call" and goes to `/setup`. Expired: the buttons are replaced by
"that one's gone." Open Graph image: the card PNG the server already renders.

### `/demo` Chat playground

A full-height chat on the left (desktop) or the whole screen (phone): a fake group with sam and maya, an input to type
as yourself, and Bluff replying for real against the sandbox. On the right on desktop, the demo account's dashboard in
miniature (equity strip + open baskets) updating as you call. A fixed "demo. no real money moves." line sits under the
nav. One reset button.

### `/g/:groupId` Scoreboard

The group's board, from `PublicBoardResponse`. H1 is the group label. Sections: the board (compact table: rank,
name, P&L, hit rate, takes; the top row isn't styled as a podium), all talk (right but never put money down), and
rivalries as call-vs-fade lines. The share PNG is the OG image. No avatars beyond initials; no medals.

### `/r/:id` Receipt

The belief receipt as a document: the quote, who said it and when, the claim, and, below the receipt's one tear
line (`.ticket`, §3), a felt stamp block showing
"stamped on solana" with the signature (slashed-zero digits, middle-truncated, tap to copy) and explorer link. If
`hashValid` and `onChainVerified`, the stamp says "verified" in `--ink` with a check; if not stamped, it says what it
is ("not stamped yet"), never a fake check. The canonical payload is in a "what was hashed" disclosure for anyone who
wants to verify by hand. If a trade exists: its legs and result.

### `/setup` and `/access`

Already built (screenshots in `web/screenshots/`); restyle only. New tokens and fonts, `bluff-poker-face.svg` at 88 px
(it already points at The Tell), H1 in Archivo. The step order, copy and states don't change.

---

## 9. Motion

```css
:root {
  --ease: cubic-bezier(0.22, 1, 0.36, 1);   /* everything that enters or settles */
  --ease-exit: cubic-bezier(0.4, 0, 1, 1);  /* things leaving */
  --t-tap: 140ms;    /* press, toggle, preset select */
  --t-move: 200ms;   /* expand row, tab underline, sheet open */
  --t-enter: 240ms;  /* card assembly, rows arriving */
}
```
- **Press:** buttons and presets scale to 0.97 on press (140 ms), back on release. No hover lift on touch.
- **Chip toss:** picking a preset slides a small chip (8 px crimson disc) from the preset into the figure, and the
  figure counts up with tabular digits (200 ms).
- **Card assembly** (demo): the quote lifts out of the chat bubble and becomes the card's quote; legs slide up
  12 px and fade in, 40 ms apart (240 ms each).
- **Expand row / sheet:** grows from the tapped row or button, never from the screen centre.
- **Fold:** the confirm text replaces the button in place (cross-fade 140 ms); on success the row collapses in height
  (200 ms) and the settled count ticks.
- **Figures:** a changing P&L cross-fades digit by digit, never rolls like a slot machine.
- **Scrubber:** follows the pointer with no easing, which is what makes it feel direct.
- **`prefers-reduced-motion: reduce`:** no transforms or count-ups; state changes become 120 ms opacity cross-fades; the
  landing chat shows its final state without playback.

---

## 10. Accessibility and honesty checks

- All text pairs above meet WCAG AA as listed. Crimson is never used for text; `--loss` is.
- Every interactive element has a 44 px target, a visible focus ring and a text label (icon-only buttons get
  `aria-label`).
- Payoff curves and figures have text equivalents; P&L never relies on colour alone.
- Every figure on the site comes from the API. Demo and sample data are labelled where they appear, not in a footnote.
- No page shows messages from a private group. Public surfaces show only the demo sandbox and boards opened with their
  share key.

---

## 11. Left out on purpose

- A dark-mode-only brand: Bluff's chat world is bright iMessage bubbles; bone keeps it friendly, and dark is for
  moments.
- A third font, a monospace for numbers (Inter's tabular figures do this), and an icon font.
- Animated logo, poses beyond the three expressions, 3D renders of the mark, the other three logo concepts.
- Venue logos on cards (they're named in leg detail), price tickers, market discovery, notifications centre.
- Gradients, glows, noise textures and glass.

## 12. Hand-off checklist for Phase 3

1. Copy `docs/brand/bluff-mark.svg` to `web/public/favicon.svg` and export a 32 px PNG from it, plus a 180 px
   `apple-touch-icon` from `bluff-avatar.svg`. Swap the nav and footer to `bluff-wordmark-light.svg` (and
   `bluff-wordmark-dark.svg` on obsidian). The expression imports need no change.
2. Replace the `:root` block in `web/src/styles.css` with §4's tokens (mapping old names as listed) and add §5's font
   link to `web/index.html`; update `theme-color`.
3. Build the shared pieces in this order: nav, figures, conviction card, amount sheet, payoff curve, source tabs.
4. Then the pages: `/dashboard`, `/t/:id`, `/demo`, `/`, `/g/:groupId`, `/r/:id`; restyle `/setup` and `/access` last.
5. Check every page at 390 × 844 and 1440 × 900, light and dark, with reduced motion on, before calling it done.
