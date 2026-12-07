# focal website: benchmark audit and Iteration 1 redesign spec

6 Dec 2026. Scope: `web/` routes `/`, `/demo`, `/dashboard`. Bar: the nine sites the founder picked: Kontu, Mobbin,
Agentcard, HIFI, Lens, Miter, Penny Pension, Flip and Instinct. Target: every dimension at 9.2 or above.

Kept as is: the name, Night Graphite, Inter Tight + JetBrains Mono, the phyllotaxis iris, the horizon dot columns, the
sage confirmation dots, and the positioning (a proactive investing assistant in your DMs and group chats, settled on
Solana, confirm-only Privy wallet). Everything below is layout, choreography, type and copy.

---

## 1. Method

- **Benchmarks.** Each homepage was fetched with `curl` (6 Dec 2026), and its headings, copy, section count, media
  counts, linked CSS type sizes, radii and layout techniques were extracted with a stdlib Python parser. Visual
  anatomy (composition, pacing, motion) was read from that structure together with what each site is known for. Nothing
  was screenshotted live, so motion timing is an estimate.
- **focal.** Read every file in scope: `Landing.tsx`, `landing.css`, `PortfolioBuild.tsx`, `portfolio.css`,
  `Dashboard.tsx`, `sheet.css`, `Demo.tsx`, `demo.css`, `styles.css`, `FocalIris.tsx`, `HorizonChart.tsx`, plus
  `lib/dots.ts`, `BrandHeader.tsx`, `docs/CHARACTER.md` (voice) and `server/src/bot/tab-voice.ts` (real tab lines).
- **Reference app screens (Appllama).** Solflare *Portfolio Home*, Jupiter Mobile *Spend Dashboard* and MoonPay
  *Crypto Trade Entry*. They set the dashboard rules in §6.3: the balance is the biggest thing on screen with dimmed
  cents, the empty state is a list of real next actions rather than a sentence, and the amount is read back on one
  line before the one primary button.
- **Contrast.** WCAG ratios were computed for the ink ramp (§4.2).

## 2. What the nine benchmarks have in common

| Site | Hero | Signature move | Lesson for focal |
| --- | --- | --- | --- |
| **Instinct** (`instinct.xyz`) | "Trade with superhuman instinct." with h1 at `clamp(44px, 11vw, 190px)` on a near-black green canvas (`#1a2420`) | Product objects shown as live UI fragments ("Long Intel 30% · 10×", "Short S&P 500 10% · hedge"), set on the page with no device frame | Closest to Night Graphite in colour. The h1 runs to ~190px, three times ours. Product truth comes from real fragments, not mockup chrome |
| **Flip** (`fliptexts.com`) | "Your Money Manager, in iMessage", phone stage, iMessage blue `#007aff` | 18 sections, timestamped proactive threads ("Mon 9:12 AM"), and *"Text Flip your belief. Get a portfolio."* | **The direct competitor, already using our DM pitch word for word.** focal has to lead with what Flip lacks: the **group chat**, **Solana settlement**, and **confirm-only** signing |
| **Agentcard** | "Let agents buy anything online" | Approval moments drawn as chat ("Approved. It'll be ready when you're off the hill."), a 33-item FAQ, SOC 2 linked in the footer | Show trust as the approval itself, a short exchange people can read, rather than a list of claims |
| **HIFI** | "Infrastructure for Money" at 88–104px | Rive motion, numbered capability rows, and a "Zero compromises" trio, each with a concrete mechanism | Every security claim names its mechanism in one sentence |
| **Kontu** | "Understand your money better / A budgeting app that helps you plan ahead" | Numbered chapters (01 Plan … 05 Currencies), each a headline + one sentence + one live UI fragment; plain pricing; a 3-question FAQ | Chapter rhythm: one idea per screen, a two-tone headline (statement + muted qualifier), one fragment |
| **Mobbin** | Type up to 80px, 298 images | Dense real-product wall, an MCP chat demo ("Found 5 apps"), a crafted four-column footer | Show the real product densely, and finish the page with a properly made footer |
| **Penny Pension** | "All your pensions in one award-winning app", Inter Display up to 84px, sage `#a7bd8e` on ivory `#ece9e0` | Trust as named facts (FCA 931299, FSCS £85k, HSBC) and *real* linked press excerpts | Near-identical palette. Trust lands when it is specific and verifiable. No invented quotes |
| **Miter** | 78–98px type, 282 aspect-ratio media | Case-study cards, tabbed product panes (HRIS / Payroll / …), marquee logos | Tabbed product panes are the pattern for the scenario switcher |
| **Lens** | "New Social Layer" | Canvas hero, app grid, one bold stat row | One big moment above the fold, then let the grid carry the rest |

Shared bar, measured:
- **Display type at 80–190px** (Instinct, HIFI, Miter, Penny, Mobbin). focal tops out at **60px**.
- **Product truth above the fold**: a live fragment, a phone stage or a canvas. focal shows **an empty textarea**.
- **Five to eighteen sections with varied geometry**: split, full-bleed, grid, tabs, centred. focal has **three
  identical sections** (h2 + one line + one child) in a 1040px column.
- **Trust names its mechanism or its regulator** (HIFI, Penny, Agentcard). focal has **three check-marked bullets**.
- **None of them use eyebrow pill badges over the h1, neon glows, or nested card cages.** Kontu, Instinct and Penny
  are almost flat. Depth comes from scale and spacing.

## 3. Baseline scorecard: focal today

Scored against the nine, out of 10. "Today" is commit `b9d25bb`.

| # | Dimension | Score | Why (evidence in our code) |
| --- | --- | :-: | --- |
| 1 | First impression & above-the-fold gravity | **4.0** | A centred 168px iris, then h1 at `clamp(38px, 6vw, 60px)` with an abstract tagline ("Where conviction comes into focus."). What focal *is* only appears in the 16–18px sub. Below the fold line the first product element is a blank textarea and *"Holdings, weights, and what's left out appear here."* (`PortfolioBuild.tsx:504`). The benchmarks' h1s are 1.4–3× larger and state the product |
| 2 | Visual pacing & spatial variety | **3.5** | Every block is `.lp-row` max 1040px (studio 720px), centred or left-stacked. All three sections use the same `Section` template with the same 88–120px top padding. Nothing is full-bleed, split, sticky or tabbed. At 1440px about 200px of dead canvas sits on each side |
| 3 | Interactive product storytelling | **3.0** | The one interactive piece needs a network round trip and a typed belief before anything appears. The DM proof is four static bubbles (`Thread`). Proactive check-ins, the group call, the lull card and tab splitting, the actual differentiators, appear only as one line of copy each |
| 4 | Typography scale, hierarchy & restraint | **5.5** | Restraint is good: one family, tight tracking, mono figures. The scale is compressed (60 / 40 / 18 / 16 / 13 / 12.5), and much of the meta text is 12–13px. `--ink-2` `#9A9C95` (6.7:1) and `--ink-3` `#8B8D86` (5.6:1) are visually the same grey, so the third tier adds noise without hierarchy. `/demo` uses lowercase UI labels ("reset demo", "send", "live board") while `/` and `/dashboard` use sentence case |
| 5 | Night Graphite depth & materiality | **5.0** | Clean, with no glow slop (credit). But it is flat: `--surface` against `--bg` is 1.10:1, and the landing barely uses it, so the whole page is hairlines on graphite. The iMessage frame is pure `#000` with a hairline and no material relationship to the canvas |
| 6 | Signature brand integration | **5.0** | The iris is in the hero and genuinely alive (rim-in resolve, pointer lean). The horizon dot columns appear only on `/dashboard`. The sage `.dot-row` (`styles.css`) is never used on `/`. The brand's best asset, dots as data, never carries data on the landing |
| 7 | Trust & confirm-only security, visualised | **3.0** | `lp-facts`: three ticks, "Confirm-only signing / Zero open transfer authority / Pause or revoke in one tap". No mechanism, no flow, no readback shown, and nothing visual about *what focal cannot do* |
| 8 | Copy clarity & fintech conciseness | **5.0** | The sub line is good. But "harbor crew" leaks onto the landing (`BOARD_ID`, group heading), "Public takes" is insider vocabulary, "Zero open transfer authority" is jargon, and "Stamps calls on Solana" means nothing to a consumer. `/demo` opens on a 50-word text wall ("i'm your line. …") and the subtitle "one focal wallet per friend — trade takes, split tabs, or send dollars in chat." |
| 9 | `/dashboard` & `/demo` cohesion & app craft | **5.5** | `/dashboard` is the strongest page: an equity figure with dimmed cents, a full-bleed horizon and underline tabs. But there are **three different navs** (`lp-nav` sticky blur, `db-bar` static, `BrandHeader` transparent-to-raised with a lowercase "open dashboard"). `/demo` defaults to group mode under an h1 of "harbor crew", has five mobile tabs, and a different spacing system (`demo.css` is 1,272 lines of its own sizes) |
| 10 | Mobile & responsive rhythm (390 → 1440) | **5.5** | 390px works: a 16px gutter, facts stack, the nav drops a link. There is no 1440 composition, because the 1040 cap leaves a narrow column. On mobile the hero (iris + 2-line h1 + sub + 2 CTAs) pushes all product below the first screen. `/demo` mobile has five tabs in one bar |
| | **Overall** | **4.5** | |

What is already right and must survive: the dark-first token set, the iris component and its reduced-motion
fallback, mono tabular figures, the equity figure with dimmed cents, the underline tabs, the absence of shadows,
glows and gradients, and the honest loading and error states.

## 4. System changes (all three pages)

### 4.1 Type scale: new tokens in `styles.css`

| Token | Value | Use |
| --- | --- | --- |
| `--t-display` | `500 clamp(52px, 8.2vw, 128px)/0.94`, tracking `-0.055em` | Landing h1 only |
| `--t-h2` | `500 clamp(36px, 4.8vw, 68px)/1.0`, `-0.045em` | Section heads |
| `--t-h3` | `600 clamp(20px, 1.6vw, 24px)/1.2`, `-0.02em` | Card and column titles |
| `--t-lead` | `400 clamp(18px, 1.5vw, 22px)/1.45`, `-0.01em` | Hero sub, section lines |
| `--t-body` | `400 16px/1.5` | Body text |
| `--t-small` | `400 14px/1.45` | Meta, captions |
| `--t-figure` | JetBrains Mono `500 13px/1.3`, `-0.02em` | Figures in chat cards and captions |
| `--t-money` | Mono `500 clamp(56px, 8vw, 104px)/1`, `-0.05em` | Dashboard equity only |

Rules: **nothing below 13px** (delete every 11, 11.5, 12 and 12.5px in `demo.css`, `sheet.css` and `portfolio.css`).
Use only two text weights in UI (400/500), with 600 kept for h3 and chat card names. Sentence case everywhere outside
chat bubbles. Bubbles keep focal's lowercase voice, because that is the character (`docs/CHARACTER.md`).

### 4.2 Ink ramp

Keep `--ink` `#ECE9E1` (15.4:1) and `--ink-2` `#9A9C95` (6.7:1). **Retire `--ink-3` as a text colour**: at 5.6:1 it
can't be told apart from `--ink-2`. Hierarchy comes from size and weight instead. `--ink-3` survives only for
non-text marks (disabled states, idle dots). The headline device is **Kontu's two-tone line**: the statement in
`--ink`, the qualifier in `--ink-2` on the same line or the next.

### 4.3 Materiality without slop

- **Canvas** `--bg` `#111312`. **Stage** (the one hero object per section) `--surface` `#1A1D1B` with a 1px
  `--line` border, radius **28px**, and one inner top highlight, `box-shadow: inset 0 1px 0 rgba(236,233,225,0.04)`.
  That is the only material cue.
- **Inside a stage**: chat cards on `--raised` `#202421`, radius 18px, *no border* (one level of containment only).
- One shadow token, for stages only: `--lift: 0 48px 96px -48px rgba(0,0,0,0.55)` (dark on dark, a weight cue, not a
  glow).
- iMessage chrome lives **only inside the stage**. Thread canvas `#0B0C0B` instead of `#000`, so it sits *in*
  graphite. The member's bubble stays `#0A84FF` because the product truth is "this is your Messages app". focal's
  bubble is `#262629`. This scoped blue is the one off-palette colour on the site.
- Full-bleed bands alternate `--bg` and `--surface` to break the page into chapters. There are **no** gradients,
  radial glows, noise textures, blurred blobs or coloured shadows.

### 4.4 One nav: `components/SiteNav.tsx` (new, replaces three)

Delete `.lp-nav` (landing), `.db-bar` (dashboard) and the use of `BrandHeader` on `/demo`. The new nav is 64px high,
sticky, transparent at the top, and switches to `--bg` at 92% opacity with a hairline once scrolled (keep
`BrandHeader`'s rAF scroll logic). Left: the lockup. Centre (≥ 900px only): **How it works · Security · Demo**, the
first two as in-page anchors. Right: a page-specific slot (landing: `Text focal` in `--action`; dashboard: member,
balance, signer dot; demo: `Reset`). The max width matches the page grid (§4.5).

### 4.5 Grid

The landing uses a **12-column grid, max 1280px, gutter 24px**, with side padding `clamp(16px, 4vw, 48px)`. Full-bleed
bands span the viewport and contain the grid. `/dashboard` and `/demo` use the same 1280 container. The dashboard's
reading column stays 960px *inside* it, while the equity band and horizon run full-bleed.

## 5. Landing (`/`): Iteration 1 wireframe

The order says it once each: **Hero + live stage → It texts you first → One text, three venues → Nothing moves until
you confirm → Close → Footer.** Six bands, five different geometries.

### 5.0 What to delete from `Landing.tsx`

- `<PortfolioStudio />` on the landing (the dead textarea on load). The studio lives on `/dashboard` (§6.3).
- The `Proof` component, `fetchBoard`, `fetchPublicTakes`, `BOARD_ID = "demo-harbor-crew"`, the "Public takes" and
  "harbor crew" headings and every loading or empty line they render. A marketing page never shows "No one's on the
  board yet." The group story moves into the stage (§5.1).
- The `Thread` figure and `lp-facts`, which are replaced by §5.1 and §5.4.
- The generic `Section` template: every band gets its own composition.

### 5.1 Band 1: Hero + live stage (`min-height: 100svh`, minus nav)

**Copy (final):**
- h1 (`--t-display`): **"Investing that texts you first."**. It names the proactive differentiator, which Flip's
  "Money Manager, in iMessage" doesn't claim. The tagline "Where conviction comes into focus." moves to §5.5, once.
- Lead (`--t-lead`, `--ink-2`, max 30em): **"focal builds Solana portfolios from what you believe, checks in when
  they move, and runs your group chat's calls and tabs."**
- CTAs: `Text focal` (`--action` fill, `--on-action` label, 52px tall, radius 999) and `Watch it work` (ghost,
  scrolls to `#how`, not to `/demo`). The demo link lives in the nav, once.
- No eyebrow, no badge, no "New", no stars.

**1440 × 900:** columns 1–6 hold the copy, vertically centred, with the h1 on two lines ("Investing that / texts you
first.", the second line in `--ink-2`). Columns 7–12 hold the **Stage**: 520 × 680px, `--surface`, radius 28,
`--lift`. Under the stage sits a 4-segment **scene switcher** in a single row: **Build · Check-in · Group call ·
Split**. A 2px sage progress hairline under the active segment fills over the scene's duration (Miter's tabbed
panes plus Flip's thread). The iris is **not** in the hero. It anchors the stage header as the 28px focal avatar and
returns at monumental scale in §5.5.

**1024:** the same split at 5/7 columns, with the stage at 460 × 620.

**390:** a stack. h1 at 52px on 3 lines, lead, then **one** full-width CTA (`Text focal`, with `Watch it work` as a
text link under it). The stage comes next at full width minus the 16px gutters and 560px tall, and **its top edge
must show within the first 844px viewport**. The switcher becomes a 4-chip horizontal row with overflow scroll.

**Stage behaviour: `components/ChatStage.tsx` (new).** This is a scripted, deterministic scene player with no
network, model or randomness. Each scene is an array of `{ from: "you" | "focal" | name, kind: "text" | "card" |
"tapback" | "receipt", delayMs }`. Messages enter with a 260ms `opacity` + 8px `translateY` on `--ease`. A
three-dot typing indicator made of iris dots shows for 600ms before each focal line. Scenes auto-advance and loop.
A click on a switcher segment jumps there and **pauses autoplay until the next click**. The player starts when the
stage is ≥ 40% visible (IntersectionObserver) and stops when it leaves. With `prefers-reduced-motion`, each scene
renders complete and static, and the switcher simply swaps scenes. It is accessible as a `role="tablist"` switcher
plus a `role="log"` thread with `aria-live="off"` during autoplay (screen readers read the static scene on focus).

**The four scripts**, all lines in focal's real voice (from `docs/CHARACTER.md` §7 and `server/src/bot/tab-voice.ts`).
Do not invent new phrasing. Header for scenes 1–2: avatar + "focal" + mono "1:1". Header for scenes 3–4: "the group" +
"maya, dev, sam, jo".

1. **Build (DM)**
   - you: `AI infra + Solana DeFi, no TSLA`
   - focal: **portfolio card** on `--raised`. Title "AI infra + Solana DeFi". Three rows with mono share: `SOL · Jupiter
     Spot 33.3%`, `JUP · Jupiter Spot 33.3%`, `NVDA · Phoenix 1x long 33.3%`. A struck `TSLA`: "you asked to leave it
     out". Footer: mono `min $15` and a chip `invest 100`. Under the rows, one **allocation dot bar**: 30 dots, 10 per
     holding, sage for the filled ones.
   - you: `invest 100`
   - focal: 👍 tapback on that bubble, then "filled. $99.82 deployed on solana." with a **sage `.dot-row`** under the
     line as the confirmation mark.
2. **Check-in (DM, timestamp "Wed 9:14 AM" in mono above)**
   - focal (unprompted): "sam — nvda is up 12% since entry (+$3.99)."
   - you: `portfolio`
   - focal: card: "AI infra + Solana DeFi", mono `$103.81`, a sage `+$3.99`, and a 64px-tall **HorizonChart** of the
     basket's path inside the card. Caption: "say fold to close."
3. **Group call (group thread)**
   - maya: `fed cuts in december, calling it`
   - dev: `no shot`
   - (a 1.2s pause, the lull)
   - focal: "priced that on solana if anyone wants in." then a **call card**: "Fed cuts in December · YES · Jupiter
     Predictions", mono `62¢`, a **10×10 odds dot grid** (62 sage, 38 `--ink-3`), and chips `invest 20 · fade 20`.
   - sam: `invest 20` → focal 👍 tapback, then "filled. yes on fed cuts in december $20."
   - receipt line: sage dot + mono "maya · stamped on Solana · #g0ld9a".
4. **Split (group thread)**
   - dev: `split 84 4 ways for dinner`
   - focal: "$84 for dinner, 4 ways: dev, maya, sam, jo. $21 each. dev, 👍 if that's right."
   - dev: 👍 tapback
   - maya: `pay dev`
   - focal: "maya, $21 to dev from your focal wallet. 👍 to send."
   - maya: 👍 tapback → focal: "paid. $21 usdc, maya to dev, on chain. maya's square with dev."

Scene 4 ends on the sentence the whole site is about: nothing moved until the payer's own 👍.

### 5.2 Band 2: "It texts you first." (`#how`, full-bleed `--surface` band)

Purpose: show *when* focal speaks up, which no benchmark can claim for the group chat. Composition: the head sits at
columns 1–7 as an h2 two-tone, **"It texts you first." / "Only when it matters."**. Below it, a **full-bleed
HorizonChart**, 240px tall at 1440 and 160px at 390, plotting an illustrative 7-day basket value. Three **sage
markers** sit on the crest, each a 10px dot with a 1px `--ink-2` stem down to a mono caption under the chart:
`Mon 9:12 · up 10%`, `Thu 10:40 · up 12%`, `Fri 6:02 · resolved yes`. The 11pm–9am windows show as columns at 40%
opacity under the chart with the mono caption `quiet 11pm–9am`.

Under the chart, a 3-column row (stacked on mobile) of rules. Each is an h3 + one `--t-body` line, with no icons:
- **Moves.** "A 10% move on something you hold, once a day per portfolio."
- **Results.** "The moment an event you're in resolves."
- **Quiet hours.** "Nothing between 11pm and 9am."

The chart's accessible label states that the data is illustrative. A one-line mono caption under it reads
"Example week." Never imply live data.

### 5.3 Band 3: "One text. Three Solana venues." (`--bg`)

The head sits at columns 1–6. Under it is a **3-column grid** (1 column at < 760), each column a stage-lite: the same
radius 28 and `--surface`, but no shadow, at 360px tall. Each column holds one dot visual, a mono figure, an h3 and
one line:

| Column | Dot visual (built from `lib/dots.ts` primitives) | Figure | h3 / line |
| --- | --- | --- | --- |
| Jupiter Spot | A 120px HorizonChart of an illustrative price path | `SOL $184.20` | **Own it.** "Tokens held in your own wallet." |
| Phoenix 1x Perps | Two mirrored dot columns (long sage up, short clay down) with the same dot pitch as the horizon | `1x · long or short` | **Back a direction.** "Long or short, never leveraged past 1x." |
| Jupiter Predictions | A 10×10 odds grid (the same component as scene 3) | `62¢ YES` | **Call the event.** "Yes or no on what happens next." |

A shared caption under the grid (`--t-small`): "Example prices. focal quotes live ones in chat." Add one new
component, `components/DotGrid.tsx` (n of 100 filled), which is shared by the stage and this band. Draw it on
`<canvas>` via `context2d` like the horizon, or as SVG `<circle>`s with `stroke: none` (`styles.css` strokes bare
circles, the same fix `.iris` uses).

### 5.4 Band 4: "Nothing moves until you confirm." (`#security`, full-bleed `--surface` band)

This is the architectural guard, built from the confirmation itself (the Agentcard and Penny lesson). The head sits at
columns 1–5 as a two-tone h2, **"Nothing moves until you confirm."** / **"Not a cent past what you type."**.

**The flow** (columns 1–12 at ≥ 1024, vertical below). Four nodes are joined by a 1px `--line-strong` rail, and
**sage dots travel the rail once**, on scroll into view, 900ms, skipped under reduced motion.

1. **focal prices it.** A mini portfolio card: three rows, mono `min $15`.
2. **You name the amount.** A blue bubble: `invest 100`. The amount you type *is* the confirmation, as the server
   does it today. Do not draw a trade "👍 to confirm" step, because none is built for trades.
3. **Your wallet signs exactly that.** A mono line: `$100.00 · signed · your Privy wallet`.
4. **Solana settles it.** A sage `.dot-row` + "filled. $99.82 deployed on solana."

Under the rail, one `--t-small` line covers the other money path: "Paying a friend works the same way: focal reads
back the amount, and only your 👍 sends it." That is `tabLines.payReadback`.

**Beside the flow**, at columns 8–12 (below it on mobile), is the **"focal can't" list**: three rows, each with a
mono clay `×`, `--t-body`, on hairlines:
- "Spend more than the amount you typed."
- "Send to an address someone types."
- "Move money you didn't ask it to."

Under that is **one control row**, drawn to look like the real `/access` toggle (an `--action` pill switch in the
on state, label "focal can sign", trailing link "Pause or revoke anytime →" to `/access`). It is a static picture
with `aria-hidden`, and the link is real.

Footnote line (`--t-small`): "Non-custodial wallet by Privy. Network fees are covered where Privy can sponsor them."
State each fact once. **Delete** the phrase "Zero open transfer authority" everywhere.

### 5.5 Band 5: Close (`--bg`, centred, 80svh)

`<FocalIris>` at **`clamp(240px, 32vw, 420px)`**. This is the only big iris on the site, and its pointer lean is
worth the scale. Under it, an h2 at `--t-display` size reduced to `clamp(44px, 6vw, 88px)`: **"Where conviction comes
into focus."**, then a single `Text focal` CTA. Nothing else.

### 5.6 Band 6: Footer

The footer is a 4-column grid (2×2 at 390) over a hairline:
- the lockup with "© 2026 focal"
- **Product**: Demo, Dashboard
- **Account**: Set up, Access
- **Trust**: "Confirm-only, non-custodial (Privy)", plain text, not a link

Under the grid sits one row in `--t-small`, `--ink-2`: "focal is software, not a broker or adviser. It never tells
you what to buy." (from CHARACTER §9's "never tells anyone what to buy"). The founder must sign off this disclaimer
before it ships. If they don't, drop the line rather than soften it. There are no social icons unless real accounts
exist.

### 5.7 Vertical rhythm

Band padding is `clamp(96px, 12vw, 176px)` top and bottom on full-bleed bands, and `clamp(72px, 9vw, 128px)` on `--bg`
bands. Head-to-content gap is 48px (32 on mobile). This gives **no two adjacent bands the same geometry**: split →
full-bleed chart → 3-up grid → flow + list split → centred monument → grid footer.

## 6. `/dashboard` and the studio

### 6.1 Shell

Use `SiteNav` with the member slot (name, mono balance `$… USDC`, `Add money` ghost-small, signer dot with label).
On < 640 the member slot collapses to the signer dot + balance, and `Add money` moves into the equity band.

### 6.2 Equity band

Make the equity band full-bleed, with the figure at `--t-money` (up from 56px max). Keep the dimmed cents (Solflare
does the same) and the delta line in `--t-lead`. Raise the HorizonChart to **240px** (168 today), and lay the figure
*over* the chart's empty upper third, as `ridge()` already reserves 70% headroom for this. At 390, the figure is 56px
and the chart 160px.

### 6.3 Tabs and panels

Keep the underline tabs. Rename **"New portfolio" → "Build"** and move it to the **first** tab when `positions` is
empty, because an empty account lands on something it can act on. Panel changes:
- **Positions**: each row gains a 6px **leg dot strip** to the left of the money column, one dot per leg in
  venue tone (spot `--ink`, perp sage or clay by side, event `--action`), so a glance shows the mix. The empty state
  becomes a two-line action list in the Solflare pattern: "Text focal a belief →" (`sms:` link if the number exists,
  else `/setup`) and "Build one here →" (switches tab). Delete the sentence "Nothing open. Call a card or text focal."
- **Build (`PortfolioStudio`)**: the field becomes 20px type and 2 rows tall inside a `--surface` stage (radius 20, no
  nested border on the bar). The **examples become the empty state**: three full-width hairline rows at 16px, each
  reading as a sentence you could text, which fill the field and focus it. Delete "Holdings, weights, and what's left
  out appear here." In the result, an **allocation dot bar** (the same 30-dot bar as stage scene 1) sits above the
  hairline holdings rows. Below it, the left-out rows and the payoff scrubber are unchanged. The final note becomes
  one line: "Nothing moves until you confirm in iMessage." Keep the Receipt and Open-the-card links.
- **Waiting**: `Call $X` (`--action`) and `Fade $X` (ghost) at 48px. The custom amount field sits on the same row.
  A one-line mono readback above the buttons ("$20 · 2 legs · max loss $20") follows the MoonPay amount-first pattern.
- **Rivalries / Settled**: no structural change. Apply the type floor and two-tone rules only.

### 6.4 Signed out

Use a 2-column layout at ≥ 900 (stacked below). Left: h1 at `--t-h2` "Your focal portfolio", one line "Sign in to see
positions and receipts.", and `Sign in`. Right: the live `FocalIris` at 280px. No fake numbers or blurred preview
dashboard.

## 7. `/demo`

- **Shell**: use `SiteNav` (slot: `Reset`). Delete the `dm-subbar` line "simulated 1:1 · no real money" and replace it
  with one persistent mono caption under the switcher: "Demo · no real money".
- **Mode switcher**: the same 4-segment control as the landing stage, **Build · Check-in · Group call · Split**, with
  the same component styling. Build and Check-in open the DM pane. Group call and Split open the group pane with the
  matching quick line preloaded in the composer (not sent). **Default: Build.** The DM is the first-person story and
  matches the landing.
- **DM pane**: replace the 50-word greeting (`useDmSession` initial entry) with one line in voice: **"text me a
  belief. i'll build the solana side."** The three `DM_PROMPTS` render as tappable outgoing-style ghost bubbles. Add a
  **Check-in** affordance: after a fill, a mono `Skip ahead a day` text button appends the scripted check-in line
  ("sam — nvda is up 12% since entry (+$…)") computed from the simulated position. This stays a browser simulation,
  as the file comment already says.
- **Group pane**: h1 "Group chat" (not "harbor crew"). The subtitle is the member names. Delete "one focal wallet per
  friend — trade takes, split tabs, or send dollars in chat." The "wallet:" picker becomes "Talking as", rendered as
  avatar initials with mono balances.
- **Side panel**: tabs in sentence case: **Board · Markets · Receipts · Tabs** (the receipt count as a mono
  `--ink-2` suffix, not in parentheses).
- **Mobile**: reduce the 5-tab bar to **2**, **Chat · Group**. "Group" opens the side panel, which keeps its own
  4-tab segmented control at the top.
- **Thread chrome**: the same tokens as the landing stage (§4.3), so a visitor who clicks "Demo" sees the same
  object they watched, now playable.
- **CSS**: `demo.css` adopts the §4.1 tokens. Target a 40% line reduction by deleting one-off font declarations,
  since every `font:` should resolve to a token.

## 8. Constraints for the implementation agent (zero AI slop)

**Never add:**
1. Eyebrow labels or pill badges above headings ("NEW", "Powered by Solana", "AI-native").
2. Glows, neon, gradient text, radial or mesh gradient backgrounds, blurred colour blobs, grain, coloured shadows.
   `--lift` is the only shadow.
3. Nested cards. A stage may contain chat cards. A chat card contains rows, never another bordered box.
4. Testimonials, user counts, star ratings, "trusted by" logo walls, press quotes or volume stats. focal has none
   that are real.
5. Features that aren't built: no leverage above 1x, no app download, no auto-approval, no copy-trading, no "AI
   picks", no Telegram on the landing unless verified live. Every chat line must trace to `docs/CHARACTER.md` or the
   server's voice files.
6. Icons decorating headings or rules. The only glyphs allowed are the clay mono `×`, the sage dots, 👍 and the
   arrow `→` on text links.
7. Device frames (iPhone bezels, notches, status bars). The stage *is* the thread.
8. Parallax, scroll-jacking, smooth-scroll libraries, Rive, Lottie, three.js, GSAP. Motion is CSS + rAF +
   IntersectionObserver only, and every animation has a `prefers-reduced-motion` static path.
9. New colours. The palette is §4.3 plus the scoped iMessage pair.
10. Copy repeated across bands. Each claim appears once on `/` (for example "confirm" appears in the guard band and
    the final scene only).

**Always:**
- Use real component output wherever the page shows product (portfolio card rows reuse `holdingVenue` and `sharePct`
  formatting). Label illustrative figures "Example".
- Use mono for every figure, and `−` (U+2212) for negatives, as today.
- Keep a 44px minimum touch target, a visible `--focus` ring on every control, and a skip link to `#how`.
- Allow no horizontal scroll at 360px. Test at 390 × 844, 768 × 1024, 1280 × 800 and 1440 × 900.
- Keep Lighthouse performance ≥ 90 on mobile. The stage and dots are DOM/canvas and need no images.

## 9. Files touched in Iteration 1

| File | Change |
| --- | --- |
| `web/src/styles.css` | Type tokens (§4.1), `--lift`, `--ink-3` text retirement, two-tone heading utility |
| `web/src/components/SiteNav.tsx` + `brand.css` | **New** shared nav, which replaces `lp-nav`, `db-bar` and the `/demo` use of `BrandHeader` |
| `web/src/components/ChatStage.tsx` + `stage.css` | **New** scripted scene player and switcher, shared with `/demo`'s switcher styling |
| `web/src/components/DotGrid.tsx` | **New** n-of-100 odds grid and the 30-dot allocation bar |
| `web/src/screens/Landing.tsx` + `landing.css` | Rewritten to §5, with no network calls left on `/` |
| `web/src/components/PortfolioBuild.tsx` + `portfolio.css` | Examples-as-empty-state, allocation bar, 20px field (§6.3) |
| `web/src/screens/Dashboard.tsx` + `sheet.css` | Shell, equity band scale, Build tab order, leg dot strip, Waiting readback, signed-out split |
| `web/src/screens/Demo.tsx` + `demo.css` | Switcher, default Build, one-line greeting, skip-ahead check-in, 2-tab mobile, sentence case |
| `web/test/landing.test.tsx` | Rewrite: the h1, the four scene tabs, the guard's "can't" rows, no fetch on `/`, the reduced-motion static scene |
| `web/test/dashboard.test.tsx`, `demo-dm.test.tsx` | Update for the tab rename and order, the empty states and the new greeting |

**Left out on purpose:** pricing (there is none), an FAQ (no recurring questions logged yet; add one after real
users ask), light mode, a live public board on `/`, a blog or changelog, and social links.

## 10. Target scorecard after Iteration 1

| # | Dimension | Today | Target | What gets it there |
| --- | --- | :-: | :-: | --- |
| 1 | First impression | 4.0 | 9.3 | 128px benefit h1 + live stage above the fold at every width |
| 2 | Pacing & variety | 3.5 | 9.2 | Six bands, five geometries, alternating full-bleed surfaces |
| 3 | Interactive storytelling | 3.0 | 9.5 | 4-scene stage with real voice lines, mirrored by a playable `/demo` |
| 4 | Typography | 5.5 | 9.3 | Tokenised scale 13 → 128, two-tone heads, 13px floor, sentence case |
| 5 | Materiality | 5.0 | 9.2 | Stage material (surface, 28 radius, inner highlight, `--lift`), alternating bands |
| 6 | Brand integration | 5.0 | 9.5 | Dots carry data on every band: allocation bar, odds grid, horizon timeline, confirm dots, monumental iris |
| 7 | Trust visualised | 3.0 | 9.3 | Card → typed amount → exact signature → fill flow, "focal can't" list, the real `/access` control |
| 8 | Copy | 5.0 | 9.2 | Benefit-first h1, no "harbor", no jargon, every line in real voice |
| 9 | Cohesion & app craft | 5.5 | 9.2 | One nav, one switcher, one stage token set across `/`, `/demo` and `/dashboard` |
| 10 | Responsive | 5.5 | 9.2 | A 1280 grid composition at 1440, stage within the first 844px on 390, 2-tab demo mobile |

The review gate for Iteration 1 is screenshots at the four widths in §8, re-scored against this table. Any dimension
under 9.2 blocks the merge.
