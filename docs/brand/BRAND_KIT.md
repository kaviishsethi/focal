# focal brand kit

**focal** is a calm, proactive Solana investing and money agent that lives in iMessage and Telegram.
*Where conviction comes into focus.*

This is the single source for focal's mark, palette, type, dot language, motion and chat footprint. Who focal
is and how it talks stays in [CHARACTER.md](../CHARACTER.md); what it does stays in [VISION.md](../VISION.md).
Where this file and those disagree on behaviour, those win. The name selection is recorded in
[REBRAND_EXPLORATION.md](REBRAND_EXPLORATION.md) §3.04.

**Who this is for.** Two people. A friend who meets focal in a group chat: they need "what is this, is my money
safe, how do I call it" in five seconds on an iPhone. And a member who already holds a portfolio: they want
their number, their open positions and their receipts, with no marketing in the way. Every rule below serves
one of them.

---

## 1. Name and tagline

- **Name:** `focal`, always lowercase, including at the start of a sentence and in running text. focal is a word,
  not an acronym.
- **Tagline:** *Where conviction comes into focus.* Use it on the landing hero, the OG cover and the submission
  deck. Do not repeat it inside the product UI.
- **Former codename:** Bluff. The rename is complete in docs and assets. Internal environment variables
  (`BLUFF_*`) and the local database `data/bluff.sqlite` keep their legacy names for compatibility and are never
  shown to a person.
- **In a chat:** display name `focal`; handle `@focal`; the verb is *"text focal"*.

---

## 2. The mark: phyllotaxis iris

A golden-angle dot spiral that resolves into an iris. Scattered convictions become one sharp picture; the
pale-sage pupil is the point everything else focuses on.

### Geometry (100 × 100 viewBox)

- **Spiral:** a phyllotaxis seed of 300 points at the golden angle, **137.5°** between successive dots, each at
  radius `47 · √(i / n)`. The full cut renders **261 visible dots** after the pupil's clear ring; the seed is 300.
- **Dot size:** `r 0.67` at the inner edge, growing to `r 1.95` through the mid-outer band, then tapering back to
  `r 0.67` at the rim. The taper keeps the rim from reading as a solid ring at small sizes.
- **Pupil:** one solid `#CFE3BF` circle, `r 11`, centred at `(50, 50)`. The innermost dot sits at radius `17.1`,
  leaving a clear ring of about six units around the pupil.
- **Light tile:** the same geometry in graphite `#111312` dots with a forest `#2F5A3E` pupil, for warm paper and
  white surfaces.

### Three optical cuts

The same code generates every cut, so they stay geometrically identical; only density changes.

| Cut | File | Dots (visible) | Pupil | Use at |
| --- | --- | --- | --- | --- |
| Full | `focal-mark.svg`, `focal-mark-light.svg` | 261 (300-point seed) | `r 11`, `#CFE3BF` / `#2F5A3E` | 57 px and up: landing, OG, deck |
| Mid | `focal-mark-mid.svg`, `focal-mark-mid-light.svg` | 56 | `r 13` | 21–56 px: 28 px nav lockup, **40 px iMessage avatar**, 64 px contact card |
| Micro | `focal-favicon.svg` | 6 (hexagon) | `r 15` | 20 px and under: favicon, 32 px PNG |

The micro cut is six dots on a radius-36 hexagon inside a `#111312` rounded square (`rx 22`), so the favicon holds
at 16 px where dotted rings would collapse into grey.

Design counts are 300 dots for the full cut, 70 for the mid cut and 6 for the micro cut. The pupil's clear ring hides
the innermost seeds, so the rendered SVGs carry 261 and 56 visible dots; the 6-dot micro cut is exact.

### Using the mark

- **Pick by background, never recolour:** dark cuts on Night Graphite; light cuts on paper and white. Never place
  either on the pale-sage primary action.
- **Clear space:** one pupil diameter on every side.
- **Minimum size:** mark 16 px, wordmark 24 px tall. Below 24 px, don't pair the mark with text smaller than 13 px.
- **Never:** add gradients, glows, shadows, strokes or a bevel; rotate it; add a second pupil; move the pupil
  off-centre; put text inside the mark; redraw the dots by hand.
- **Avatar:** `focal-avatar.svg` is a full-bleed Night Graphite circle with the mid cut at ~66% of the frame. It
  survives circular, squircle and square crops and JPEG conversion. Export 1024 px for iMessage and Telegram.

### Wordmark

`focal-wordmark-dark.svg` / `focal-wordmark-light.svg` set the name in **Inter Tight** (500, −0.85 tracking) beside
the mid-cut mark on a 132 × 36 canvas. Use the dark wordmark on Night Graphite and the light one on paper. Never
set "focal" in a stand-in font as a substitute for the lockup.

---

## 3. Colour: Night Graphite

A dark-first, low-noise surface where colour only ever means money. Ratios below are measured WCAG 2.x contrast
against the two base surfaces.

```css
:root {
  /* Night Graphite (dark, default) */
  --canvas: #111312;   /* page */
  --surface: #1A1D1B;  /* raised: cards, sheets, nav when scrolled */
  --ink: #ECE9E1;      /* 15.4 on canvas · 14.0 on surface */
  --muted: #9A9C95;    /* 6.7 on canvas · 6.1 on surface */
  --hairline: #2C302D; /* decorative separators only */
  --gain: #8DC6A0;     /* sage: 9.5 on canvas · 8.7 on surface */
  --loss: #E2977C;     /* clay: 8.0 on canvas · 7.3 on surface */
  --primary: #CFE3BF;  /* pale sage action; #111312 label, 13.7 */
  --on-primary: #111312;
  --light-tile: #EFECE4; /* light surfaces inside dark UI */
  --light-ink: #111312;  /* 15.8 on light tile */
  --light-pupil: #2F5A3E; /* 6.7 on light tile */
  color-scheme: dark;
}
```

| Role | Hex | Contrast |
| --- | --- | --- |
| Canvas | `#111312` | ink 15.4:1 |
| Surface | `#1A1D1B` | ink 14.0:1 |
| Ink | `#ECE9E1` | — |
| Muted | `#9A9C95` | 6.7:1 on canvas · 6.1:1 on surface |
| Hairline | `#2C302D` | decorative only |
| Gain | `#8DC6A0` (sage) | 9.5:1 on canvas · 8.7:1 on surface |
| Loss | `#E2977C` (clay) | 8.0:1 on canvas · 7.3:1 on surface |
| Primary action | `#CFE3BF` (pale sage), `#111312` label | 13.7:1 |
| Light tile | `#EFECE4`, pupil `#2F5A3E` | label 15.8:1 · pupil 6.7:1 |

**Meaning, strictly:**
- **Pale sage (`#CFE3BF`) = action and focus.** The primary button, the focal pupil, the sage confirmation dots.
- **Sage (`#8DC6A0`) = money made.** Gains and a resolved "you called it".
- **Clay (`#E2977C`) = money lost.** Losses only, never decoration.
- Every signed figure carries its sign and an arrow (`▲ +$4.20`, `▼ −$1.10`), so colour is never the only signal.
- Hairlines separate; they never carry meaning. No gradients, glows, noise or glass.

`theme-color` is `#111312` in both schemes.

---

## 4. Typography

Two families, no third.

- **Inter Tight** for display and body: headlines, quotes, buttons, labels.
- **JetBrains Mono** for tabular numerals and every figure where alignment matters: balances, P&L, prices,
  weights, wallet addresses and receipt hashes.

```css
:root {
  --font-display: "Inter Tight", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  --font-ui: "Inter Tight", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
.num { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.addr { font-family: var(--font-mono); font-variant-numeric: tabular-nums slashed-zero; }
```

| Role | Font | Size / line | Weight | Tracking | Notes |
| --- | --- | --- | --- | --- | --- |
| Hero display | Inter Tight | `clamp(48px, 9vw, 128px)` / 0.95 | 500 | −0.045em | Landing only. Lowercase. Max 2 lines. |
| Equity numeral | JetBrains Mono | `clamp(40px, 6vw, 68px)` / 1 | 500 | −0.02em | Cents in `--muted`. |
| H1 | Inter Tight | 40 / 44 | 600 | −0.03em | One per page. |
| H2 | Inter Tight | 28 / 32 | 600 | −0.02em | Section titles. |
| Quote | Inter Tight | 22 / 28 | 500 | −0.01em | The take on a card, in curly quotes. |
| Body L | Inter Tight | 18 / 28 | 400 | 0 | Landing paragraphs. |
| Body | Inter Tight | 16 / 24 | 400 / 600 | 0 | Default UI text; buttons at 600. |
| Small | Inter Tight | 14 / 20 | 400 / 500 | 0 | Labels and meta. |
| Compact row | Inter Tight | 13 / 18 | 500 | 0.005em | Dense history rows and board tables. |

- Everything is **lowercase** in focal's voice, apart from tickers (NVDA), names and proper nouns from markets.
- No all-caps, letter-spaced "eyebrow" labels. Hierarchy comes from weight and `--muted`.
- Money: `$1,240.50`, cents dimmed only on the equity numeral. Negative uses a true minus `−` (U+2212). All money
  figures use JetBrains Mono with tabular figures so they never jitter as they tick.

---

## 5. The dot language

The dot is the only graphic primitive besides type. Three rules, nothing decorative.

1. **Horizon dot charts.** A price or P&L series is drawn as columns of evenly spaced dots that fade toward the
   baseline, like stars over a horizon. Dot size or opacity carries the value; no area fill, no gradient. The zero
   line is a single `--hairline` rule.
2. **Sage receipt dots.** A confirmed fill or a verified receipt gets one row of `#CFE3BF` dots, sized to the
   number of legs filled. Pending legs are `--muted` dots; a failed leg is a single clay dot. The row is read back
   in words directly above it, so the dots are never the only record.
3. **Focus-pull motion.** The spiral resolves from the rim inward, like a lens pulling focus, when a proposal,
   receipt or result first appears. It is the only place the mark animates.

**Not allowed:** bokeh, dot fields behind text, halftone portraits, confetti, pulsing "live" dots, dotted borders
around cards, dotted separators. A dot either carries data or it is the mark.

---

## 6. iMessage and Telegram footprint

focal lives inside the native chat, so Apple's chrome stays untouched.

- **Bubbles stay native.** Grey and blue in iMessage, the app's own theme in Telegram. focal never styles, tints
  or replaces a bubble, and never sends a screenshot of a fake conversation.
- **The brand appears in exactly three places:** the contact avatar (`focal-avatar.svg`, 1024 px export), the
  display name `focal`, and the rich-link card (portfolio, priced card, receipt). Nothing else carries a logo.
- **The rich-link card** uses the Night Graphite canvas, the mid-cut mark at 24–40 px, the quote in Inter Tight
  and every figure in JetBrains Mono. It must read at the 1200 × 630 OG crop.
- **Avatar legibility:** the mid cut at 40 px keeps a clear iris ring and the pale-sage pupil. Check it on both
  light and dark chat backgrounds before shipping a new export.
- **Contact card:** 512 px `chat-avatar-512.png`; do not upload the full-cut SVG, whose fine dots disappear in
  Apple's circular crop.

---

## 7. Voice

The look is calm; the words are too. focal is the sharp friend who does the legwork and shows the receipt, not a
hype account.

- Lowercase or plain sentence case. No exclamation marks, no emoji, no casino slang, no goading.
- Every number, ticker, price, weight, size and date comes from deterministic code. The model never invents one.
- Proactive, not pushy: surface a priced position or a receipt when there is a real one, then stop. No
  unsolicited nudges, no "back it then", no taunts.
- Confirm-only, always read back: state the exact holdings or recipient and the ceiling before money moves.
- No investment advice: focal builds only from a member's own stated belief and shows every left-out name.

Samples in focal's voice:

> **you:** invest 100
> **focal:** filled. five holdings, $19.78 each. $1.10 went to sol for network fees, and it stays yours.
> **focal:** portfolio shows it live. fold closes it.

> **dev:** sol clears 250 by new year, calling it
> **focal:** stamped on solana.
> **focal:** priced it if anyone wants in. *[Yes · SOL above $250 by Dec 31 · 41¢ · invest 20 · fade 20]*

The full line-by-line spec is [CHARACTER.md](../CHARACTER.md) §7.

---

## 8. Motion

```css
:root {
  --ease: cubic-bezier(0.22, 1, 0.36, 1);   /* enters and settles */
  --ease-exit: cubic-bezier(0.4, 0, 1, 1);  /* leaves */
  --t-tap: 140ms;    /* press, toggle, preset select */
  --t-move: 200ms;   /* expand row, tab underline, sheet open */
  --t-enter: 240ms;  /* card assembly, focus-pull */
}
```

- **Focus pull (signature):** on first paint of a proposal, card or result, the spiral resolves from rim to pupil
  in 240 ms. Once per element; never loops.
- **Press:** buttons and presets scale to 0.97 on press, back on release. No hover lift on touch.
- **Expand:** sheets and rows grow from the tapped element, never from the screen centre.
- **Figures:** a changing number cross-fades digit by digit in JetBrains Mono; never rolls like a slot machine.
- **Scrubber:** follows the pointer with no easing, which is what makes it feel direct.
- **Reduced motion:** no transforms or count-ups; state changes become 120 ms opacity cross-fades, and the
  focus-pull is skipped.

---

## 9. Asset inventory

All files live in `docs/brand/`. Solid fills only, generated from one geometry, safe to inline.

| File | What it is | Use for |
| --- | --- | --- |
| `focal-mark.svg` | Full cut, Night Graphite dots, `#CFE3BF` pupil | Mark on dark at 57 px+ |
| `focal-mark-light.svg` | Full cut, graphite dots, `#2F5A3E` pupil | Mark on paper and white |
| `focal-mark-mid.svg` | Mid cut, Night Graphite dots | 21–56 px: nav, avatar, contact card |
| `focal-mark-mid-light.svg` | Mid cut, graphite dots | Light surfaces at 21–56 px |
| `focal-avatar.svg` | Full-bleed Night Graphite circle, mid cut | iMessage/Telegram avatar |
| `focal-favicon.svg` | Micro cut: six dots + pupil on a rounded square | Favicon and 32 px PNG |
| `focal-wordmark-dark.svg` | Mid cut + `focal` in Inter Tight, light letters | Nav and footer on Night Graphite |
| `focal-wordmark-light.svg` | Mid cut + `focal` in Inter Tight, graphite letters | Nav and footer on paper |
| `banners/chat-avatar-512.png` | 512 px chat contact photo | iMessage/Telegram upload |
| `banners/apple-touch-icon-180.png` | 180 px iOS home-screen icon | Web app / saved link |
| `banners/favicon-32.png` | 32 px favicon | Browser tab |
| `banners/og-cover-1200x630.svg` / `.png` | OG cover with tagline and mark | Link previews, submission |

The retired black-and-red Bluff plaque and its expressions are kept only for history. Do not use them anywhere.

---

## 10. Accessibility and honesty

- Every text pair above meets WCAG AA; the money colours clear AAA on both surfaces.
- Colour never carries meaning alone: signed figures keep their sign and arrow, and dot charts have a text
  equivalent.
- Every interactive target is at least 44 px with a visible focus ring and a text label.
- Every figure and receipt on the web comes from the API or code. Missing data shows an empty or unavailable
  state, never a seeded number.
- Receipts show "verified" only when the hash and transaction check out; otherwise they say what they are.

---

## 11. Left out on purpose

- A light-first identity: focal's home is a dark iMessage thread, so Night Graphite leads and the light cuts are
  for documents and paper surfaces.
- Expressions, mascots or poses. The iris has one state; focus is the personality.
- A third font, an icon font, or decorative illustration.
- Gradients, glows, noise, glass, 3D renders, and animated logos beyond the one focus-pull.
- Styling Apple's bubbles, fake chat screenshots, or venue logos on cards.
