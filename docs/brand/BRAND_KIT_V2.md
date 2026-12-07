# focal brand kit v2: Optical Obsidian

Written 7 Dec 2026 as the build blueprint for the landing (`/`) and the dashboard (`/dashboard/*`). Two engineers build
from this file in parallel. Where it disagrees with [BRAND_KIT.md](BRAND_KIT.md) (v1), **this file wins** on colour,
type, material, motion and graphics. v1 still governs the mark's geometry (§2), voice (§7), the chat footprint (§6),
the asset inventory (§9) and honesty (§10). Behaviour still comes from [VISION.md](../VISION.md) and
[CHARACTER.md](../CHARACTER.md).

**Who it's for.** v1 named them and they haven't changed. A friend arriving from a group chat needs "what is this, is my
money safe, how do I text it" in five seconds on an iPhone. A member with a portfolio wants their number, their
positions and their receipts with no marketing in the way. The landing is for the first. The dashboard is for the second.

**What's wrong today** (baseline screenshots, 1440 wide):
- The pages are flat charcoal (`#111312`) with hairlines and no depth, so they read as a wireframe.
- The hero is a 50/50 split: a grey headline on the left and a flat chat box on the right.
- Every band uses the same left-aligned head followed by three hairline columns.
- The dashboard's charts are broken: `PriceAreaChart` and `Sparkline` draw white closed polygons. A global SVG rule
  causes this (§8.1).
- All money is in JetBrains Mono, even at 64px, which looks like a terminal.

**What v2 does.** The calm stays, and the world gets a physical depth. The page becomes a deep obsidian void lit
through a lens, and the cards become sculpted dark glass with a specular rim. Light only ever means *focus* or *money*.

---

## 0. Build rules (read before writing code)

### 0.1 Who builds what (file ownership; never edit the other builder's files)

| Builder A: brand system + landing | Builder B: dashboard |
| --- | --- |
| `web/index.html` | `web/src/sheet.css` |
| `web/src/tokens.css` (new; written verbatim from §2) | `web/src/screens/Dashboard.tsx` |
| `web/src/styles.css` (incl. the §8.1 SVG fix) | `web/src/components/MarketChart.tsx` |
| `web/src/landing.css`, `web/src/screens/Landing.tsx` | `web/src/components/CommandPalette.tsx` (new) |
| `web/src/components/{brand.css,SiteNav.tsx,BrandFooter.tsx}` | `web/src/components/PortfolioBuild.tsx`, `portfolio.css` |
| `web/src/components/{ChatStage.tsx,stage.css,FocalIris.tsx,dots.css,Dots.tsx}` | `web/src/components/{Segmented.tsx,PayoffScrubber.tsx,ConvictionTicket.tsx}` |
| `web/src/components/HorizonChart.tsx` (adds `trace`, §6.2) | `web/src/screens/AddFunds.tsx` (only the `ico` class, §8.1) |
| `web/src/components/ApertureField.tsx` (new, §6.1) | |
| `web/src/lib/spotlight.ts` (new, §5.4) | |
| `web/src/screens/{Setup.tsx,…}`, `WalletImportSheet.tsx` (only the `ico` class, §8.1) | |
| `web/test/landing.test.tsx` (only the one edit in §9.4) | `web/test/dashboard.test.tsx`: **no edits** |

Builder A lands `tokens.css`, `lib/spotlight.ts`, the font link, the SVG fix (§8.1) and the shared classes in
`styles.css` (`.glass*` §4.1, `.btn-*` §4.2, `.ico` §8.1, `.num-display` §3) **first, as one commit**, before anything
else, because B depends on them. Until that commit exists, B codes against the exact text in §2 and §5.4.

### 0.2 Hard constraints

1. **Product truth.**
   - No invented stats, testimonials, logos of partners, user counts or unbuilt features.
   - Every landing figure is an illustrative example and stays covered by the footer's one disclaimer.
   - Every dashboard figure comes from the API, or the page shows an empty or offline state.
2. **Tests stay green.** §9 lists every locked string, role, name and class. Exactly one test line changes (§9.4).
3. **No new runtime dependencies.** No Three.js, GSAP, Framer Motion or Lottie: React, CSS and one hand-written
   2D canvas only. Total new landing JS stays **≤ 25 KB gzipped**, and `ApertureField` stays **≤ 6 KB minified**.
4. **Reduced motion is a first-class state.** Every animation below says what happens under
   `prefers-reduced-motion: reduce`. The default fallback is a single 120 ms opacity cross-fade.
5. **No betting words.** Neither page may say fold, fade, bet, "calling it" or "group call". The dashboard also may
   not show the capitalised words `Call`, `Fold`, `Fade`, `Waiting`, `Friends` or "hit rate" (tests enforce this).
6. **Light means something.**
   - Glow, ambient colour and specular light appear only in these places:
     - the primary action
     - the active or focused element
     - the iris environment
     - a money surface, tinted by that money's sign
   - Light never sits behind body text at reading size.
   - Light never goes on the mark's dots: the mark stays pure geometry, and the light lives *around* it.

---

## 1. Direction: "Optical Obsidian"

focal is a lens. Scattered convictions from a group chat pass through it and come out sharp. The site *is* that lens: a
black, slightly green void, dark glass optics, and one emerald aperture of light where attention should land.

**Five rules that keep it from becoming neon slop:**

1. **One light source per view.** Each band has a single aperture: a soft emerald and sage field, low and off-centre.
   There are no rainbow meshes and no purple. The only hue besides green is one cool teal at ≤ 8% alpha, used to give
   the green depth.
2. **Glass is engineered, not frosted.** A glass plane gets:
   - a 1px top specular rim (brighter at the top edge, fading by 40% down)
   - a hairline body border
   - a deep, soft shadow
   - a barely-there gradient fill

   Real backdrop blur is used only on floating chrome (§4.1).
3. **Contrast is optical.** Ink is near-white (17.5:1). Secondary copy is a real grey (8.4:1), not a mush tint. The
   primary button is the brightest object on the page.
4. **Type does the drama.** Headlines are big and tight, with an editorial serif italic on the quiet half.
   Decoration doesn't carry it.
5. **Motion is physical.**
   - Things arrive on an exponential ease-out or a lightly damped spring (≤ 4% overshoot).
   - Pointers move light, not layout.
   - Nothing loops forever on screen except the ticker and the aperture field, and both pause off-screen.

The retired name "Night Graphite" goes. The palette below is **Optical Obsidian**.

---

## 2. Tokens: `web/src/tokens.css` (verbatim)

`main.tsx` imports `tokens.css` before every other stylesheet. The old token names (`--bg`, `--surface`, `--ink`,
`--ink-2`, `--line`, `--gain`, `--loss`, `--action`, `--on-action`, `--focus`, …) stay as **aliases** that point at the
new values. That way `/setup`, `/access`, `/r/:id`, `/g/:id`, `/t/:id` and `/pay/:id` pick up the new world with no
rewrites. Remove the old `:root` token block from `styles.css`, apart from the layout tokens (`--wrap`, `--pad`,
`--gutter`, `--bar`), which move here unchanged.

```css
/* Optical Obsidian: docs/brand/BRAND_KIT_V2.md §2. Dark only. */
:root {
  /* Void and planes */
  --void: #060807;            /* page */
  --void-2: #0a0d0b;          /* alternate band */
  --panel: #101412;           /* opaque card fill (fallback for glass) */
  --panel-2: #161b18;         /* raised: popovers, active rows, ticket */
  --panel-3: #1d231f;         /* pressed / selected segment */

  /* Glass: fills are gradients so a plane catches light at its top */
  --glass: linear-gradient(180deg, rgba(26, 32, 28, 0.72) 0%, rgba(14, 18, 16, 0.66) 100%);
  --glass-strong: linear-gradient(180deg, rgba(32, 39, 34, 0.86) 0%, rgba(18, 23, 20, 0.84) 100%);
  --glass-blur: blur(20px) saturate(150%);

  /* Edges */
  --hairline: rgba(226, 240, 220, 0.07);       /* separators */
  --edge: rgba(226, 240, 220, 0.10);           /* card borders */
  --edge-strong: rgba(226, 240, 220, 0.16);    /* hover / focus-within borders */
  --rim: linear-gradient(180deg, rgba(240, 250, 232, 0.22), rgba(240, 250, 232, 0.04) 40%, rgba(240, 250, 232, 0) 70%);
  --rim-inset: inset 0 1px 0 rgba(240, 250, 232, 0.08);

  /* Ink (WCAG on --void · --panel · --panel-2) */
  --ink: #eef0e8;      /* 17.5 · 16.2 · 15.2 */
  --ink-2: #a4aa9f;    /* 8.4 · 7.8 · 7.3 */
  --ink-3: #7f877c;    /* 5.4 · 5.0 · 4.7: meta and axis labels only, never body copy */

  /* Light */
  --lumen: #d5f0bf;                          /* primary action + focus: 16.3 on void */
  --lumen-hi: #e6f8d6;                       /* primary hover */
  --on-lumen: #071009;                       /* 15.7 on --lumen */
  --lumen-glow: rgba(190, 236, 160, 0.32);
  --lumen-haze: rgba(150, 220, 150, 0.10);
  --teal-haze: rgba(90, 190, 190, 0.07);     /* the one cool accent, depth only */

  /* Money: colour only ever means money */
  --gain: #5edb9b;     /* emerald: 11.6 · 10.7 · 10.0 */
  --loss: #ff8f73;     /* coral: 9.0 · 8.3 · 7.8 */
  --gain-wash: rgba(94, 219, 155, 0.12);
  --loss-wash: rgba(255, 143, 115, 0.12);
  --gain-glow: rgba(94, 219, 155, 0.28);
  --loss-glow: rgba(255, 143, 115, 0.26);
  /* Status, never money: paused, needs attention */
  --amber: #f2b66d;    /* 11.2 on void */

  /* Depth */
  --shadow-1: 0 1px 0 rgba(0, 0, 0, 0.4), 0 8px 24px -12px rgba(0, 0, 0, 0.7);
  --shadow-2: 0 2px 0 rgba(0, 0, 0, 0.35), 0 24px 60px -20px rgba(0, 0, 0, 0.85), 0 60px 120px -40px rgba(0, 0, 0, 0.6);
  --shadow-float: 0 30px 80px -24px rgba(0, 0, 0, 0.9), 0 0 0 1px rgba(226, 240, 220, 0.06);
  --glow-lumen: 0 0 0 1px rgba(213, 240, 191, 0.5), 0 8px 28px -6px var(--lumen-glow), inset 0 1px 0 rgba(255, 255, 255, 0.55);

  /* Radii */
  --r-xs: 8px;     /* chips, tags */
  --r-sm: 12px;    /* inputs, rows, segmented thumbs */
  --r-md: 18px;    /* cards */
  --r-lg: 26px;    /* hero cards, bento tiles, ticket */
  --r-xl: 36px;    /* stage, phone glass */
  --r-pill: 999px;

  /* Type */
  --font-ui: "Inter Tight", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  --font-display: var(--font-ui);
  --font-serif: "Instrument Serif", "Iowan Old Style", Georgia, serif;
  --font-num: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;

  /* Motion */
  --ease: cubic-bezier(0.22, 1, 0.36, 1);         /* settle (v1, kept) */
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);      /* exponential arrive */
  --ease-in: cubic-bezier(0.4, 0, 1, 1);          /* leave */
  --spring: linear(0, 0.0545, 0.1819, 0.3398, 0.5, 0.6455, 0.7676, 0.8636, 0.9344, 0.9831, 1.0138, 1.0306, 1.0376, 1.0379, 1.0343, 1.0288, 1.0226, 1.0166, 1.0114, 1.0071, 1.0039, 1.0016, 1, 0.9991, 0.9987, 0.9985, 0.9986, 0.9988, 1); /* ζ 0.72, 3.8% overshoot */
  --t-tap: 140ms;
  --t-move: 220ms;
  --t-enter: 420ms;
  --t-reveal: 900ms;
  --t-spring: 620ms;   /* pair with --spring */

  /* Layout (moved from styles.css, unchanged) */
  --wrap: 1280px;
  --pad: clamp(16px, 4vw, 48px);
  --gutter: 20px;
  --bar: calc(120px + env(safe-area-inset-bottom));

  /* v1 aliases: every older page restyles through these */
  --bg: var(--void);
  --surface: var(--panel);
  --stage: var(--panel-2);
  --raised: var(--panel-2);
  --stage-edge: var(--rim-inset);
  --lift: var(--shadow-2);
  --line: var(--hairline);
  --line-strong: var(--edge-strong);
  --press: rgba(226, 240, 220, 0.06);
  --action: var(--lumen);
  --action-press: var(--lumen-hi);
  --on-action: var(--on-lumen);
  --focus: var(--lumen);
  --fast: var(--t-tap);
  --slow: var(--t-move);

  color-scheme: dark;
  accent-color: var(--lumen);
  caret-color: var(--lumen);
}
/* Browsers without linear(): the spring degrades to the exponential arrive. */
@supports not (transition-timing-function: linear(0, 1)) {
  :root { --spring: var(--ease-out); }
}
```

`index.html`:
- `<meta name="theme-color" content="#060807">`
- font link (replaces the current one):
  `https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500&display=swap`

Add a 1.5% film grain to stop large dark gradients from banding. It's one static layer in `styles.css`:
`body::before { content:""; position:fixed; inset:0; z-index:0; pointer-events:none; opacity:.035; background:url("data:image/svg+xml,…feTurbulence baseFrequency='.9' numOctaves='2'…") }`.
Page roots get `position:relative; z-index:1`. The grain never animates.

---

## 3. Typography

There are three families, each with one job:
- **Inter Tight** for all display, UI and large figures. It keeps the wordmark's family.
- **Instrument Serif** *italic* for the quiet half of a display headline only.
- **JetBrains Mono** for dense tabular figures, addresses and hashes.

| Role | Family | Size / line | Wt | Tracking | Notes |
| --- | --- | --- | --- | --- | --- |
| Hero display | Inter Tight | `clamp(3.5rem, 8.4vw, 7.75rem)` / 0.92 | 600 | −0.05em | Centred. Max 2 lines at 1440. |
| Hero serif half | Instrument Serif *italic* | same size, ×1.06 optical | 400 | −0.02em | `.lp-quiet` inside display heads; ink gradient (§4.5). |
| Band display (h2) | Inter Tight | `clamp(2.5rem, 5vw, 4.5rem)` / 0.98 | 600 | −0.045em | Serif-italic quiet half on its own line. |
| Card title (h3) | Inter Tight | `clamp(1.125rem, 1.4vw, 1.375rem)` / 1.25 | 600 | −0.02em | |
| Lead | Inter Tight | `clamp(1.0625rem, 1.3vw, 1.3125rem)` / 1.5 | 400 | −0.01em | `--ink-2`, max 34em. |
| Body | Inter Tight | 16 / 24 | 400 | −0.005em | |
| Small / label | Inter Tight | 14 / 20 | 500 | 0 | `--ink-2`. |
| Meta | Inter Tight | 13 / 18 | 500 | 0.005em | `--ink-3`. 13 px is the floor. |
| **Display figure** (equity, asset price) | Inter Tight | `clamp(2.75rem, 5.2vw, 4.5rem)` / 1 | 600 | −0.045em | `font-variant-numeric: tabular-nums`; cents and decimals at 0.62em in `--ink-3` with weight 500. |
| Card figure (KPI, mover price) | Inter Tight | 22–28 / 1.1 | 600 | −0.03em | tabular-nums. |
| Table / ticket figure | JetBrains Mono | 13–15 / 1.3 | 500 | −0.02em | `.num` (unchanged class). |
| Address / hash | JetBrains Mono | 13 | 400 | 0 | `tabular-nums slashed-zero`. |

**Why the change from v1.** Mono at 64px is what made the equity read like a terminal. Fey, Mercury and Robinhood set
hero figures in their sans with tabular figures. Mono stays where columns must align and digits tick in place.
Implementation: keep the `.num` class on every figure, because tests and existing code rely on it. Add
`.num-display`, which overrides the family to `var(--font-ui)` and keeps `tabular-nums`. Builder A checks in Chrome that
Inter Tight's `tnum` loads from Google Fonts. If it doesn't, `.num-display` falls back to JetBrains Mono 500 at −0.04em,
and nothing else changes.

**Rules kept from v1:**
- focal's own voice is lowercase.
- Tickers are capitals.
- There are no all-caps letter-spaced eyebrows.
- A negative uses a true minus (−).
- Every signed figure carries an arrow or sign, so colour is never the only signal.

---

## 4. Materials

### 4.1 Glass recipes (defined once in `styles.css`; both builders use the classes)

```css
.glass {                      /* every card, tile, panel */
  position: relative;
  border: 1px solid var(--edge);
  border-radius: var(--r-md);
  background: var(--glass);
  box-shadow: var(--rim-inset), var(--shadow-1);
}
.glass::before {              /* the specular top rim: a 1px gradient border, masked to the edge */
  content: ""; position: absolute; inset: -1px; border-radius: inherit; padding: 1px; pointer-events: none;
  background: var(--rim);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor; mask-composite: exclude;
}
.glass-lg { border-radius: var(--r-lg); box-shadow: var(--rim-inset), var(--shadow-2); }
.glass-float {                /* floating chrome ONLY: nav, sidebar, sticky ticket, palette, mobile tab bar */
  background: var(--glass-strong);
  -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);
  box-shadow: var(--rim-inset), var(--shadow-float);
}
@supports not (backdrop-filter: blur(1px)) { .glass-float { background: var(--panel-2); } }
```

Performance rule: `backdrop-filter` goes only on `.glass-float`, with **at most 4 on screen at once**. Cards are
opaque-gradient glass, so scrolling stays at 60fps on a 2019 MacBook Air.

### 4.2 Buttons

- **Primary (`.btn-primary`, luminous):**
  - fill `var(--lumen)` with label `var(--on-lumen)`, weight 600, radius pill, height 52px on the landing and 44px in
    the app
  - `box-shadow: var(--glow-lumen)`
  - an inner top highlight, and a 1px darker bottom (`inset 0 -1px 0 rgba(0,0,0,.18)`), so it reads as a lit physical
    key
  - hover: fill `--lumen-hi`, the glow widens to `0 10px 36px -6px`, and the existing sheen sweep (`::after`) stays
  - press: `scale(.97)` over 140ms
  - focus-visible: a 2px `--lumen` ring offset 3px
- **Secondary (`.btn-ghost`):**
  - glass fill, `--edge` border and `--ink` label
  - hover: `--edge-strong` and `background: rgba(226,240,220,.05)`
- **Text link (`.arrow-link`):** `--ink` with a 1px underline at 0.22em offset. The arrow shifts 3px along its
  direction on hover.
- The mark is never placed on a lumen button.

### 4.3 Segmented controls and pills

A track is `--panel` with a `--hairline` border and 4px padding. The selected **thumb is a physical object**:
- `--panel-3` fill, `--rim-inset`, and a `0 1px 2px rgba(0,0,0,.5)` shadow
- it **slides** between options with `transform` over `var(--t-spring)` `var(--spring)`
- one absolutely positioned thumb is measured with `offsetLeft` and `offsetWidth` in a `useLayoutEffect`

Under reduced motion there's no slide; the thumb jumps. Leverage, amount, timeframe, class, side and scene switchers
all use this. Roles stay what they are today: `radiogroup`/`radio`, and the scene `tablist`.

### 4.4 Spotlight surfaces (cursor-tracked sheen)

Every `.glass` card in a spotlight group gets two layers driven by `--mx`/`--my` (px, from `useSpotlight`, §5.4):
- **Surface sheen:** `background-image: radial-gradient(420px circle at var(--mx) var(--my), rgba(213,240,191,.07), transparent 45%)`,
  layered over `--glass`.
- **Rim light:** a second `::after` border-mask (same mask as `.glass::before`) filled with
  `radial-gradient(260px circle at var(--mx) var(--my), rgba(213,240,191,.45), transparent 60%)`. The border glints
  where the cursor is near.

Both are `opacity: 0` until the group is hovered. They fade in over 220ms and are off on touch and under reduced motion.

### 4.5 Text light

On a display head, `.lp-quiet` uses:
- `background: linear-gradient(180deg, #f4f7ee 10%, #b9d6a8 120%)` with `-webkit-background-clip: text; color: transparent`
- `font-family: var(--font-serif); font-style: italic; font-weight: 400`
- `padding-right: .06em`, so the italic overhang isn't clipped

This is the only gradient text in the product.

---

## 5. Motion system

### 5.1 Signature moves

| Move | Where | Spec | Reduced motion |
| --- | --- | --- | --- |
| **Focus pull** | first paint of hero stage, cards, results | `filter: blur(10px)→0`, `opacity .0→1`, `scale(1.015)→1` over 700ms `--ease-out`. Once per element. | 120ms opacity. |
| **Kinetic headline** | hero h1, finale h2 | Each word is wrapped in `<span class="kw"><span>word</span></span>`, with **real space text nodes between spans** so `textContent` is unchanged. The inner span rises `translateY(105%)→0` inside an `overflow:hidden` mask, 900ms `--ease-out`, 70ms per word. The serif half's gradient fades in 200ms after its last word. | Whole heading at once. |
| **Rise** | band contents | The existing `data-rise` wait/go system (`lib/motion.ts`) is kept. Distance 12→**24px**, plus `filter: blur(6px)→0`. | Unchanged (still). |
| **Spring settle** | segmented thumbs, popovers, palette, toasts | `var(--t-spring) var(--spring)` on transform. | Instant. |
| **Digit roll** | any figure that **changes while on screen** (scrub readouts, ticket exposure, landing counters) | Each digit is a 1-em-tall column; the new digit slides 0.6em up while the old one leaves, 360ms `--ease-out`, staggered 18ms from the right. Commas and decimals don't move. **No count-up from zero on dashboard load:** real figures appear with the focus pull, never passing through fake intermediate values. The landing's illustrative figures may count up once when revealed. | Cross-fade 120ms. |
| **Signal pulse** | vault rail, ticker dots, agent live dot | A lumen dot with an 8px glow travels or expands; 1 pass for the vault, and a 2.4s ring for agents (§8.5). | Static dot. |
| **Press** | all buttons | `scale(.97)` 140ms. | Kept (no motion sickness risk). |

### 5.2 Durations

| Speed | What |
| --- | --- |
| 140ms | tap / toggle |
| 220ms | hover, row expand, tab move |
| 420ms | card enter |
| 620ms | spring settles |
| 900ms | band reveal |
| 60s | ticker loop |

Nothing waits on an animation to become usable. Inputs are live at first paint.

### 5.3 Loops

Only three things loop:
- the ticker
- the aperture field
- an agent's live ring

Each pauses when off-screen (`IntersectionObserver`), when `document.hidden`, and under reduced motion.

### 5.4 `web/src/lib/spotlight.ts` (verbatim; Builder A creates, both use)

```ts
// One delegated pointer listener per group: writes --mx/--my (px) onto the card under the pointer, rAF-throttled.
// Mouse and pen only; touch and reduced motion get no spotlight.
import { useEffect, type RefObject } from "react";

export function useSpotlight(group: RefObject<HTMLElement | null>, selector = ".glass") {
  useEffect(() => {
    const root = group.current;
    if (!root || typeof window === "undefined" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    let last: PointerEvent | null = null;
    const paint = () => {
      frame = 0;
      const e = last;
      if (!e) return;
      const card = (e.target as Element | null)?.closest<HTMLElement>(selector);
      if (!card || !root.contains(card)) return;
      const box = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - box.left}px`);
      card.style.setProperty("--my", `${e.clientY - box.top}px`);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      last = e;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    root.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      root.removeEventListener("pointermove", onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [group, selector]);
}
```

The spotlight CSS (§4.4) keys on `[data-spotlight]:hover .glass`. A group opts in with `data-spotlight` plus the hook.

---

## 6. Graphics

### 6.1 `ApertureField`: the living light field (`components/ApertureField.tsx`, Builder A)

A full-bleed, `aria-hidden` `<canvas>` behind the hero (and, in its `variant="finale"`, behind the iris close). It has
two layers drawn with plain Canvas 2D.

1. **Caustic light**
   - Four soft radial lobes, each a `createRadialGradient` filled once into an offscreen sprite and then `drawImage`d
     with `globalCompositeOperation = "lighter"`:
     - lumen `rgba(190,236,160,α)` ×2
     - emerald `rgba(94,219,155,α)` ×1
     - teal haze ×1
   - α between 0.05 and 0.12.
   - The lobes drift on slow Lissajous paths (periods 23–41s, amplitude 6–12% of the viewport). They sit low and
     behind the stage, never behind the headline.
   - A radial mask (`destination-out`) clears an ellipse under the headline, so copy sits on pure void.
2. **Phyllotaxis lens field**
   - 520 points at the golden angle (137.5°) and radius `R·√(i/n)`, centred on the stage's centre (read from a
     `data-aperture-anchor` element), with `R = 0.62 × max(stageWidth, 900px)`.
   - Each dot is 0.6–1.4px, `rgba(226,240,220,a)`, with base `a` 0.05 at the rim and 0.16 inside.
   - The **cursor is the focus**: dots within 220px of the pointer rise to `a` 0.5 and swell ×1.6, on a damped spring
     (the same `1 - exp(-9dt)` follower `FocalIris` uses), like a lens racking focus.
   - The whole field breathes ±1.5% in scale every 9s.

**Craft and budget:**
- Render at **0.5× CSS resolution** (soft light hides it) with DPR capped at 1.5, and the dot layer at full DPR ≤ 2.
- Resize with `ResizeObserver`, debounced to one frame.
- Throttle to ~60fps with rAF, and stop the loop when no lobe or dot is still settling for 2s *and* the pointer is
  idle. Restart on pointermove.
- Pause off-screen (`IntersectionObserver`) and on `visibilitychange`.
- Guard `getContext("2d")` returning `null` (jsdom). Render nothing and throw nothing.
- **Reduced motion:** draw one still frame (lobes at their t=0 positions, no cursor focus) and never start rAF.
- **Static fallback:** the section underneath carries a CSS approximation, so a first paint before JS (and any
  canvas failure) still looks right:
  `background: radial-gradient(60% 45% at 50% 78%, var(--lumen-haze), transparent 70%), radial-gradient(40% 35% at 72% 60%, var(--teal-haze), transparent 70%), var(--void)`.

### 6.2 HorizonChart gets a `trace` (Builder A; B consumes)

The dot columns stay focal's signature. Add `trace?: boolean` (default `false`):
- After the columns, stroke a Catmull-Rom spline through the column crests: 2px, `currentColor`.
- Stroke it again at 6px, `globalAlpha .18`, with `shadowBlur 14` and `shadowColor currentColor`. That's the glow.
- Fill under it with a vertical gradient from `currentColor` α .10 to 0.
- The focused column gets a 4px crest dot with a 2px `--void` ring and a 10px glow.
- `sweep` reveals the trace with the columns (clip-rect from the left).
- Props, the `role="img"` and the label behaviour are unchanged.

Landing Band 3 and dashboard Home both pass `trace`.

### 6.3 The mark

- Geometry is unchanged (v1 §2).
- On v2 surfaces, the iris dots are `--ink` and the pupil is `--lumen`.
- The *environment* may glow (a radial `--lumen-haze` behind the iris, aperture rings around it, §7.7). The dots and
  pupil never get a filter, shadow or gradient.
- The wordmark lockup is unchanged.

### 6.4 Icons (iconly-grade)

There's one custom set on a 24px grid:
- stroke 1.6 (1.75 at 16px), round caps and joins
- 2px corner radius on rectilinear shapes
- optical centring
- no fills except a 1.6px dot where meaning needs one

Each icon is inline in its component with `className="ico"` (§8.1). The set:
- nav (already drawn)
- search, command
- belief (a speech bubble with a spark), long/short (up and down chevrons), coin, radar, bell, split (a fork)
- check-shield, lock, link-off, hand-stop, thumbs-up (exists)
- moon (quiet hours), arrow-up-right

### 6.5 Asset logos

`AssetLogo` keeps its Phoenix CDN sources and fallbacks. Change only the tile:
- `--panel-2` fill, `--edge` border, `--rim-inset`
- radius `30%`
- the image at 62%
- a 1px inner ring so white logos don't bleed

The landing never loads remote logos, because it must make no network requests. It uses the §6.4 icons.

---

## 7. Landing v2 (`/`): Builder A

Seven chapters. Section order and heading levels are locked by tests (§9.2):
- one h1
- exactly four h2s, in this order: radar, bento, vault, finale
- the first three h3s are the radar's pillars

So the hero and the ticker carry **no h2/h3**. Bands alternate `--void` and `--void-2` with no hard borders. Each band
fades into the next through a 120px gradient at its top edge.

### 7.0 Floating glass nav (`SiteNav`)

- **Shape:** a pill, `position: fixed; top: 16px`, centred, `width: min(1120px, 100% - 32px)`, height 60, `.glass-float`.
- **Before scroll:** at the top of the page the pill's fill is 40% transparent. Past 24px of scroll it goes
  full-strength (keep the existing `nav-scrolled` logic).
- **Contents:**
  - left: the lockup at 28px
  - centre: `How it works` (`#how`), `Markets` (`#venues`), `Security` (`#security`), 14px/500 `--ink-2`, with an
    `--ink` + 1px lumen underline on hover
  - right: `Get started` (`btn-primary btn-sm`, 40px)
- **Scrollspy:** the centre link for the section in view gets `aria-current="true"` and `--ink`, via an
  `IntersectionObserver` on the three section ids.
- **Scope:** the centre links render **only on the landing**. Add `SiteNav` prop `anchors?: boolean`; `/setup`,
  `/access` and the signed-out dashboard are unchanged.
- **Under 768px:** hide the centre links, and the pill becomes the full width minus 24px.
- **Left out:** a "Dashboard" nav link. It's already the finale's second action and in the footer (one link per job).
- **Test:** this changes exactly one assertion (§9.4).

### 7.1 Band 1: monumental atmospheric hero

**Layout (1440×900).** Full-bleed `section.lp-hero` (still the h1's labelled region), `min-height: 100svh`, with
`ApertureField` absolutely behind it. A centred column, max 1040px:

1. **Tagline chip** (`p`, not a heading):
   - a glass pill at 32px with the mid-cut mark at 16px, then *Where conviction comes into focus.*
   - 13/500 `--ink-2`
   - the tagline's only appearance on the page (v1 §1)
2. **h1** `One contact for all your money.`
   - 2 lines; "One contact for" in Inter Tight 600, "all your money." in serif italic with text light
   - kinetic entrance (§5.1)
   - `margin-top: 28px`
3. **Lead** (unchanged text, `.lp-lead`): centred, max 34em, 24px below.
4. **Actions** (unchanged links): `Text focal` (primary, 52px) and `See how it works ↓` (ghost pill, not
   arrow-link), 12px gap, 36px below.
5. **The workbench** (`ChatStage`, the stage element marked `data-aperture-anchor`):
   - starts 72px below the actions, so ~300px of it shows above the fold
   - rises in with focus pull after the headline settles (~700ms)

**The workbench** is a three-part composition on a 1200px-wide glass base plate:
- `.glass-lg`, radius `--r-xl`, `--shadow-2`
- a faint inner grid: a 1px `--hairline` line every 48px, masked radially to vanish at the edges

The three parts:

- **Centre: the phone.** A hardware-grade iPhone, 372×760 CSS px at desktop, scaled with `aspect-ratio`, and
  `clamp(300px, 30vw, 372px)` wide.
  - *Titanium rim:* outer radius 62px, and a 10px frame painted as a conic gradient
    `conic-gradient(from 210deg, #3b403c, #9aa39a 12%, #2a2e2b 25%, #6f776f 40%, #232724 55%, #8d958c 70%, #2b2f2c 85%, #3b403c)`.
    An inset 1px `rgba(255,255,255,.18)` sits on the outer edge, an inset 2px `#000` on the inner edge, and two
    side-button nubs are drawn as small absolutely positioned bars.
  - *Glass:* black screen, radius 52px. A diagonal glare `linear-gradient(115deg, rgba(255,255,255,.06), transparent 35%)`
    sits on top with `pointer-events: none`.
  - *Dynamic Island:* 112×32 black pill at top 12px.
    - While focal is "typing", it expands to 168px with the mid mark at 16px on the left and three pulsing dots on
      the right (spring).
    - When a scene's last step lands, it shows `focal` + a lumen check for 1.6s, then collapses.
    - It's `aria-hidden`.
  - *Screen content:* the existing thread (header, bubbles, cards, receipts) restyled. **Bubbles stay native**: iMessage
    blue `#0a84ff` for "you" and `#26262a` grey for others. focal's rich cards use v2 glass on `#0d100e` with the
    full-strength palette.
- **Left wing: "Try a belief."** A narrow glass column (264px) beside the phone.
  - A 14/600 label `Try a belief` (a `p`, not a heading), then **three belief chips** stacked vertically: `button`
    elements with `aria-pressed` and the thesis text in focal lowercase.
  - Clicking a chip selects the Invest tab and plays that chip's scripted thread: your belief, then focal's portfolio
    card. The **whole thread is local, deterministic and offline**. Nothing is typed, there's no textbox, and nothing
    is fetched.
  - Under the chips, in 13px `--ink-3`: `examples. text focal your own.`
- **Right wing: live portfolio preview.**
  - A glass dashboard card (296px), `aria-hidden="true"`, that mirrors the playing scene as the *dashboard would show
    it*. It shows no sentences; every string in it is a figure or a ticker, so no test text is duplicated.

    | Scene | What the card shows |
    | --- | --- |
    | Invest / a chip | holdings with weight bars and a dot row that fills as the "filled" step lands |
    | Agents | an NVDA horizon sparkline with `▲ +12%` |
    | Markets | a 10×10 odds matrix at 62 with Yes/No ¢ |
    | Split | four avatars with `$21` each and lumen checks that tick as 👍 lands |

  - It updates with the scene's steps using the same clock ChatStage already runs.
- **Below the phone: the scene switcher.** The existing `tablist` "scenes" becomes a glass segmented control with a
  sliding thumb.
  - Tabs: `Invest · Agents · Markets · Split`. The **labels are test-locked**, so the requested "24/7 Analysts / Event
    Odds / Group Split" names are not used.
  - The existing progress line becomes a 2px lumen bar *inside* the active thumb's bottom edge.

**Belief chips (scripts).** Add these to ChatStage as `BELIEFS` beside `SCENES`; don't add them to the tablist.
Holdings use only what focal trades. Weights are equal, the reasons are focal-voice, and each card ends with its
`min … · invest 100` line, like the existing portfolio card:

| Chip text (you) | Card holdings | Left out line |
| --- | --- | --- |
| `ai infrastructure + solana defi, no tsla` | NVDA · Long 1x, SOL · Spot, JUP · Spot (33.3% each) | `TSLA` struck, `you asked to leave it out.` |
| `solana ecosystem recovery, no memecoins` | SOL · Spot, JUP · Spot (50% each) | `BONK, WIF` struck, `skipped memecoins.` |
| `hedge a hawkish fed with gold and rates` | XAU · Long 1x, Fed cuts in December · No (50% each) | none |

**ChatStage behaviour (keep):**
- the first scene is whole on first paint
- the loop starts at 40% visibility
- choosing a tab stops the loop
- hover or focus holds the clock
- arrow keys, Home and End move between tabs

A chip also stops the loop.

**Mobile (<768px):**
- the h1 is `clamp(2.75rem, 12vw, 3.5rem)` and left-aligned
- actions stack full-width
- the phone is centred at `min(340px, 100% - 32px)`
- the wings are hidden, and the chips become a horizontal scroll row under the phone (snap, 44px targets)
- the field's dot layer is off below 600px (the lobes only)

### 7.2 Band 2: kinetic ticker

The existing ribbon (`list` "What focal does", **same seven strings**) becomes a 64px rail:
- `--void-2`, edge-faded
- between two hairlines that carry a 1px lumen highlight sweeping once per loop

Each `li` is a glass pill (36px, radius pill, 14/500 `--ink`) with a leading §6.4 icon in `--lumen` at 16px. The icon
is an `svg.ico` with no text, so `textContent` is unchanged:
- belief → "Turn a belief…"
- long/short → "Buy or short NVDA"
- coin → "Hold SOL outright"
- radar → "Make focal your NVDA analyst"
- bell → "Ping if SOL…"
- split → "Split dinner…"
- check-shield → "You confirm…"

It runs at 60s per loop and pauses on hover. Under reduced motion it's static and horizontally scrollable.

### 7.3 Band 3: "It watches the market. And texts you first." (`#how`, the 24-hour radar)

- **Head:** centred h2 (copy locked), with the serif-italic quiet half on line 2.
- **Figure** (`figure.day`, label locked): full-bleed, breaking out of `.wrap` to `calc(100vw - 2 × var(--pad))`, max
  1440px. A `.glass-lg` stage 420px tall holds:
  - **HorizonChart with `trace`**, tone gain: the dot horizon with a glowing emerald spline over the crests.
  - **Scrub:** the existing guide becomes a 1px `--edge-strong` line with a glass pill on top
    (`2:15 PM · +11%`, digit roll on change), and a lumen crest dot that tracks the pointer.
  - **Quiet hours:**
    - the existing zone (11 PM onward) becomes a glass panel (`--glass-strong` at 70%, `backdrop-filter` allowed
      here: it's the 4th float on screen at most)
    - a 1px left edge
    - a moon icon over `Quiet hours` and `11 PM – 9 AM`, both text locked
    - the dots underneath dim to 40%
  - **Callouts** (two buttons, names and `aria-pressed` locked): glass pills on stems, with a lumen ring pulse at the
    active crest.
  - **Readout → iOS notification** (the `figcaption` stays `aria-live="polite"`, text locked). It's a glass banner
    (radius 22, 360px) at the top-right of the stage:
    - the mid mark tile at 28px, `focal`, the time in `--ink-3`
    - the line in 15px `--ink`
    - when the active callout changes it springs down 12px and fades in, while the old one leaves upward
- **Pillars:** three `.glass` cards in a `data-spotlight` group with h3s locked: `Your own AI analysts`,
  `Beliefs into portfolios`, `Everyday money, handled`. Each card has:
  - a 40px icon tile (radar / belief / split) in `--panel-2` with a lumen icon
  - the h3, then the existing paragraph
  - padding 28px

  The grid is 3 columns at ≥ 1024px and 1 column below.

### 7.4 Band 4: "Stocks, crypto, and live odds. One wallet." (`#venues`, interactive bento)

- **Head:** centred h2 (locked).
- **Grid:**
  - 12 columns and 2 rows at ≥ 1024px, gap 20px, in a `data-spotlight` group
  - **DOM order stays spot, then perp, then odds** (h3s and `.venue-fact` strings locked); placement is CSS only
  - all three tiles keep their `svg.venue-dots` (dots `r=3`) and the odds `img` "Example: 62 in 100 odds" with **62**
    `circle.dot-on` at render

The tiles:

- **(a) Spot: "Own crypto outright"**, columns 1–7, row 1, 300px.
  - The `VenueSpot` dot path rises across the tile.
  - Over it is a **liquidity flow** (`aria-hidden` canvas or SVG): a `USDC → SOL` route as a soft 1.5px bezier with 5
    lumen particles flowing along it (1.8s per pass, eased), passing through two glass token badges drawn with
    §6.4 coin glyphs. Particles only run while hovered or on screen.
  - The copy and `10 tokens settled spot on-chain.` sit bottom-left.
- **(b) Perp: "Go long or short"**, columns 8–12, rows 1–2, the tall tile.
  - `VenuePerp` sits at the top.
  - Below it is an **interactive leverage previewer**:
    - a radiogroup `leverage preview` with the segmented thumb: `1x 2x 5x 10x 20x`
    - two payoff lines from a shared origin, long (emerald) and short (coral), whose slope scales with leverage
      (spring)
    - a mono readout: `a 5% move on $20 at 5x: ▲ +$5.00 · ▼ −$5.00`
  - The math is `stake × lev × move`, with the loss capped at the stake. Builder A computes it locally; it does
    **not** import `Dashboard.tsx`.
  - The 20x stop on the radiogroup ties to the locked fact `Up to 20x isolated margin.`
- **(c) Odds: "Invest in real-world odds"**, columns 1–7, row 2.
  - `VenueOdds` as a **10×10 luminous matrix**: yes-dots `--lumen` with a 4px glow, no-dots `--edge-strong`.
  - On first reveal the 62 fill in a diagonal sweep (24ms per diagonal).
  - Hovering the inline legend `Yes 62¢` / `No 38¢` highlights that side's dots.
  - The odds **don't drift**: no fake live movement. The aria-label and dot count stay true at all times.
  - The copy and `Pays $1 or $0 at settlement.` sit to the right of the matrix.

Mobile: one column in DOM order. The perp previewer stays interactive.

### 7.5 Band 5: "Every dollar approved by you. Never a cent more." (`#security`, the vault)

- **Head:** centred h2 (locked).
- **Pipeline** (`list` "How a trade goes through", four h3s locked): four glass stage cards on a horizontal
  **glass rail**, a 2px track with `--hairline` fill and a lumen inner highlight.
  - On reveal, and again on hover or click (keep the existing `replay` throttle), a **signal pulse** (the existing
    `DotRow` of three lumen dots with an 8px glow) travels the rail in 2.4s.
  - Each stage card lights its rim as the pulse passes (a 160ms ramp).
  - The stage art stays the existing still pieces (`flow-card`, `flow-bubble`, `flow-sign`, `flow-fill`), restyled as
    glass chips.
  - Vertical rail under 768px.
- **Guard split:** two columns, 7/5.
  - **"What focal can't do"** (h3 locked). Four rows, **`li` textContent locked**, each with a leading 32px icon tile:
    check-shield, lock, link-off, hand-stop.
    - The icons are `svg.ico` with no text. The 4th row keeps its inline `ThumbsUp` svg + `calm-sr` text exactly as
      today.
    - Rows are separated by hairlines, and each row gets a faint lumen left tick on hover.
  - **Access preview** (a picture, never a control): a `.glass-lg` card drawn like an iOS settings group.
    - It shows `focal can sign` / `Only on trades you confirm.` beside the still switch (`.switch[data-on="true"]`,
      restyled: a lumen track with a glow, a `--ink` knob with a shadow).
    - Below it are two read-only rows: `Signer · Privy` and `Limit · the amount you confirm`.
    - Then `Manage in Access →` (locked link to `/access`).
    - On hover the card tilts ≤ 2° toward the cursor (`perspective(900px) rotateX/rotateY` from `--mx/--my`, spring
      back on leave; off under reduced motion and on touch).
    - It must have **no `role="switch"`** and contain no "👍" character (tests).

### 7.6 Band 6: monumental living iris finale

`section.lp-close` (region name locked), `min-height: 90svh`, centred, with `ApertureField variant="finale"` (one
centred lumen lobe and no dot field) behind it.

- **`FocalIris`** at `clamp(260px, 34vw, 440px)`.
- **Aperture rings** around it: three concentric SVG circles (`aria-hidden`) at 1.22×, 1.5× and 1.86× the iris radius.
  - Ring 1 is a 1px `--edge`.
  - Ring 2 carries 72 lens-barrel ticks (every 5th tick longer) in `--ink-3`.
  - Ring 3 is a dashed `--hairline`.
- **Cursor response:** the rings counter-parallax the iris's own lean. The outer ring moves −1.6× the pupil's offset,
  the middle −0.8×, on the same damped follower, and ring 2 rotates ±4° with horizontal cursor position.
- **Click:** the existing focus-lock pulse also contracts the rings 3% (spring).
- **h2** `Your investing life, one text away.` (locked): kinetic entrance, serif-italic quiet half.
- **Actions** (locked): `Text focal` (primary) and `Open dashboard →` (ghost pill).

### 7.7 Band 7: editorial footer (`BrandFooter`)

A 4-column architectural grid at ≥ 1024px (`2fr 1fr 1fr 1.4fr`), top hairline, 72px top padding:

1. The lockup, alone.
2. A column labelled `Product` (a `p` styled at 13/500 `--ink-3`), then the **`nav` "site"** with exactly
   `Dashboard`, `Setup`, `Access` (locked).
3. A column labelled `Built on`, with plain text (not links): `Solana` and `Privy wallets`. Don't use the words
   Venues, Safety, Jupiter or proactive (test).
4. The disclaimer `focal is software, not a broker or investment adviser. Illustrative figures on this page.` and
   `© 2026 focal` (both locked).

**Watermark:**
- Under the grid, a giant lowercase `focal` set in Inter Tight 700 at `clamp(120px, 22vw, 320px)`.
- `aria-hidden`, letter-spacing −0.06em.
- Filled with `linear-gradient(180deg, rgba(226,240,220,.07), transparent 80%)` and clipped by the page bottom.

---

## 8. Dashboard v2 (`/dashboard/*`): Builder B

The feel: Fey's figure craft, Linear's shell and command menu, Mercury's calm cards, and Robinhood Legend's chart
interactions. No static CSS aperture lighting on the dashboard: the money surfaces glow instead.

### 8.1 Fix first: the global SVG rule (Builder A edits `styles.css`; B verifies)

`styles.css` lines 149–156 currently read:

```css
svg path, svg circle { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
```

**Author CSS beats SVG presentation attributes.** So this rule overrides `fill={url(#grad)}` on `PriceAreaChart`'s and
`Sparkline`'s area paths: the area loses its gradient and gets a 2px `currentColor` (white) stroke. The result is the
white closed polygons in `dash-asset-1440.png` and the outlined sparklines in `dash-home-1440.png`.

**The fix:**
1. Delete the rule.
2. Add the opt-in class `.ico { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }`
   on the `<svg>` root. Fill and stroke inherit to children, and a child's own attributes still win.
3. Add `className="ico"` (merging with any existing class) to the icon SVGs that relied on the old rule:
   - `screens/AddFunds.tsx` (3 icons, at about lines 76, 173 and 189)
   - `screens/Setup.tsx` (about line 449)
   - `components/WalletImportSheet.tsx` (about line 149)
   - `components/PayoffScrubber.tsx` (the shield, about line 185)

   SVGs that already carry `fill="none" stroke="currentColor"` attributes (nav icons, `AssetLogo` cash) need nothing.
4. Remove the workarounds that only existed because of the rule:
   - `.iris circle { stroke: none }` in `dots.css`
   - `.qr path { stroke: none }` in `styles.css`
   - `.thumb path { … stroke: none }` in `stage.css`

   Keep their fills.
5. In `MarketChart.tsx` (B), replace the hard-coded grid stroke `#1f2320` with `var(--hairline)`.

**Verify:** at 1440, `/dashboard/asset/NVDA` shows a gradient-filled area with **no** closing outline, and every
sparkline is a coloured line over a soft fill. Spot-check `/setup` and the add-money sheet icons still render as strokes.

### 8.2 The shell

- **Grid:** `252px minmax(0, 1fr)`.
- **Sidebar** (`header.ws-side`; the role stays as today, **never `aside`**, because tests forbid `complementary` on
  Home):
  - `.glass-float`, full height and sticky
  - right edge: `--hairline`, plus `box-shadow: inset -1px 0 0 rgba(240,250,232,.03)`
  - padding 20/14
- **Brand row:** the lockup.
- **Command trigger** (new, outside the `nav`, so `navLinks()` is unchanged):
  - a full-width 40px glass field button, accessible name `Open command menu`
  - a search icon, `Search or build…` in `--ink-3`, and a `⌘K` kbd chip on the right (11/600 mono, `--panel-3`, radius 6)
  - it shows `Ctrl K` off macOS
- **Nav `Workspace`** (labels, order and counts locked):
  - 38px rows with 16px icons
  - **active:** `--panel-3` fill, `--rim-inset`, `--ink`, and a `::before` 3×18px lumen bar at `left: -14px` with
    `box-shadow: 0 0 12px var(--lumen-glow)`
  - hover: `--press`
  - counts in mono `--ink-3`; the active row's count is `--lumen`
- **Money group:** unchanged items, same styling.
- **Foot (`group` "wallet and access", locked):** a `.glass` card, radius `--r-md`, padding 14.
  - **Row 1:** the avatar initial in a 32px circle with a lumen ring when `Active` and an amber ring when paused, then
    the `sam · Active` link (locked name and href), a 6px status dot (lumen with a glow when active, amber when paused,
    no pulse), and the mono address with the copy button.
  - **Row 2:** `Add money` primary, 40px, full width.
  - **Row 3:** `Text focal` link (locked).
  - The foot never prints "Buying power" (test).
- **Main canvas:**
  - `--void` with one static ambient: `radial-gradient(900px 500px at 70% -10%, rgba(150,220,150,.05), transparent 70%)`
  - padding 32px with `clamp(24px, 4vw, 56px)` sides
  - body max 1080px; the asset page is 1200px
- **Mobile (<768px):**
  - The sidebar becomes a 56px glass top bar: lockup, a search icon button with the same accessible name, and
    `Add money` small.
  - The **bottom nav is a floating glass pill** (`.glass-float`, inset 12px from the sides and bottom plus the safe
    area, radius 24, 64px tall).
    - The active item gets a `--panel-3` pill behind its icon and label (Delta's convention, §12), springing between
      items.
  - Content bottom padding clears it (`calc(96px + env(safe-area-inset-bottom))`).

### 8.3 `⌘K` command palette (`components/CommandPalette.tsx`, new)

- **Opening and closing:**
  - Opens on ⌘K or Ctrl+K anywhere, on `/` when focus isn't in a field, or from the trigger.
  - ⌘K again or Esc closes it. Escape is only intercepted **while the palette is open**, so the add-money sheet's
    Escape still works.
  - It renders **nothing** while closed: no hidden dialog, no extra headings, no `complementary` landmark.
- **Shell:** a `role="dialog"` with `aria-modal="true"` and `aria-label="Command menu"`, centred at 18vh, 640px wide,
  `.glass-float`, radius `--r-lg`.
  - It springs in from `scale(.98)` with `translateY(8px)` over 620ms on the spring.
  - The backdrop is `rgba(3,5,4,.6)` with a 4px blur.
  - Focus is trapped inside and returns to the trigger on close.
- **Search field:** a combobox input (`aria-label="Search markets, pages or a belief"`, `aria-controls` the listbox),
  52px, 17px text, and a leading search icon.
- **Listbox:** grouped options with an `aria-activedescendant` highlight (`--panel-3` + lumen left bar). ↑/↓ move,
  Enter runs.
  - **Pages:** Home, Explore, Portfolio, Agents, Activity, plus Ideas only when the sidebar shows it. Each calls `go`.
  - **Markets:** only when `markets.state === "ready"`. Up to 8 matches on symbol, name or event title, each showing
    `AssetLogo` 24, the symbol, the name, and a mono price or `Yes 62¢`. Each calls `openAsset`. No option label starts
    with "Buy" or "Short" (test).
  - **Build:** when the query is ≥ 3 characters, one option `Build a portfolio from “<query>”`. It calls `startBuild`
    with the text prefilled. Give `PortfolioStudio` an optional `seed?: string` prop that sets the field's initial value
    on mount.
- **Empty and offline:** pages still show. Markets show the one line `Live markets are offline right now.`
- **No new API calls.** The palette reads the `markets` state that `DashboardAccount` already holds.

### 8.4 Home: command center

**Portfolio hero card** (`section.db-perf`; h1 `Portfolio value` locked):
- `.glass-lg`, padding 32.
- **Ambient money light:** `::after` a radial `600px 320px at 18% 0%`, tinted `--gain-glow` when net P&L ≥ 0 and
  `--loss-glow` when < 0, at 55% opacity. It's driven by the existing `tone-*` class on the card.
- **Equity:** `.db-big` becomes a display figure (§3, `.num .num-display`), with the cents in `.db-cents` dimmed to 0.62em
  `--ink-3` (`$124` and `.80` stay separate text nodes; locked).
- **Delta line** (`.db-delta`, text locked):
  - a tone pill: `▲ +$14.20` in `--gain` on `--gain-wash`, radius pill, 4/10 padding
  - then `Net P&L · All time` in `--ink-2`
  - while scrubbing, the figure digit-rolls
- **Chart:** `HorizonChart trace`, 240px (180 on mobile), tone class locked.
  - The **floating crosshair pill** (the existing `db-readout`) becomes a glass pill with the date and a lumen crest
    dot. The guide is a 1px `--edge-strong` line.
- **Allocation bar** (`db-makeup-bar`, kept `aria-hidden`): 8px tall, radius pill, with a 2px gap between segments.
  - Invested is a gradient `--lumen → --gain`; cash is `--panel-3` with `--rim-inset`.
  - Under it sits a 13px legend in `--ink-3`: `Invested 7% · Cash 93%` (computed, `aria-hidden`).
- **Timeframe selector: not built.** The P&L path is the run of settles, and there's no time series behind 1D/1W/1M.
  A selector would filter nothing honestly (§10).
- **KPIs** (`dl` "account figures"; terms, figures and tone classes locked): 4 tiles in a row, each a `.glass` inner
  tile on `--panel`, radius `--r-sm`, padding 16.
  - The `dt` is 13/500 `--ink-2`.
  - The figure is a card figure (§3).
  - The sub is 13 `--ink-3`, or the tone colour for percentages.
  - Tiles are 2×2 under 640px.

**Bento below** (12-column container-query grid inside `.db-col`, gap 20):

- **Holdings** (columns 1–12; `list` "top holdings", locked names, links and classes):
  - a `.glass` card with a `SectionHead` (`Holdings` + the `View all` button, locked)
  - **rows:** 64px tall, `AssetLogo` 36, the name (`.db-asset`), a source meta line, and a 96×32 **gradient sparkline**
    (now visible after §8.1)
  - **leg badges:** small `--panel-3` tags `Long 1x`, `Spot`, `Yes`, from the existing `legProof`, `aria-hidden` if
    duplicative
  - **figures:** value in mono, then the **P&L pill** (tone wash, locked text)
  - **hover:** row `--press`, and a trailing arrow slides 3px right; the row is one link
- **Markets to watch** (columns 1–7; `list` "markets to watch", 5 rows, locked):
  - each row has a logo, the symbol and name, a 96×32 sparkline, and a mono price with the % in tone
  - the arrow appears on hover
  - the offline line is locked: `Live markets are offline right now. Your portfolio is unaffected.`
- **Active agents** (columns 8–12; `list` "active agents", up to 3, the `Manage agents` button locked):
  - each row has the agent name, the existing `Live` badge (restyled: a lumen dot with a **radar ring**, §8.5), and a
    mono readout (`Below $175 · now $184.60`)
- **Belief command bar** (columns 1–12):
  - a `.glass-lg` bar at 72px with the aperture haze inside
  - left: a lumen belief icon, then `Have a market thesis?` in `--ink` and `Build a portfolio from any belief.` in
    `--ink-2`
  - right: the `Build portfolio` primary button (locked name, calls `startBuild`)
  - the whole bar is the button's visual container; it isn't a fake textbox
- **Empty account:** the existing `GetStarted` steps (`list` "get started") become three numbered glass cards in a
  row, with a lumen check and an emerald rim when done.

### 8.5 Agents (`/dashboard/agents`)

- **Head:** h1 `Agents`, sub unchanged.
- **Composer:** a glass panel with the field and `Add agent`, and the starter chips (`list` "starters") as glass pills.
- **Rows** (`list` "agents", locked classes `db-agent-live` / `db-agent-triggered`): `.glass` cards in a 2-column grid
  (1 column under 900px). Each card has:
  - the name and kind tag
  - the mandate in `--ink-2`
  - the mono readout
  - a status cluster
- **Live:** a lumen dot with a ring that expands from 6→22px and fades from α .45→0 every 2.4s.
- **Paused:** an amber dot with no ring.
- **Triggered:** an emerald rim pulse once, then a static emerald dot.
- **Reduced motion:** static dots.
- **Actions:** the pause/resume/remove buttons (names locked) become ghost icon+label buttons at 32px.

### 8.6 Explore (`/dashboard/explore`)

- **Head:** h1 `Explore`, sub `Stocks, crypto, commodities, and live event odds.` (locked).
- **Controls row:** the search field (`aria-label` "search markets", locked) as a 44px glass field with an icon, then
  the **class segmented** control (`radiogroup` "asset class"; labels locked: `All · Stocks · Crypto · Commodities & FX · Events`)
  with a sliding thumb.
- **Top movers** (`featured movers`): 4 `.glass` cards in a `data-spotlight` group, at 136px. Each card has:
  - logo 32 and symbol
  - a **% pill** (`▲ +12.4%` on a tone wash, Delta's convention, §12)
  - a 26px card figure price
  - a full-width 160×40 sparkline along the bottom
- **Market table** (`list` "markets", `.db-thead` header spans locked):
  - The table sits in a single `.glass` card with a sticky header row in `--panel-2`.
  - **Rows:** 60px, with logo, symbol and name, a class tag, a 96×28 coloured sparkline, a mono price plus the % in
    tone, a **leverage badge** (`20x` in `--panel-3`, mono 12, or `—`), and an arrow.
  - Event rows read `Yes 62¢` and `Closes Dec 17` (locked), with no buttons inside.
- **Live event cards** (`db-event-cards`): 2-column `.glass` cards. Each has:
  - the event title (2 lines max) and the close date
  - a **probability bar**: an 8px track; the Yes share is `--lumen` with a 6px glow, the No share is `--panel-3`; the
    width animates in on the spring
  - `Yes 62¢` and `No 38¢` as two pills
  - an `OddsGrid` 56px matrix on the left
  - the whole card links to the asset page
- **Portfolio Studio** (`#build`, region "portfolio studio"):
  - a `.glass-lg` panel with the aperture haze in its top-right
  - the belief textarea (`your belief`, locked label) styled as a 96px command field with a lumen focus glow
  - amount radios (locked) as segmented, and `Build` primary
  - the idea chips (`list` "ideas") as glass pills
  - results tiles keep their existing classes (`pf-venue`, …) and get `.glass` cards with weight bars

### 8.7 Portfolio, Activity, Ideas

- **Portfolio** (h1 locked):
  - The allocation section (`region` "portfolio allocation") becomes a `.glass-lg` card: a 12px stacked bar and a
    legend with mono %.
  - The palette **drops coral** (coral means loss): `#d5f0bf`, `#5edb9b`, `#7fb8d6`, `#cdbf9c`, `#a4aa9f`.
  - The positions list keeps every locked class and text (`.db-pos-link`, `.db-meta`, `.db-pos-wt`, the cash row text
    `CashUSDC · ready to trade93% of all$412.00Add`).
  - Rows become glass rows with sparklines. The Details drawer opens with a 220ms height plus focus pull.
  - The `CloseConfirm` read-back is an inline glass alert with the dollar figure in a card figure.
  - The source filter (`radiogroup` "source") is segmented.
- **Activity:** the ledger `radiogroup` is segmented, and the rows are glass rows with a tone P&L pill. Realized P&L
  appears as a card figure at the top.
- **Ideas:**
  - Open ideas are `.glass` cards with the quote in Inter Tight 20/500 in curly quotes, the amount radios (locked),
    and `other amount`.
  - Head-to-head is a two-side split card. Split bars keep the `split-bar-empty` class.
  - No word "Call" anywhere (test).

### 8.8 Asset detail (`/dashboard/asset/:symbol`)

Two columns at ≥ 1100px: `minmax(0,1fr) 380px`, gap 32. Under 1100px it's one column, with the ticket after the price
header (keep the existing stacking rule).

**Left column:**
- **Back link:** `Back to Explore` (or the origin page; locked) as a ghost pill with an arrow.
- **Header** (`header.db-asset-header`, inside which h1 = the symbol):
  - `AssetLogo` 48, h1 at 32/600, the name in `--ink-2`, and the class `.db-tag` (locked)
  - the price as a display figure (`.db-asset-price` locked), with a change pill beside it
  - a 13px range line in `--ink-3` mono
- **Timeframe pills** (`group` "chart timeframe": `1D 1W 1M 3M 1Y ALL`): segmented with a sliding thumb.
- **`PriceAreaChart`** (Builder B, props unchanged):
  - **Line:** a 2px tone stroke, plus a glow copy with `filter: drop-shadow(0 0 6px var(--gain-glow))` (or loss).
  - **Area:** the existing gradient, α .22→0, now visible.
  - **Baseline:** the dashed first-price line in `--edge`.
  - **Gridlines** in `--hairline`, and axis labels in 12px mono `--ink-3`.
  - **Hover:** a crosshair in `--edge-strong`; a 5px crest dot with a `--void` ring and a 12px glow; and an **HTML
    tooltip pill** (glass, mono `$199.80 · Dec 3`) positioned over the SVG via `onHover`, flipping sides past 70%.
  - **Entry:** the line draws in with `stroke-dasharray` over 900ms `--ease-out` on first paint and on range change.
    Reduced motion skips this.
- **Scenarios** (`dl` "scenarios", locked: each `div`'s `textContent` must stay exactly e.g. `SOL −20%▼ −$4.00`):
  - four `.glass` tiles
  - each tile adds an empty `aria-hidden` `<span class="db-scen-bar" style="--w:…">`: a 4px bar whose width is
    `|pnl| / max|pnl|`, emerald or coral, growing from the centre line
  - the bar has no text node and is never a `div`
- **Odds view** for events: a 10×10 `OddsGrid` at 220px with the same lumen treatment as the landing; both prices are
  card figures.
- **"Your position on X"** (`list` "your position"): a `.glass` card with Value, Cost basis, Entry → mark and
  Unrealized P&L as card figures, and `Receipt` and `Solscan ↗` links with the sage receipt dots.
- **Market details** (h2 `Market details`, locked texts): a 4-column spec grid, labels in `--ink-3` and values in
  15px `--ink` (Inter Tight, not mono, except numbers).
- **Agents watching** (`list` "agents watching"): rows with the radar dot and a `Watching` badge.

**Right column: the order ticket** (`section` "order ticket"; a **`section`, never `aside`**):
- `position: sticky; top: 24px`, `.glass-float`, radius `--r-lg`, padding 24.
- **Side** (`radiogroup` "side"; names locked: `Buy NVDA` / `Short NVDA`, or `Yes 62¢` / `No 38¢`):
  - a 48px two-segment control with a sliding thumb
  - the thumb is emerald-washed on Buy/Yes and coral-washed on Short/No, since side is a money direction here
  - events use **two big pills side by side** with the ¢ inside (Real's convention, §12)
- **Leverage** (`radiogroup` "leverage", `1x 2x 3x 5x 10x 20x`, capped per asset as today): tactile pills at 40px.
  The selected pill gets the `--panel-3` thumb and a lumen text colour.
- **Amount** (`radiogroup` "amount"-style chips `$10 $20 $50 $100` plus the `other trade amount` input, locked): chips
  plus a mono input with a `$` prefix.
- `Buying power: $412.00 USDC` (locked string) in 13 `--ink-3`.
- **Preview** (`dl` "trade preview", locked textContent): rows split by hairlines, with mono figures that digit-roll on
  change.
- **CTA:** the primary button at 52px, full width, label locked (`Buy NVDA · $20`, …).
- **States:** the busy state shows a lumen spinner ring (no layout shift). Done is `p.db-done` (`role=status`) in an
  emerald-rimmed glass note. Errors are the inline `db-error` `role=alert` in coral text on `--loss-wash`. **Inline
  only, no special screens.**

### 8.9 States (every page)

- **Loading:**
  - The existing text stays (`Loading your numbers…`, `Loading your account…`; locked).
  - Below it go `aria-hidden` skeleton blocks in the page's final layout: `--panel`, with a 1.6s diagonal sheen of
    `rgba(226,240,220,.04)`.
  - Reduced motion: no sheen.
- **Offline / empty:** a one-line calm sentence in `--ink-2` inside the card where the data would be, plus `Try again`
  (ghost) where a retry exists. No illustrations.
- **Notice** (`p.db-notice role=status`): a glass toast at the top of the column with an emerald left bar. It springs in.

---

## 9. Compatibility contract (both builders)

### 9.1 Routes (unchanged; `App.tsx` is not edited)

| Route | What |
| --- | --- |
| `/` | Landing |
| `/setup` (`?t=`, `?fund=`) | Setup |
| `/access` | Access |
| `/dashboard`, `/dashboard/{explore,portfolio,agents,activity,ideas}` | Dashboard pages |
| `?view=<view>` | Alternate page address |
| `/dashboard/asset/:symbol`, `?view=asset&symbol=` | Asset page |
| `/t/:id` | Take |
| `/r/:id` | Receipt |
| `/pay/:id` | Pay |
| `/g/:groupId` (`?k=`) | Board |
| `/g/:groupId/member/:memberId` | Member |

URL writing keeps `history.replaceState` (no new history entries).

### 9.2 Exports that must keep their names, signatures and behaviour

- **`screens/Dashboard.tsx`:**
  - `Dashboard`, `View`, `viewOf`, `assetOf`
  - `pnlPath`, `weightsOf`, `assetName`, `legProof`, `holdingName`, `primaryOf`, `agentReadout`, `scenarioPnl`
  - `Shelf`, `PriceAsset`, `EventAsset`, `Asset`
  - `eventDisplayTitle`, `assetsOf`, `featured`, `findAsset`, `heldAsset`, `routeOf`

  Internal components may be restructured freely.
- **`components/MarketChart.tsx`:** `logoUriFor`, `AssetLogo`, `Sparkline`, and `PriceAreaChart(points, range,
  positive, label, onHover)`.
- **`components/ChatStage.tsx`:** `ChatStage`, `SCENES` (keys, labels, steps unchanged), `ThumbsUp`. A new `BELIEFS`
  export is allowed.
- **`components/FocalIris.tsx`:** `FocalIris({ className })`.
- **`components/HorizonChart.tsx`:** the existing props are unchanged; `trace` is additive.
- **`components/PortfolioBuild.tsx`:** `PortfolioStudio`; `seed` is additive.
- **`public-api.ts`:** **no changes.** It's used as is: `fetchDashboardSummary`, `fetchDashboardAgents`,
  `createDashboardAgent`, `setDashboardAgentStatus`, `deleteDashboardAgent`, `fetchLiveMarkets`, `fetchMarketChart`,
  `fetchMarketSparklines`, `fetchWalletBalance`, `foldDashboardPosition`, `actOnDashboardCard`, `buyDashboardAsset`,
  `buildPortfolio`, and the types. Request order on Home stays summary → agents → markets/live.
- **`lib/motion.ts`:** `canMove`, `useReveal`, `useOnScreen`. These are unchanged and reused for all reveals.

### 9.3 Test-locked surface (don't change these strings, roles, names or classes)

**Landing (`test/landing.test.tsx`):**
- **Hero:**
  - the h1 text `One contact for all your money.` (≤ 6 words)
  - the `.lp-lead` text, exact (≤ 22 words)
  - the hero region named by the h1, with the `Text focal` link → `/setup` and `See how it works ↓` → `#how`
- **Headings:**
  - the h2s, in order: `It watches the market. And texts you first.` · `Stocks, crypto, and live odds. One wallet.` ·
    `Every dollar approved by you. Never a cent more.` · `Your investing life, one text away.` (each ≤ 12 words)
  - **the first three h3s on the page** are the radar pillars
- **Ticker:** the `list` "What focal does" with the 7 exact items.
- **Scene stage:**
  - the `tablist` "scenes" with tabs `Invest, Agents, Markets, Split`, Invest selected first
  - `log` names `<Label>: an iMessage thread with focal`
  - `.msg-time`, `.msg-receipt` and `.dots` behaviour, and every scene string
- **Radar:**
  - the `figure` "An example day with focal"
  - the two callout buttons with `aria-pressed`
  - `Quiet hours`, `11 PM – 9 AM`, and the readout lines
- **Vault:**
  - the guard region
  - the `list` "How a trade goes through" with 4 headings
  - the four "can't" `li` texts
  - exactly one "pays a friend" phrase
  - no "👍" text
  - no `role="switch"`
  - `focal can sign`, and `Manage in Access →` → `/access`
- **Bento:**
  - 3× `svg.venue-dots` with circles `r="3"`
  - the img `Example: 62 in 100 odds` with 62 `circle.dot-on`
  - the three `.venue-fact` texts
  - venue h3 order
- **Finale:** the close region's links `[Text focal → /setup]`, `[Open dashboard → → /dashboard]`.
- **Footer:**
  - the `nav` "site" = Dashboard, Setup, Access
  - the disclaimer, `© 2026 focal`
  - no `Venues|Safety|Jupiter|proactive` in the footer
- **Whole page:**
  - no textbox
  - **no fetch**
  - no `/demo` links
  - no `harbor|demo|Loading|Public takes` (any case) and no betting words
- **Portfolio Studio:** the `portfolio studio` region, the `ideas` list (3 buttons), `your belief`, the amount radios,
  and the `.pf-venue` classes.

**Dashboard (`test/dashboard.test.tsx`; zero edits):**
- **Hooks:**
  - `.db-col` is the page container
  - `.db-delta`, `.db-asset`, `.db-pos-link`, `.db-meta`, `.db-pos-wt`, `.db-asset-price`, `.db-thead span`,
    `.db-summary`, `.db-rival-line`, `.db-asset-header .db-tag`, `.db-agent-head .db-asset`, `.ticket-initial`
  - the classes `tone-gain`/`tone-loss`, `db-side-long`, `db-rival`, `db-agent-live`, `db-agent-triggered`,
    `split-bar-empty`
  - `dl > div` structures
- **Roles and names:**
  - `navigation` "Workspace" (links: `Home`, `Explore`, `Portfolio N`, `Agents [N]`, `Activity`, `Ideas N`)
  - `group` "wallet and access"
  - `region` "order ticket"
  - `dl` "account figures", "trade preview", "scenarios"
  - `radiogroup` "source", "amount", "legs", "ledger", "asset class", "side", "leverage"
  - `group` "chart timeframe"
  - `list` "top holdings", "markets to watch", "active agents", "markets", "featured movers", "agents", "starters",
    "open ideas", "head to head", "ledger", "your position", "agents watching", "get started"
  - `region` "portfolio allocation", "wallets"
  - labels "search markets", "your belief", "other amount", "other trade amount"
  - buttons `View all`, `Manage agents`, `Build portfolio`, `Details for …`, `Close …`, and agent toggles and removes
  - the h1 per page
  - the img name `net p&l over time, N settled: now …` with its tone class
- **Never on Home, Explore or Portfolio:**
  - an `order ticket` region
  - any `complementary` landmark
  - any button named `/^(Buy|Short) /`
  - the text "Buying power" more than once on Home, or at all on Portfolio
- **Never anywhere:** `Fold|Folded|Fade|Faded|Call|Waiting|Friends|Settled hit rate|hit rate`, `Phoenix`, `Jupiter Spot`,
  `Perps`, `1x Perps`, `Predictions`, `Exposure by`.
- **Rule for decoration:** any decorative element added inside a locked structure must be an empty `aria-hidden` `span`
  or `svg` with **no text node**, so `textContent` assertions still pass.

### 9.4 The one intentional test edit

`web/test/landing.test.tsx` around line 93. The nav assertion becomes:

```ts
[["focal", "/"], ["How it works", "#how"], ["Markets", "#venues"], ["Security", "#security"], ["Get started", "/setup"]]
```

Builder A makes this edit in the same commit as the nav change and states it in the commit message.

### 9.5 Done means

- `cd web && npm test` is green.
- `npx tsc --noEmit` is clean.
- `npm run build` succeeds, and `web/dist` still contains the Privy app ID (grep the bundle).
- Screenshots at **1440×900 and 390×844** for `/`, `/dashboard`, `/dashboard/explore` and `/dashboard/asset/NVDA`,
  compared against the baseline set.
- A reduced-motion pass (DevTools emulation) shows every page complete and still.
- Lighthouse on `/` at desktop: performance ≥ 90 and CLS 0.

---

## 10. Left out on purpose

- **A timeframe selector on Home's P&L chart.** The series is settles, not a price history, so there's nothing honest
  for 1D/1W/1M to filter.
- **Renaming the scene tabs** to "24/7 Analysts / Event Odds / Group Split". The labels are test-locked, and the short
  names fit the segmented control.
- **A live, typeable belief sandbox on the landing.** It would need a textbox and a network call, and the landing must
  make neither. Three scripted chips give the same moment honestly.
- **Drifting "live" odds or prices on the landing.** Illustrative figures don't pretend to tick.
- **A Dashboard link in the landing nav.** It's in the finale and the footer already.
- **Remote asset logos on the landing.** That would mean network requests; it uses custom glyphs instead.
- **Three.js, WebGL shaders, Lottie, a motion library, a light theme, mascots, an icon font, and confetti.**
- **Glow on the mark's dots, gradient on any text** except the display serif half, **and coral in anything that isn't
  a loss.**
- **Restyling `/setup`.** Its known UI debt (founder, 3 Dec) is out of scope; it picks up the new tokens through the
  aliases and nothing more.

---

## 11. Review gates

Each builder stops and screenshots at each gate.

1. **After tokens, fonts and the SVG fix:** the old pages render in the new palette with no broken icons, and the
   asset chart has no white outline.
2. **After the landing hero and nav / the dashboard shell and Home:** check the hero headline above the fold at 1440.
   Check the workbench shows ~300px above the fold. Make sure the glass reads as depth, not grey boxes, and nothing is
   neon.
3. **Before handoff:** the full §9.5 list.

If any surface needs more light to look good, the fix is better type, spacing or edge, not more glow.

---

## 12. Reference basis

- **Baselines:** `landing-hero-1440`, `landing-full-1440`, `dash-home-1440`, `dash-explore-1440`, `dash-asset-1440`.
- **fliptexts.com** (`ref-fliptexts.png`): the centred monumental headline over an atmospheric full-bleed field, with a
  real iPhone rising into the fold. Adopted for Band 1's structure; their photo is replaced with focal's own optical
  field.
- **catalyst.app** (`ref-catalyst.png`): the product frame sits on a textured plate under a quiet headline. Adopted for
  the workbench's base plate.
- **Appllama screens** (real top apps):
  - **Solflare "Portfolio Home"** (`1580902717/oth_zkk05`): the balance hero card carries its own textured light field
    behind the number. That's the source for the Home hero card's ambient money light.
  - **Delta by eToro "Home – Price Highlights"** (`1288676542/oth_wueuf`): % change as a tinted pill on a mover card,
    and a floating pill bottom nav whose active item sits on its own pill. Used for Explore's movers and the mobile
    tab bar.
  - **Real – Sports "Prediction Markets"** (`1514546162/oth_l17fg`): Yes/No as two side-by-side pills with the
    price inside. Used for the event ticket and event cards.
  - **Jupiter Mobile "Wallet Home Dashboard"** (`6484069059/oth_mlzcs`), consulted for Solana-native holdings rows.
- **Conventions borrowed, never copied:**
  - Fey: display figures in the sans with dimmed decimals
  - Linear: the ⌘K palette and the sidebar active bar
  - Mercury: calm glass cards and generous padding
  - Robinhood Legend: the crosshair pill and the line draw-in
  - Stripe and Phantom: the luminous primary button and the specular edge

  Errors stay inline on the ticket, as every real trading app does.
