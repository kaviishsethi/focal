# focal V2: benchmark scorecard and redesign brief

7 Dec 2026. Scope: `/` (landing) and `/dashboard` (Home, Explore, Asset). This supersedes the visual rules in
[WEBSITE_BENCHMARK_AUDIT.md](WEBSITE_BENCHMARK_AUDIT.md) (Iteration 1). It is a research and spec document only:
no code in `web/` was changed.

**Bar:** a calm, sharp money agent that *feels* alive. The founder's words: "the most immersive, mind-blowing fintech
website and dashboard ever." **Target: ≥ 9.5 on every dimension, ≥ 95/100 on each page**, verified by an independent
critic on rendered screenshots and frame captures (§6).

---

## 0. Method and evidence

| Source | What was used |
| --- | --- |
| Baseline captures (7 Dec, commit `554338c`) | `landing-hero-1440`, `landing-full-1440`, `landing-mobile-390`, `dash-home-1440`, `dash-explore-1440`, `dash-asset-1440`. Tall captures were cropped and read at full resolution |
| Code read | `web/src/styles.css`, `landing.css`, `screens/Landing.tsx`, `components/MarketChart.tsx`, `sheet.css`, `components/dots.css`, `server/src/basket/config.ts`, `server/src/basket/perp.ts` |
| Direct anchors | `ref-fliptexts.png`, `ref-catalyst.png` plus live page text fetched 7 Dec |
| Gold standards | Linear, Mercury, Stripe, Phantom and Instinct pages fetched 7 Dec. **fey.com now serves only "Fey joined Wealthsimple. Sign-ups to Fey are closed."** Fey is scored from its last public product and marketing site, from reviewer knowledge. Re-check on the Wayback Machine before quoting any Fey specifics. Robinhood Legend is scored from its public desktop product |
| Founder's references | 16 of 18 fetched live. `landddding.com` failed to crawl. `mobbin.com` was replaced by the Appllama MCP (same purpose: real shipped screens) |
| Real app screens (Appllama) | Solflare *Portfolio Home* (`oth_zkk05`), Delta by eToro *Home: Price Highlights* (`oth_wueuf`), Jupiter Mobile *Wallet Home Dashboard* (`oth_mlzcs`) |

Benchmark scores are expert estimates on the same rubric, not measurements. Each one cites what drove it.

---

## 1. Brutally honest teardown of focal v1

### 1.1 Verdict

v1 does what the Iteration 1 audit told it to do, and that audit was the problem. Its §8 banned light, gradients,
grain, depth, motion libraries and device presence, so the page came out **correct and lifeless**: hairlines on
`#111312` charcoal, grey-on-grey type, and dots you have to squint to see. The product story underneath is strong
(the 4-scene chat stage, the check-in chart, the "focal can't" list). The rendering doesn't give it any presence.
Next to Flip's hero (a full-bleed film of a surfer under a breaking wave, centred 88px headline, glossy black
pill), focal reads as a wireframe.

### 1.2 Concrete bugs (fix before any redesign is scored)

| # | Bug | Root cause | Evidence |
| --- | --- | --- | --- |
| B1 | **Every sparkline and the asset price chart render as white closed outlines** instead of a coloured line over a soft gradient | `styles.css:149` applies `svg path, svg circle { fill: none; stroke: currentColor; stroke-width: 2 }` globally. A CSS rule beats SVG presentation attributes, so in `MarketChart.tsx` the area path loses `fill="url(#grad)"` and picks up a white stroke around its closed polygon (down the right edge and across the baseline), and the line path's `stroke={var(--gain)}` becomes `currentColor` (ink white). `brand.css:278` and `stage.css:100` already carry comments about patching around this rule | `dash-home` holdings and markets sparklines, `dash-explore` (4 tiles + every row), `dash-asset` main chart (vertical drop at Dec 6, flat baseline) |
| B2 | **Scroll reveals get stuck dimmed** | `landing.css:22`: `[data-rise="wait"] > * { opacity: 0.72; transform: translateY(12px) }` stays until IntersectionObserver fires. `landing.css:266`: the confirm rail's `[data-flow="wait"]` holds its children at `opacity: 0.3`. Full-page captures, fast scrolls and some crawlers never fire the observer | `landing-full` crops: "Every dollar approved by you." and the close band look washed out. The rail's `invest 100` pill sits at about 30%. The close-band "Text focal" pill renders a muddy `#A5B59A` against the hero's `#CFE3BF` |
| B3 | **Sidebar border and fill stop at the fold** in full-page captures | `.ws` sidebar is `position: sticky; height: 100dvh` (`sheet.css:18–25`) with nothing below it. Fine in a live viewport, broken in any share or full capture | All three `dash-*` captures: the left rail ends at y≈900 |
| B4 | **Leverage reads as contradictory** | Landing says "Up to 20x isolated margin". The asset page says "Up to 10x" and its ticket stops at 10x. Both are true (`config.perp.maxLeverage = 20`, clamped per market to Phoenix's tier-0 cap in `perp.ts:10–12`, so stocks get 10x), but nothing on the page says so | `landing-full` venue band vs `dash-asset` header and ticket |
| B5 | **Event markets listed twice on Explore** | The same four events appear as table rows ("Yes 31¢ … –") and again as "Live event markets" cards right below | `dash-explore` second crop |
| B6 | **Unlabelled sage bar under the Home chart** reads as a loading bar | Full-width 2px track, about 55% filled, no label | `dash-home` y≈440 |

### 1.3 Landing (`/`): what fails

1. **Lifeless canvas.** `--bg #111312` and `--surface #1a1d1b` differ by 1.10:1. Alternating bands add only a seam,
   not depth. There is no light source, no atmosphere and no material. The whole page sits on one luminance plane.
2. **Cliché 50/50 split hero.** Copy in columns 1–6 and a box in 7–12 is the default SaaS template. The stage is a
   flat rounded rectangle with a 1px edge. Nothing about the first frame is memorable, and nothing moves until the
   chat script starts.
3. **Sleepy CTA.** The chalk-green `#CFE3BF` pill with dark text has low saturation and no highlight, depth or hover
   physics. The nav "Get started" and the hero "Text focal" are the same pill fighting each other, with two
   different labels for one action.
4. **Two-tone headlines read as disabled.** Every h2 puts its second line in `--ink-2 #9A9C95`. Repeated four times
   (`all your money.`, `And texts you first.`, `One wallet.`, `Never a cent more.`), the device stops reading as
   hierarchy and starts reading as greyed-out text. Display tops out at 96px (`--t-display` max `6rem`), well under
   the 128px the old spec asked for and Instinct's ~190px.
5. **Barely visible dot graphics.** The brand's signature (dots as data) is drawn in grey `#3a3d3a`-ish dots on
   charcoal. The venue-band odds grid, perp columns and the check-in horizon's under-dots fall below 1.5:1 against
   the band. The iris (the best brand asset) shows up as a 28px avatar and a grey monument in the close band, never
   as light.
6. **Same composition four times.** Each band is a left-aligned two-tone h2, then a full-width child, then a 3–4
   column caption row. Pacing is uniform. There is no full-bleed moment, no centred monument above the fold, no
   sticky or scroll-driven chapter and no surprise.
7. **Motion is decorative and weak.** A mono marquee of command chips plus the chat stage. There are no springs, no
   pointer response outside the small iris, no scroll-linked storytelling, and no reaction when you tap
   `invest 100`.
8. **The trust band is dim and tiny.** The confirm rail is mono 13px on a hairline at 30% opacity (B2). The
   "focal can't" list is 16px grey rows. The toggle is a static picture. The single most important differentiator
   (nothing moves without your confirm) has the weakest visual weight on the page.
9. **The footer is an afterthought.** It holds a lockup, three links and a disclaimer: no sculpture, no last
   impression.
10. **Copy is truthful but generic.** "One contact for all your money." is good. The lead crams four products into
    one breath ("Turn beliefs into portfolios, buy or short stocks and crypto, run 24/7 analyst agents, and split
    bills—right in iMessage"), and **Telegram and group chats are missing from the hero** even though both ship
    (the dashboard says "iMessage · Telegram").
11. **Mobile:** the stage's top edge lands at about y=455 of 844, which is acceptable. But the full-width chalk pill
    plus a text link dominates the first screen, and the stage loses its switcher below the fold.

### 1.4 Dashboard (`/dashboard`): what fails

1. **The hero number is good, its stage is not.** `$3,674.85` with dimmed cents is right (Solflare does the same).
   But it sits in a bordered box over a flat dotted ridge with no glow, no scrubbing and no timeframe. Robinhood,
   Fey and Jupiter Mobile all let you drag the chart and watch the number change.
2. **Charts are broken (B1)** and, even when fixed, static: no crosshair, no tooltip, no range morph, no volume and
   no event markers (check-ins, fills) on the chart, even though focal *has* those events.
3. **Flat materiality** carries over from the landing: same charcoal, same hairlines, every panel the same weight.
4. **Zero motion.** No digit roll, no live tick, no hover lift and no success moment after an order.
5. **Explore is a table wall.** Four identical tiles, then 20+ near-identical rows (logo, name, class, sparkline,
   price, max-lev, arrow), then the duplicated events (B5). Nothing ranks, groups or surprises. Compare Delta's
   *Price Highlights* (movers as big tinted cards) and Jupiter Mobile's *Hot Tokens / Hot Stocks* grouped lists.
6. **Agents are text rows with a "Live" pill.** focal's most magical capability (24/7 analysts that text you)
   looks like a settings list. There is no pulse, no last-checked time, no trace of what the agent looked at, and
   no history of what it sent.
7. **The ticket is solid but inert.** Buy/Short, 1x–10x segmented control, amount chips, and an Exposure / Max loss
   readback are the right bones (MoonPay amount-first pattern). But leverage is a row of equal buttons with no risk
   feedback, and there is no confirm physics and no settlement or receipt moment.
8. **Mono is overused.** JetBrains Mono at 48px for the price and the balance is heavy and wide, and mono wraps
   badly in "Market details" ("Isolated perp · / Long 1x", "Max loss capped / at confirmed / collateral").
9. **Dead space.** `dash-asset` leaves the right column empty below the ticket for 900px, and `dash-home` leaves
   about 100px of empty bottom.

### 1.5 What survives from v1

The name and the iris (phyllotaxis) mark. Dots as data. Dimmed cents. Mono for tabular figures *at body sizes*.
The 4-scene chat stage *content* and its real-voice lines. The "focal can't" list *content*. Truthful labelling
("Illustrative figures"). Underline/segmented tabs. The `prefers-reduced-motion` discipline.

---

## 2. Competitive and reference synthesis

### 2.1 Direct anchors

**Flip (`fliptexts.com`): the direct competitor, same DM pitch ("Text Flip your belief. Get a portfolio.").**
- *Lighting:* a full-bleed cinematic film (a storm-blue ocean wave with a lone surfer), heavily graded and grainy.
  The headline floats in the light of the wave. One optical environment carries the whole fold.
- *Composition:* strict centre symmetry: logo centred in the nav, h1 centred at about 88px, one CTA, then a real
  white iPhone rising from the bottom edge into the next section.
- *CTA:* a glossy near-black pill with an inner top highlight and an outer 1px light rim: tactile, "press me".
- *Story:* about 18 sections. "Texts, first." / "Has a dashboard." / "And an app, if you need it." is a three-beat
  rhythm. Then a "living file" research card ("Rate cuts and your bond fund … Updating…"), an MCP section ("Your
  Flip, in any assistant"), and "Flip does the work. You just say yes."
- *Weaknesses focal can beat:* vanity stats that focal must never copy ("$68.3M in Connected Balances", "$1.4M
  raised"); a cookie modal covering the phone above the fold; autonomous "workflows that run on their own" (focal is
  confirm-only, which is the stronger trust story); **no group chat, no on-chain receipts, no perps or prediction
  markets**.

**Catalyst (`catalyst.app`): agentic research and trading, light theme.**
- *Lighting and material:* warm paper `#FBFAF7` canvas, and the product window is matted inside a **textured
  photographic frame** (sepia architectural lattice). The texture is the atmosphere and the white window is the
  subject.
- *Motion:* the hero window types out an **agent research trace**: "Researching El Niño forecasts and
  probabilities → Comparing El Niño prediction markets". The AI is shown working, not described.
- *Honesty device:* "Data snapshot from October 8, 2026" sits on its widget gallery, so illustrative data is
  dated. focal should copy this.
- *Product truth:* 8 widget types (prediction markets, stocks, options, perps, sentiment, social, fund flows,
  portfolio), then workflows written as plain sentences, then strategy cards with an execution trace ("Bullish
  confidence above 85% → Action Completed → Buy NVDA … Allocate $75").
- *Weakness:* a quiet 40px headline, a waitlist-only CTA, and a light theme with little drama.

### 2.2 Gold standards

| Site | Extractable mechanic | Where it lands in focal |
| --- | --- | --- |
| **Fey** (archival) | Black canvas with one cinematic light source; glossy 3D product renders; kinetic number counters; big sans tabular figures (not mono) for prices; dense but calm research panels | Dashboard hero number in tabular sans; one light source per page |
| **Linear** | Light beams raking across dark glass; LCH-tuned greys with 4–5 surface steps; app UI as hero, cropped and tilted in perspective; ⌘K everywhere; 120–200ms motion with spring settles; live activity feed ("Triage Intelligence added the labels … 2min ago") | Surface ramp; ⌘K palette; agent activity feed |
| **Mercury** | Atmospheric gradient sky behind a crisp product card; serif-flavoured display (Arcadia) with restrained sans; a regulatory line stated once in plain words | Trust copy pattern; display pairing |
| **Stripe** | The famous animated mesh gradient as brand atmosphere; a live "Payment analysis: Card testing… Bot abuse… Risk profile complete 100%" sequence that turns a back-end check into theatre | focal's Privy policy check animated as a sequence |
| **Phantom** | Playful 3D mascot and soft volumetric shapes; one-liners per product ("Go long, go short, go anywhere with Perps") | Venue triptych copy rhythm |
| **Instinct** | Near-black green canvas; h1 ~190px; product objects as floating fragments with no device frame ("Long Intel 30% · 10×", "Short S&P 500 10% · hedge"); a whale-vs-crowd insight line | Floating chat-card fragments around the hero |
| **Robinhood Legend** | Pro desktop density: multi-chart layouts, crosshair scrubbing with an OHLC readout, instant green/red tick flashes | Asset page chart and tick flash |

### 2.3 The founder's 18 references, one mechanic each

| Reference | Concrete mechanic extracted | focal application |
| --- | --- | --- |
| `backgrounds.supply` | Curated optical environments (Nocturne, Aether Glow, Horizon, Portals, ASCII, Iridescence, Animated) | **Nocturne + Aether Glow**: a deep-green night field with one soft volumetric glow coming from the iris. Generated procedurally (canvas/WebGL), not a stock JPEG |
| `60fps.design` | Micro-interactions from top apps: Revolut *Card Ready*, Peaks *Card Scale Morph*, Runmo *Readiness Meter*, Airbnb *Card Split* | Card scale-morph on venue cards; a readiness-meter-style leverage gauge; a Revolut-style "settled" reveal after a fill |
| `beui.dev` | Spring-physics components: Magnetic Button, Wave Slider, Dynamic Island, Swipe Deck, Wheel Picker, OTP input | Magnetic CTA; a Wave Slider for leverage; a Dynamic-Island-style toast for fills and agent pings |
| `footer.design` | Sculptural footers (TerraFirma, Baseten editor's choices) as a closing artwork | A giant "focal" wordmark built from iris dots, responding to the cursor |
| `iconly.design` | App-icon craft at small sizes (Public, Wise, Cleo, Chime) | Custom 1.5px-stroke icon set with optical corners for the sidebar; replaces the generic line icons |
| `fontinlogo.com` | Typeface identity behind famous wordmarks | Lock one display voice: Inter Tight Display at 600 with tight tracking, plus one italic serif accent word per headline |
| `recent.design` | Current editorial web: big type, motion, posters | Kinetic headline (word-mask reveal, rolling noun) |
| `motionin.design` | Premium interactive sections: "Aperture" velocity-driven lens bow, a looping editorial scatter | A gentle velocity-driven bow on the scene-card wall (≤ 4°, relaxes to flat) |
| `on.design` | Brand-system galleries with identity consistency across touchpoints | One iris system across nav, stage avatar, loaders, agent avatars and footer |
| `posts.design` | Launch and announcement cards that brands ship | Every resolved check-in or receipt is a shareable OG card in the same visual language |
| `modulify.ai` | Prompt → polished output as the hero demo | Belief → portfolio assembling live as the dashboard Build hero |
| `landddding.com` | *(not fetched: crawl failed)* Landing-page gallery | Used only as a general section-pattern reference |
| `wonderlist.design` | Premium Figma site systems with consistent section kits | One section kit with 6 distinct geometries, never repeated back to back |
| `mobbin.com` → Appllama | Real shipped screens | Solflare textured balance card; Jupiter Mobile starfield atmosphere behind the balance; Delta movers cards |
| `logotouse.com` | Believable placeholder marks for mockups | **Rejected for focal**: no fake partner logos. Real venue marks (Jupiter, Phoenix, Solana, Privy) only, used as attribution |
| `paperanimation.ai` | Tactile paper/press texture and newspaper-headline reveals | A "receipt" motif: on-chain receipts print out of the confirm like thermal paper, with a subtle tear edge |
| `iconly` + `60fps` | Iconography and motion at native-app quality | Sidebar and ticket icons animate on state change (≤ 180ms) |
| `beui` + `motionin` | Physics everywhere, never scroll-jacking | Springs on pointer and press; native scroll stays native |

### 2.4 Synthesis: the five moves every top site makes that focal doesn't

1. **One optical environment per page** (Flip's wave, Catalyst's lattice, Stripe's mesh, Linear's beams). focal has
   none.
2. **Show the product working**, not lying still (Catalyst's research trace, Stripe's risk analysis, Linear's
   activity feed).
3. **A tactile primary action** with highlight, rim and press physics (Flip, beUI Magnetic Button).
4. **Display type as architecture**: 120–190px, centred or edge-bleeding, kinetic on entry.
5. **Numbers that move**: rolls, scrubs, tick flashes (Fey, Robinhood).

focal's unfair advantage, which none of them can show: **a group chat where a take becomes a priced Solana position,
a confirm-only wallet, and a receipt anyone can verify.** V2 must make those three things the spectacle.

---

## 3. Truth guardrails (non-negotiable)

Every V2 claim must trace to shipped code or `docs/CHARACTER.md`. Verified 7 Dec:

| Claim allowed | Source of truth |
| --- | --- |
| iMessage **and** Telegram, DMs **and** group chats | Dashboard header "iMessage · Telegram"; VISION §1 |
| Jupiter Spot: 10 curated tokens | VISION §6; landing "10 tokens" |
| Phoenix perps: **1x default, isolated leverage up to 20x where the market allows** (stocks currently 10x) | `server/src/basket/config.ts:11` (`leverage: 1, maxLeverage: 20`), `perp.ts:10–12` per-market clamp |
| Jupiter prediction markets, settle $1 / $0 | VISION §6 |
| 24/7 AI analyst agents and price triggers that text you | Dashboard Agents; `server/src/agents/*`. **Flag:** VISION.md (6 Dec) still says "no background research nudges"; update VISION before launch so the site and the source of truth agree |
| Belief → portfolio (equal weights, ≤ 5 holdings, left-out list) | VISION §4 |
| Group tabs, splits, P2P USDC (≤ $500 per send, payer's own 👍) | VISION §7 |
| Non-custodial Privy wallet, confirm-only signing, pause/revoke | VISION §7, `/access` |
| On-chain receipts at `/r/:id` | VISION §2 |

**Never:** user counts, AUM or "connected balances", raised amounts, testimonials, star ratings, "trusted by" walls,
fake partner logos, an App Store badge, autonomous trading, DCA or recurring buys, "AI picks", or advice language.
Illustrative figures carry a dated caption ("Example data · 7 Dec 2026"), as Catalyst does.

---

## 4. V2 design system (what changes globally)

These constraints keep V2 immersive *without* slop. They repeal Iteration 1 §8 items 2, 7 and 8 and replace them.

- **One light source per page: the iris.** A procedural atmosphere ("Nocturne"): base `#07090A` → `#0B0F0D`, one
  radial volumetric glow `rgba(174, 222, 160, 0.10–0.16)` centred on the iris, and film grain at 2.5% opacity
  (SVG `feTurbulence`, static, baked once). Nothing else glows. No rainbow mesh, no purple and no blobs.
- **Surface ramp (5 steps, LCH-even):** `#07090A` canvas · `#0E1210` band · `#141916` card · `#1B211D` raised ·
  `#242B26` hover. Glass is reserved for floating objects (stage, ticket, toasts): `backdrop-filter: blur(24px)
  saturate(140%)` over a 4% white fill, with a 1px top rim `rgba(255,255,255,0.08)` and a 1px bottom rim
  `rgba(0,0,0,0.5)`.
- **Signal colours:** `--focal-light #D4F5C4` (primary; replaces chalk `#CFE3BF`, about 30% more chroma), `--gain
  #7FE0A0`, `--loss #FF8A6B`, iMessage blue `#0A84FF` scoped to user bubbles. Dots at rest are at least 2.5:1
  against their surface.
- **Primary CTA ("focal light" pill):** 56px tall, a `--focal-light` → `#A9E79A` 160° fill, inner top highlight
  `inset 0 1px 0 rgba(255,255,255,0.6)`, outer glow `0 8px 32px -8px rgba(169,231,154,0.45)`, magnetic pull of
  6px within 80px, and a press scale of 0.97 on a spring. **One CTA label site-wide: "Text focal".**
- **Type:** Inter Tight Display 600, tracking −0.06em, `clamp(56px, 11vw, 168px)` for the landing h1 only; h2
  `clamp(40px, 6vw, 88px)`. One *italic serif* accent word per h1/h2 (Instrument Serif Italic, free/OFL), in
  `--focal-light`. Headline second lines move to `--ink` at 64% *with* the accent word, never plain grey. Dashboard
  hero numbers use **Inter Tight tabular figures** (`font-variant-numeric: tabular-nums`). Mono is kept for figures
  ≤ 16px only.
- **Motion tokens:** spring A (UI) stiffness 420 / damping 34; spring B (objects) 220 / 26; durations 120 / 220 /
  480 / 900ms; ease-out `cubic-bezier(0.16,1,0.3,1)`. Animate only `transform`, `opacity` and `filter`. Every
  sequence has a static `prefers-reduced-motion` frame.
- **Reveal rule (fixes B2):** content renders at full opacity by default. JS *adds* a `pre-reveal` class only when
  the element starts below the viewport and IntersectionObserver exists, with a 1.2s safety timeout that forces
  `go`. Nothing may ever rest below opacity 1.
- **SVG rule (fixes B1):** delete the global `svg path, svg circle` rule. Icons opt in with `.icon` (or carry their
  own attributes).
- **Tools:**
  - [Motion](https://motion.dev) (formerly Framer Motion) for springs and layout morphs
  - CSS scroll-driven animations (`animation-timeline: view()`), with an rAF fallback, for scroll chapters
  - [OGL](https://github.com/oframe/ogl) (≈ 8 kB) or raw WebGL2 for the iris dot field, with a canvas2D fallback
  - no three.js, no Lottie, and no scroll-jacking or smooth-scroll libraries; native scroll stays native

**Intentionally left out of V2:** light mode, a pricing page, an FAQ, a blog, social links, a fake device bezel (the
stage is a glass slab, not a mock iPhone), sound, 3D models, cursor trails, and any knob or setting the user did not
ask for.

---

## 5. 10-dimension scoring rubric

Scale: 0–10 per dimension, /100 per page. **V2 passes only if every dimension ≥ 9.5 and the total ≥ 95.** Each
criterion is a PASS/FAIL check on a rendered capture.

### 5.1 Landing page (`/`)

| # | Dimension | v1 | Flip | Catalyst | Fey* | Linear / Mercury | **V2 target** |
| --- | --- | :-: | :-: | :-: | :-: | :-: | :-: |
| L1 | Above-the-fold gravity and hook | 5.0 | 9.0 | 7.0 | 9.0 | 9.0 | **9.7** |
| L2 | Atmosphere, lighting and optical depth | 2.5 | 9.5 | 7.5 | 9.5 | 9.0 | **9.6** |
| L3 | Motion, physics and 60fps choreography | 3.5 | 8.0 | 8.0 | 9.0 | 9.0 | **9.6** |
| L4 | Interactive product storytelling | 6.0 | 8.0 | 8.5 | 8.5 | 8.5 | **9.7** |
| L5 | Typography and kinetic type | 5.5 | 8.0 | 7.0 | 9.0 | 9.5 | **9.5** |
| L6 | Signature brand system (iris and dots) | 4.5 | 8.0 | 7.0 | 8.5 | 9.0 | **9.6** |
| L7 | Trust made tangible (confirm-only) | 5.5 | 6.0 | 5.0 | 6.0 | 8.0 | **9.7** |
| L8 | Pacing, composition and section variety | 4.0 | 8.5 | 7.5 | 9.0 | 9.0 | **9.5** |
| L9 | Copy clarity and truthfulness | 7.0 | 7.5 | 8.5 | 8.5 | 9.0 | **9.6** |
| L10 | Craft, responsive and performance | 4.0 | 7.5 | 8.0 | 9.0 | 9.5 | **9.5** |
| | **Total** | **47.5** | **80.0** | **74.0** | **86.0** | **89.5** | **≥ 96.0** |

\*Fey is scored from its last public site (§0).

**Baseline evidence and V2 pass criteria:**

- **L1 Gravity.** v1: a 50/50 split, 96px h1, chalk pill, static first frame (`landing-hero-1440`). Flip wins on a
  cinematic centred fold.
  **PASS:** (a) at 1440×900 the h1 is ≥ 140px and centred or deliberately asymmetric (not a 6/6 split); (b) the
  live iris field and the stage's first message are both visible in the first viewport; (c) one primary CTA above
  the fold, labelled "Text focal"; (d) at 390×844 the h1, the CTA and the stage's top 120px all fit in the first
  viewport.
- **L2 Atmosphere.** v1: flat `#111312`, 1.10:1 surface step, no light. Flip uses graded film; Linear uses beams.
  **PASS:** (a) one radial light source visibly emanates from the iris (centre ≥ 1.6× the canvas luminance, falling
  to the canvas at ≥ 600px radius); (b) grain is visible at 200% zoom and invisible at 100%; (c) ≥ 3 surface depths
  are distinguishable in one screenshot; (d) the stage reads as glass (blur behind, top rim visible); (e) no second
  glow colour anywhere.
- **L3 Motion.** v1: chat script plus marquee; reveals stuck at 0.72/0.3 (B2).
  **PASS:** (a) Chrome performance trace over 10s of hero idle plus scroll: ≥ 95% of frames under 16.7ms, no long
  task > 50ms after load; (b) the iris field responds to the pointer within 1 frame and settles on a spring (no
  linear tweens); (c) zero elements resting below opacity 1 in a full-page capture taken without scrolling;
  (d) the reduced-motion capture shows complete static scenes.
- **L4 Storytelling.** v1: a strong 4-scene stage (Invest, Agents, Markets, Split) and a check-in chart, but
  passive.
  **PASS:** (a) the pinned stage advances through ≥ 4 chapters on native scroll; (b) at least one moment the
  visitor *does* something: tap 👍 or `invest 100` in the stage, after which the fill and receipt animate; (c) a
  group-chat scene shows a take → priced position → a friend tails or fades; (d) every scene's lines trace to
  `CHARACTER.md` or server voice files.
- **L5 Typography.** v1: Inter Tight max 96px; four identical grey second lines read as disabled.
  **PASS:** (a) the h1 enters with a per-word mask reveal of ≤ 900ms total; (b) each h1/h2 carries exactly one serif
  italic accent word in `--focal-light`; (c) no text below 13px; (d) no two consecutive h2s use the same layout
  (left, centred, edge-bleed alternate).
- **L6 Brand system.** v1: iris as a 28px avatar plus a grey close-band monument; dots < 1.5:1.
  **PASS:** (a) the iris appears as the hero light source, the stage avatar, the typing indicator, the agent
  avatar and the footer sculpture: one system, five scales; (b) every dot visual carries real meaning (allocation,
  odds, path) and has a contrast ≥ 2.5:1; (c) the iris "focuses" (dots converge) at least once, in sync with a
  confirm.
- **L7 Trust.** v1: rail at 30% opacity, 16px grey "can't" rows, static toggle (`landing-full` crop 3).
  **PASS:** (a) an animated sequence in the Stripe "risk analysis" style: "Checking policy… venue allowlisted ✓ ·
  amount ≤ confirmed ✓ · recipient is a group member ✓ · signed by your Privy wallet" with real `policy.ts` rules;
  (b) the "focal can't" list is ≥ 20px with a clay `×` and is visually as heavy as the hero; (c) the
  pause/revoke control is interactive (spring toggle) and links to `/access`; (d) the trust band sits within the
  first 3 scroll-heights.
- **L8 Pacing.** v1: four bands with the same left-h2 + child + caption geometry.
  **PASS:** ≥ 6 bands with ≥ 5 distinct geometries (centred monument, pinned scroll chapter, triptych, split with
  sequence, full-bleed chart, sculptural footer); no two adjacent bands share a geometry; band heights vary by ≥ 30%.
- **L9 Copy.** v1: truthful, but the hero omits Telegram and groups and the lead lists 4 products in one breath.
  **PASS:** (a) the hero lead is ≤ 20 words and names "iMessage and Telegram" and "DMs and group chats";
  (b) leverage reads "1x by default, up to 20x isolated where the market allows"; (c) no claim fails §3;
  (d) illustrative data carries a dated caption.
- **L10 Craft.** v1: B2 stuck reveals; two competing pills; mobile CTA dominance.
  **PASS:** (a) Lighthouse mobile performance ≥ 90, CLS < 0.05, INP < 200ms; (b) no horizontal scroll at 360px;
  (c) clean captures at 390, 768, 1280, 1440 and 1920; (d) the WebGL field falls back to canvas2D, then to a static
  PNG, without layout shift; (e) every control has a 44px target and a visible focus ring.

### 5.2 Dashboard (`/dashboard`)

| # | Dimension | v1 | Flip† | Catalyst‡ | Fey app* | Linear / Mercury app | **V2 target** |
| --- | --- | :-: | :-: | :-: | :-: | :-: | :-: |
| D1 | Hero number and first glance | 6.0 | — | 7.0 | 9.0 | 9.0 | **9.6** |
| D2 | Data-viz craft (charts) | 3.0 | — | 8.5 | 9.5 | 8.5 | **9.7** |
| D3 | Atmosphere and materiality | 2.5 | — | 6.5 | 9.0 | 8.5 | **9.6** |
| D4 | Motion and feedback | 2.0 | — | 7.5 | 9.0 | 9.5 | **9.6** |
| D5 | Information architecture and navigation | 6.0 | — | 7.0 | 8.5 | 9.5 | **9.5** |
| D6 | Explore and discovery (beyond table walls) | 3.5 | — | 8.5 | 9.0 | 8.0 | **9.5** |
| D7 | Trade ticket and confirm UX | 6.0 | — | 8.0 | 6.0 | 8.5 | **9.7** |
| D8 | Agent presence (the AI made visible) | 4.0 | — | 9.0 | 7.0 | 8.0 | **9.7** |
| D9 | Typography and numeric legibility | 6.5 | — | 8.0 | 9.5 | 9.0 | **9.6** |
| D10 | States, responsive and polish | 4.5 | — | 7.5 | 9.0 | 9.5 | **9.5** |
| | **Total** | **44.0** | **—** | **77.5** | **85.5** | **88.0** | **≥ 96.0** |

†Flip's dashboard is behind login; not scored rather than guessed. ‡Catalyst is scored from the public widget and
strategy demos on its landing; the app is waitlisted.

**Baseline evidence and V2 pass criteria:**

- **D1 Hero number.** v1: `$3,674.85` with dimmed cents, boxed, over a flat ridge (`dash-home-1440`).
  **PASS:** (a) balance ≥ 72px in tabular sans with cents at 50% ink; (b) it rolls digit by digit on load
  (≤ 700ms); (c) scrubbing the chart updates the number and the delta live; (d) 1D/1W/1M/ALL toggles morph the
  path (≤ 400ms); (e) the hero band is full-bleed with the iris-lit atmosphere *behind* it, as Jupiter Mobile does.
- **D2 Charts.** v1: white closed outlines everywhere (B1); a closed polygon on the asset chart.
  **PASS:** (a) zero closed outline strokes on any sparkline or area chart; (b) the line is coloured gain/loss with
  a gradient area fading to 0; (c) a crosshair with a tooltip (price, time, Δ) on hover and touch-drag; (d) focal
  events plotted as iris-dot markers (fill, check-in, settlement) with hover cards; (e) the Y axis has ≤ 4 ticks
  and never overlaps the line.
- **D3 Atmosphere.** v1: flat charcoal, every panel the same weight.
  **PASS:** the §4 surface ramp is visible (≥ 3 depths in one capture); the ticket and toasts are glass; ambient
  light is concentrated in the hero band only; the sidebar fills the full height in any capture (fixes B3).
- **D4 Motion.** v1: none.
  **PASS:** (a) live prices tick-flash (gain/loss tint fading over 600ms); (b) rows lift 2px with a spring on
  hover; (c) route and tab changes use shared-element morphs (Explore row → Asset header); (d) a completed order
  plays a ≤ 1.2s settlement moment (the iris converges, a receipt prints, a Dynamic-Island toast appears);
  (e) the reduced-motion path is static.
- **D5 IA.** v1: a clear sidebar with counts, but no search or command layer.
  **PASS:** (a) ⌘K palette: jump to any asset, agent or position, or type a belief to start Build; (b) the sidebar
  shows the signer state (dot plus "focal can sign") and buying power permanently; (c) breadcrumb and back
  preserve scroll.
- **D6 Explore.** v1: 4 tiles plus a 20+ row wall, events duplicated (B5).
  **PASS:** (a) top fold: a "Movers" card rail (Delta pattern) and a market heat grid sized by move; (b) category
  lenses (Stocks · Crypto · Commodities & FX · Events) switch with a layout morph; (c) events appear once, as odds
  dot-grid cards; (d) the table, when shown, is ≤ 12 rows before "Show all", with hover expansion showing the
  ticket preview; (e) at least one non-tabular visualisation above the first table row.
- **D7 Ticket.** v1: good bones (Buy/Short, segmented 1x–10x, amount chips, Exposure / Max loss).
  **PASS:** (a) leverage is a detented slider (1x default, detents up to the market's real max) with live readback
  of Exposure, Max loss and Liquidation price; (b) the readback line reads "$20 · 5x isolated · max loss $20";
  (c) the confirm is press-and-hold (600ms ring fill) or an explicit confirm step, never a single accidental click;
  (d) the post-confirm receipt links Solscan; (e) the ticket never leaves 400px of dead space under it (sticky,
  with a "position" and "agent" stack below).
- **D8 Agents.** v1: text rows with a "Live" pill.
  **PASS:** (a) each agent has an animated iris avatar that breathes while watching; (b) it shows "last checked 2m
  ago · next check 3m" and a 1-line trace of what it looked at (Catalyst pattern); (c) a history of the texts it
  actually sent, each with the chart moment it fired on; (d) a "Text focal to add an agent" path, with no
  autonomous-trading copy.
- **D9 Typography.** v1: 48px mono price and balance; mono wraps in Market details.
  **PASS:** large figures in tabular sans; mono only ≤ 16px; no mono string wraps mid-phrase; the label/value
  hierarchy holds at 13/15/20/32/72px.
- **D10 States.** v1: dead space, sidebar cut, no mobile evidence.
  **PASS:** (a) designed empty states with real next actions (Solflare pattern: "Add money", "Text focal a belief",
  "Build here"); (b) skeletons shaped like the final content (no spinners); (c) at 390px the sidebar becomes a
  5-item bottom bar and the ticket becomes a bottom sheet; (d) no capture shows > 160px of unintentional empty
  space.

---

## 6. Critic protocol (how scores are verified)

1. Capture `/`, `/dashboard`, `/dashboard/explore` and one asset page at 390×844, 768×1024, 1280×800, 1440×900 and
   1920×1080, both **viewport captures after a real scroll** and **full-page captures without scrolling** (the
   second catches B2-class bugs).
2. Record a 10s screen capture of the landing fold and of a dashboard order. Extract frames at 0, 300, 900 and
   2000ms and check that choreography matches the spec.
3. Run a Chrome performance trace for frame timing (L3, D4) and Lighthouse mobile (L10).
4. Capture each page with `prefers-reduced-motion: reduce`.
5. Score each dimension against its PASS list. **Any failed check caps that dimension at 9.0.** Any §3 truth
   violation caps L9 at 5.0 and blocks the merge.
6. Re-score against Flip and Catalyst side by side on the same monitor. V2 must win on every dimension.

---

## 7. Top 12 high-impact upgrades

### Landing (6)

**1. "Aperture" hero: a living iris as the only light in the room.** Replace the 50/50 split with a centred
composition. Behind it, a full-bleed WebGL field of about 6,000 phyllotaxis dots, dense at the core and scattering
outward, softly lit sage, drifting slowly and leaning toward the pointer on a spring. Over it sits the h1 at
168px: "One contact for *all your money*." (italic serif accent). The glass chat stage rises out of the field's
lower third, as Flip's phone does, but it is focal's own object. When the stage's `invest 100` lands, the field
**converges into focus** for 600ms: the brand idea, made physical. *Beats Flip's stock film with an owned,
interactive optical environment (L1, L2, L6).*

**2. Kinetic, truthful headline rig.** The h1 enters by per-word mask reveal. The lead's noun rolls like an
odometer in sync with the stage scene: "portfolios → perps → live odds → group tabs". Tool: Motion `layout` plus a
CSS mask. One italic serif accent word per headline, in `--focal-light`. *(L5)*

**3. "Chat to chain" pinned scroll chapter.** The stage pins while four chapters scroll by on native scroll:
**Belief → Portfolio · Your analyst texts first · The group calls it · Settle the tab.** At each confirm, a
stream of sage dots travels from the 👍 bubble to a receipt that prints out (paper-tear edge, mono hash, "verify on
Solscan →"). In the group chapter, a take becomes a priced card, one friend taps `invest 20`, another fades:
*the thing Flip cannot show.* The visitor can tap 👍 themselves to trigger the fill. *(L4, L3)*

**4. Venue triptych as live instruments.** Three glass cards with spring tilt (≤ 6°, beUI style):
- **Own it:** a Jupiter spot horizon you can scrub
- **Back a direction:** a Wave-Slider leverage control from 1x to 20x that shows exposure growing while
  **max loss stays fixed at your collateral**, with the honest caption "isolated · per-market caps"
- **Call the event:** a 10×10 odds grid that fills to 62¢ as you hover

Each card scale-morphs open on click (Peaks pattern from 60fps.design). Captioned "Example data · 7 Dec 2026".
*(L4, L6, L9)*

**5. The Vault: confirm-only as theatre.** A split band. Left, a Stripe-style live check that runs on scroll-in:
"venue allowlisted ✓ · amount ≤ what you typed ✓ · recipient is in this group ✓ · signed by *your* Privy wallet ✓",
each line backed by a real `policy.ts` / `sign.ts` rule. Right, the "focal can't" list at 24px with clay `×`, plus a
real spring toggle "focal can sign" that pauses the whole page's animations when switched off (a tactile demo of
revoke), linking to `/access`. *(L7: turns v1's weakest band into its strongest.)*

**6. Sculptural footer and "focal light" CTA.** The close band ends on a monumental "focal" wordmark built from
the iris dot grid (about 1,400px wide at 1440, bleeding off both edges). Its dots part around the cursor. Above
it, the one magnetic "Text focal" pill (gradient, inner highlight, soft sage glow, 6px magnetic pull). Footer
columns: Product · Account · Trust (with the Privy and confirm-only facts stated once) · the disclaimer. *(L6, L8,
L10)*

### Dashboard (6)

**7. Chart system rebuilt (fixes B1 first).**
- Delete the global SVG rule.
- `PriceAreaChart` gains a gain/loss line with a gradient area, a crosshair with a tooltip, live scrub that
  rewrites the hero number, and a path morph across 1D–ALL.
- focal's own events (fill, agent check-in, settlement) sit on the line as iris dots with hover cards.
- Sparklines become coloured line-plus-fade, never outlines.
- Asset charts get a Robinhood-Legend-style readout row.

*(D2: the single largest score jump, 3.0 → 9.7.)*

**8. Atmospheric portfolio hero.** A full-bleed hero band. Behind the balance, a soft iris glow (Jupiter Mobile's
starfield idea, in focal's own system) whose tint leans sage on an up day and warm clay on a down day, at ≤ 6%
intensity. Balance at 80px tabular sans with a digit-roll on load and live ticks. The unlabelled bar (B6) becomes
a labelled allocation dot bar (Spot · Perps · Predictions · Cash). *(D1, D3, D4)*

**9. Agents as living presence.** An "Agents" rail on Home and a full page:
- each agent is a breathing iris avatar with "watching NVDA · last checked 2m ago · next 3m"
- a one-line research trace ("Read NVDA earnings calendar → compared to entry $178.40 → no alert"), as Catalyst
  does
- a timeline of the texts it actually sent, each pinned to its chart moment

A Dynamic-Island toast slides in when an agent fires. *(D8, 4.0 → 9.7: makes "24/7 analyst" visible, not
claimed.)*

**10. Explore as a discovery surface.**
- A top "Movers" card rail (Delta *Price Highlights* pattern): big tinted percent, mini area chart, logo.
- A heat grid of all markets sized by absolute move and coloured by direction.
- Lens tabs that layout-morph.
- Events appear **once**, as odds dot-grid cards with Yes/No pills.
- The table drops to ≤ 12 rows with hover-expand quick trade.

*(D6, fixes B5)*

**11. Tactile trade ticket.**
- Leverage becomes a detented slider (1x default; detents up to the market's real cap; the header states "up to
  10x on this market"). This fixes B4.
- One line reads back live: "$20 · 5x isolated · exposure $100 · max loss $20 · liq price $…" (values from the live market).
- Press-and-hold confirm (600ms ring).
- On success the iris converges, a receipt prints with a Solscan link, and the position card springs into "Your
  position".
- The ticket column fills its height with Position + Agents watching (no dead space).

*(D7, D4)*

**12. ⌘K and Build theatre.** A Linear-style command palette over everything ("NVDA", "agents", "fold
NVDA + SOL + JUP", or a full belief). Typing a belief opens Build: holdings fly into a glass card one by one
(equal weights counting up), the 30-dot allocation bar fills, excluded names strike through with their reason, and
the "min $15" readback lands, mirroring the iMessage card exactly. That gives the chat and the dashboard one visual
language. *(D5, D8, L4 cohesion)*

---

## 8. Score projection

| Page | v1 | Best benchmark | V2 target | Biggest lifts |
| --- | :-: | :-: | :-: | --- |
| Landing | **47.5** | Linear/Mercury 89.5 · Fey 86 · Flip 80 · Catalyst 74 | **≥ 96** | L2 +7.1 (atmosphere), L3 +6.1 (motion), L8 +5.5 (pacing) |
| Dashboard | **44.0** | Linear/Mercury 88 · Fey 85.5 · Catalyst 77.5 | **≥ 96** | D4 +7.6 (motion), D3 +7.1 (atmosphere), D2 +6.7 (charts) |

**Order of work:** B1–B6 bug fixes → §4 tokens (atmosphere, surfaces, CTA, type, motion, reveal and SVG rules) →
upgrades 1, 7 and 8 (the first impressions) → 3, 5 and 9 (the differentiators) → 2, 4, 6, 10, 11 and 12 → critic
pass (§6). Any dimension under 9.5 blocks the merge.

---

## 9. Final V2 verification scorecard (post-Iteration 2)

7 Dec 2026. An independent critic reviewed 8 final captures (`final/landing-hero-1440`, `landing-full-1440`,
`landing-mobile-390`, `dash-home-1440`, `dash-explore-1440`, `dash-agents-1440`, `dash-asset-1440`,
`dash-mobile-390`) side by side with the baseline captures and `ref-fliptexts` / `ref-catalyst`. Tall captures were
cropped and read at full resolution. The critic also read `web/src/landing.css` and `Dashboard.tsx` and sampled
pixels for contrast. No `web/` code was changed.

**Scope limit.** All the evidence is still frames. No frame captures, performance trace, Lighthouse run,
reduced-motion capture, or 768/1280/1920 capture was supplied (§6 steps 1–4). Checks that need those are marked
**unverified**. Under §6.5 an unverified check cannot count as a pass, so it caps its dimension at 9.0, exactly as a
failed check does.

### 9.1 Bug resolutions (B1–B6)

| # | Verdict | Screenshot evidence |
| --- | :-: | --- |
| B1 SVG outlines | **PASS** | `dash-home`/`dash-explore`: every sparkline is a coloured line with a fade, and TSLA is clay. `dash-asset`: a gradient area with no vertical drop at Dec 6 and no closed baseline. The global `svg path, svg circle` rule is gone from `styles.css` |
| B2 Stuck reveals | **PASS** | `landing-full` (taken without scrolling): "Every dollar approved by *you.*", all 4 policy rows, the receipt and the close-band "Text focal" pill are at full ink. `[data-lift]` now animates transform only (`landing.css:42–46`) |
| B3 Sidebar cut | **PASS** | The sidebar rule runs the full height of `dash-home` (1670px), `dash-explore` (2174px) and `dash-asset` (1130px) |
| B4 Leverage | **PASS** | Landing perps card: "1x by default, up to 20x isolated where the market allows (stocks up to 10x)". Asset ticket: "Up to 10x on this market", with detents stopping at 10x. Explore footnote: leverage cap per asset class, from data (`Dashboard.tsx:1414`) |
| B5 Events twice | **PASS** | The Explore table holds 11 price rows (NVDA→SPY) and no events. Events appear once, as 4 odds dot-grid cards |
| B6 Unlabelled bar | **PASS** | `dash-home` y≈500: the bar is labelled "● Invested 58% · ● Cash 42%" |

### 9.2 Truth guardrails (§3): **PASS**, with one open item

- **No banned content anywhere:** no user counts, AUM, raised amounts, testimonials, partner logos, App Store badge,
  autonomous trading or advice language. Contrast Flip's "$68.3M in Connected Balances" and "$1.4M raised".
- **Hero lead** (17 words) names iMessage **and** Telegram, DMs **and** group chats.
- **Illustrative data is dated:** "Example data · 7 Dec 2026" on the check-in chart and the venue triptych, and
  "Illustrative figures on this page" in the footer.
- **Leverage:** the copy matches `config.ts:11` and `perp.ts:10–12`.
- **Open item before launch (doc, not visual):** `docs/VISION.md:42` and `:276` still say focal has "no … background
  research nudges", but the site sells analysts that "text you first". Update VISION, as §3 already flagged.
- **Watch item (mock data only):** the agent descriptions in `web/mock/dashboard.ts:163,189` mention "options flow"
  and "ETF inflow". The server's analysts read price and news only (`server/src/agents/evaluate.ts:70`). Use sources
  focal actually reads in demo copy.

### 9.3 Landing (`/`)

| # | Dimension | v1 | Flip | Catalyst | Linear / Mercury | **V2 final** | Evidence (one line) |
| --- | --- | :-: | :-: | :-: | :-: | :-: | --- |
| L1 | Gravity and hook | 5.0 | 9.0 | 7.0 | 9.0 | **9.0** | Centred serif-accent h1, glossy pill and stage's first message all above the fold; mobile passes. **Fails (a):** the h1 resolves to ≈112px at 1440×900 (`min(9.8vw, 12.4vh)`), against the ≥140px target |
| L2 | Atmosphere and depth | 2.5 | 9.5 | 7.5 | 9.0 | **9.2** | Hero glow centre is ≈4× the canvas luminance; dot starfield; glass stage; ≥3 depths; one glow colour. The light sits behind the copy, not an iris, and grain is unverified |
| L3 | Motion and 60fps | 3.5 | 8.0 | 8.0 | 9.0 | **9.0** | (c) passes: nothing rests below opacity 1 in the unscrolled full capture. Perf trace, pointer spring and reduced motion: **unverified** |
| L4 | Product storytelling | 6.0 | 8.0 | 8.5 | 8.5 | **9.0** | "invest 100 · your move · tap to confirm" composer, check-in chart with event pins, printed receipt. **Not evidenced:** pinned 4-chapter scroll (a) and the group-call scene (c), which shows only as a tab label |
| L5 | Typography | 5.5 | 8.0 | 7.0 | 9.5 | **9.3** | Exactly one serif accent per headline (*all your money* / *first* / *live odds* / *you* / *focus*); h2 layouts alternate left, centre, left, centre; second lines at 76% ink. Word-mask reveal unverified |
| L6 | Iris and dot system | 4.5 | 8.0 | 7.0 | 9.0 | **9.0** | The iris appears at 5 scales (nav, stage avatar, agent avatar, close monument, dot-wordmark footer) and every dot carries meaning. **Fails (b):** footer wordmark dots peak at 2.43:1 (<2.5) |
| L7 | Trust made tangible | 5.5 | 6.0 | 5.0 | 8.0 | **9.0** | Strongest band on the page: 4-of-4 policy check with Replay, a thermal receipt with Solscan, 24px "can't" list with clay ×, spring toggle plus "Manage in Access →". **Fails (d):** the Vault starts ≈4.4 viewports down, not within 3 |
| L8 | Pacing and variety | 4.0 | 8.5 | 7.5 | 9.0 | **8.8** | 8 bands, including a monument hero, full-bleed chart, iris close and sculptural footer. **Fails:** the pillar triptych sits directly above the venue triptych, there is no pinned chapter, and two inter-band voids run ≈250–300px |
| L9 | Copy and truth | 7.0 | 7.5 | 8.5 | 9.0 | **9.6** | 17-word lead, honest leverage line, dated captions, one CTA label site-wide, no §3 failure |
| L10 | Craft and responsive | 4.0 | 7.5 | 8.0 | 9.5 | **8.8** | 390px capture is clean (h1, CTA and stage top in the first viewport). Lighthouse, CLS, INP and the 768/1280/1920 captures are **unverified**. ≈130px of empty glass under the hero card |
| | **Total** | **47.5** | **80.0** | **74.0** | **89.5** | **90.7** | Beats every benchmark on total; misses the ≥95 target. Loses to Flip on L2 (9.2 vs 9.5) |

### 9.4 Dashboard (`/dashboard`)

| # | Dimension | v1 | Flip† | Catalyst | Linear / Mercury | **V2 final** | Evidence (one line) |
| --- | --- | :-: | :-: | :-: | :-: | :-: | --- |
| D1 | Hero number | 6.0 | — | 7.0 | 9.0 | **9.0** | ≈80px tabular sans `$3,674` with dimmed superscript `.85` and a P&L chip. **Fails:** no 1D–ALL toggle on Home (d), and the hero is a framed card, not a full-bleed lit band (e). Roll and scrub unverified |
| D2 | Charts | 3.0 | — | 8.5 | 8.5 | **9.3** | No outlines anywhere; gain/loss lines over dotted gradient fades; event dots on both charts; asset Y axis has 2 ticks clear of the line. Crosshair unverified |
| D3 | Atmosphere and material | 2.5 | — | 6.5 | 8.5 | **9.2** | 4 depths visible (canvas, sidebar, card, stat tile); glass ticket; full-height sidebar. Hero glow is faint, so the page still reads mostly flat charcoal |
| D4 | Motion and feedback | 2.0 | — | 7.5 | 9.5 | **9.0** | Tick flash, row lift, shared-element morph and settlement moment: all **unverified**, since no frames were captured |
| D5 | IA and navigation | 6.0 | — | 7.0 | 9.5 | **9.0** | ⌘K search in the sidebar, counts, "Back to Explore", wallet chip. **Fails (b):** no "focal can sign" state and no permanent buying power in the sidebar |
| D6 | Explore and discovery | 3.5 | — | 8.5 | 8.0 | **9.2** | Movers rail with tinted % and sparklines, breadth meter "10 up · 1 down", lens tabs, events once as odds cards, 11-row table. A breadth meter is not a heat grid sized by move (a) |
| D7 | Ticket and confirm | 6.0 | — | 8.0 | 8.5 | **9.0** | Detented 1x–10x slider, "Up to 10x on this market", Exposure and Max loss isolated, position, receipt and Solscan, agent stack below (no dead space). **Fails (b):** no liquidation price and no one-line readback. Hold-to-confirm unverified |
| D8 | Agent presence | 4.0 | — | 9.0 | 8.0 | **9.1** | Iris avatars, "Checked 5m ago", "Last text · 2h ago · 'NVDA up 12%…'", trigger progress bar, a "Make focal your…" add path. **Missing:** a "next check" time, a one-line research trace, and a sent-text history tied to chart moments |
| D9 | Numeric typography | 6.5 | — | 8.0 | 9.0 | **9.5** | Large figures in sans, mono ≤16px only, Market details no longer wraps mono; clear 13/15/20/32/80 ladder |
| D10 | States and responsive | 4.5 | — | 7.5 | 9.5 | **8.8** | 390px: bottom bar and a 2×2 stat grid. **Fails (d):** `dash-agents` leaves ≈295px empty under the cards. The bottom bar has 6 items (spec: 5); empty states and skeletons not evidenced |
| | **Total** | **44.0** | **—** | **77.5** | **88.0** | **91.1** | Beats every benchmark on total; misses the ≥95 target |

†Flip's dashboard is behind login (§5.2).

### 9.5 Verdict

**V2 is a decisive upgrade and now out-scores every benchmark on total, but it does not meet the merge bar of
≥ 9.5 on every dimension and ≥ 95 per page.**

| Page | v1 | V2 final | Change | Best benchmark |
| --- | :-: | :-: | :-: | :-: |
| Landing | 47.5 | **90.7** | +43.2 | Linear/Mercury 89.5 |
| Dashboard | 44.0 | **91.1** | +47.1 | Linear/Mercury 88.0 |

All six bugs are fixed and the truth guardrails hold. No dimension reaches 9.5 except L9 and D9. Every other
dimension sits at 8.8–9.3 because a check either fails or is unverified. Fixing the blockers below and supplying the
§6 motion and performance evidence is the path to ≥ 95.

### 9.6 Blockers to 9.5 (in order of score impact)

1. **Supply the §6 evidence.** Frame captures (hero, scroll, an order), a Chrome trace, Lighthouse mobile, a
   reduced-motion capture, and 768/1280/1920 captures. This alone settles L3, L10 and D4, and the unverified half of
   L4, L5, D1, D2, D7 and D8.
2. **L1:** let the h1 reach ≥140px at 1440×900, or record a deliberate rubric amendment. The current
   `12.4vh` term holds it at ≈112px to keep the stage above the fold.
3. **L7:** move the Vault up to within 3 viewports, for example directly after the check-in band.
4. **L8:** separate the two triptychs and close the ≈250–300px voids between bands.
5. **L6:** raise the footer wordmark dots to ≥2.5:1.
6. **D1 / D7:** add a 1D–ALL range toggle on the Home hero, and show the liquidation price plus a one-line readback
   in the ticket.
7. **D5 / D8 / D10:** add the signer state and buying power to the sidebar, plus a "next check" time and research
   trace per agent. Fill or trim the empty space under the Agents cards.

### 9.7 Nitpicks and optional enhancements (not blockers)

- "Fed cuts in december" is lowercase in Home holdings, carried over from v1.
- Agent names truncate ("NVDA earnings & momentum anal…"). Wrap to 2 lines or shorten the names.
- The Agents subhead says "Texts you in iMessage". Add "· Telegram" to match the hero.
- `dash-mobile` bottom-bar count badges crowd their icons. Offset them 2px.
- The asset page "Market details" grid leaves an empty third cell in row 2.
- The footer wordmark is cropped at the page bottom and does not bleed off both edges as upgrade 6 describes.
- Second lines at 76% ink ("One wallet.", "Never a cent more.") still read faintly grey next to the accent line.
  Consider 84%.
- Optional: run the policy-check "Replay" automatically the first time the Vault scrolls into view, and let the
  close-band iris converge on the hero `invest 100` confirm (L6 (c)).
