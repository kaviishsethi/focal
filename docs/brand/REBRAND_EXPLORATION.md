# Rebrand exploration: an eye-rooted name for the Solana investing agent

Written 6 Dec 2026. This is an exploration, not a decision. The product, persona and rules come from
[PIVOT.md](../PIVOT.md), [VISION.md](../VISION.md) and [CHARACTER.md](../CHARACTER.md). It was written without
reference to the existing brand kit, on purpose.

The visual companion is `rebrand-kits.html`. It is an interactive showcase of all four kits, with a compare view, marks
at every size, live contrast ratios, and a mini landing page plus iMessage previews.

## Why rename

"Bluff" named a poker-and-dare bot. The product is now a calm, sharp investing and money agent: it builds a portfolio
from your belief in a DM, keeps receipts in the group, and moves money only on your confirmation. The new name should
promise **clarity**, not a hidden hand. It also has to survive the two places people will actually type it:
*"text ___"* and *"@___"*.

**Name criteria:** one or two syllables, lowercase-native, rooted in seeing (eye, focus, lens, gaze, sight), and
clearly consumer fintech: not crypto-bro, not gambling, not "EyeAI".

---

## 1. Shortlist: ten names, three tones

Collision notes come from web searches run on 6 Dec 2026. They are **not** trademark clearance. Before anything is
filed, the finalist needs a USPTO/EUIPO knockout search in classes 9, 36 and 42, plus counsel. Risk is rated by how close
the existing use is: Solana, crypto wallets or P2P money count as high, other finance as medium, unrelated fields as
low.

### Observant / Editorial

| Name | Meaning | In iMessage | Collision risk |
| --- | --- | --- | --- |
| **squint** | Looking closer before you trust something | "text squint", "@squint why is nvda moving?" Dry, a little funny, very easy to spell | **Low–medium.** Squint (industrial AR/AI, squint.ai), Squint (social analytics, squint.io), and a dormant ~$400 BNB meme token. No consumer finance use found |
| gaze | Steady, unhurried attention | "text gaze", "@gaze" | **Medium–high.** Gaze Network (Bitcoin oracle) and Gaze/Gazepay (face-recognition payments) |
| peer | To look closely, and also peer-to-peer | "@peer split 84 with sam" | **High.** Peer (peer.xyz, formerly ZKP2P) is a P2P USDC marketplace, and Peer by HoneyCoin is a finance super-app |
| mote | The speck in the eye, literally a dot | "text mote" | **High.** mote.cash is a Solana token launchpad. Mote is also an edtech company. The phrase "a mote in the eye" means a fault |

### Precision / Optical

| Name | Meaning | In iMessage | Collision risk |
| --- | --- | --- | --- |
| **loupe** | The jeweller's glass for inspecting value up close | "text loupe", "@loupe price this" | **Medium.** Loupe is a sports-card live-commerce app, and LoupeOnline is a Nigerian MSME credit wallet. Spoken aloud it sounds like "loop", which is a spelling risk |
| **focal** | The point where scattered light becomes one sharp image | "text focal", "@focal" | **Medium.** getFocal by Mozn sells AML/RegTech to banks. Focalpay was a Swedish payments startup that went bankrupt in 2025 |
| fovea | The pit of the retina with the sharpest vision | "text fovea" | **Medium**, and it has three syllables, which breaks the brief. Fovea (fovea.pro) handles photographer bookings and payments. Fovea Social is a gaze-driven AI interface |

### Quiet Consumer Fintech

| Name | Meaning | In iMessage | Collision risk |
| --- | --- | --- | --- |
| **ojo** | Spanish for "eye". "¡Ojo!" also means "heads up", which is what a proactive agent gives you | "text ojo", "@ojo". Three letters, a palindrome, two o's like eyes | **Medium–high.** Ojo Network is a DeFi risk oracle, and OJO is a US real-estate app. Pronunciation is split between "oh-ho" and "oh-joe" |
| oko | Slavic for "eye", with the same two-eyed letterform | "text oko" | **High.** Oko by Keplr is an embedded social-login wallet that supports Solana, the same category as Privy. OKO Money is a remittance service |
| iris | The coloured ring that sets how much light gets in | "text iris" | **High** (from known references, not re-searched). IRISnet is a Cosmos chain with an IRIS token, the word is linked to World's iris-scanning Orb, and it is very common as a name |

**Ruled out before the shortlist:**
- *lens*: Lens Protocol.
- *vision*, *eyeai*: generic AI-slop.
- *tell*: poker residue.
- *seer*: an existing prediction-market protocol.
- *glint*: Glint, a gold-backed payments app.
- *mira*: Mira Network, a crypto project.
- *ochi*: a Solana pump.fun token and a Thai bill-splitting app.
- *argus*: Argus Media, a commodity price-reporting agency.
- *vista*: Vista Equity Partners.

### Recommendation

Four finalists: **loupe, ojo, squint, focal**. Each one anchors a visually distinct kit below.

- **Lead: loupe.** The meaning fits the product best: inspect value up close, show the fine print. Its collisions are
  outside crypto. The "loop" spelling risk is real, so own the spelling through the avatar and contact card.
- **Challenger: squint.** It has the lowest finance collision, is the easiest to say and spell, and has the most
  personality. The one open question is whether a skeptical squint reads as *trust* to a first-time investor. Test it
  in a five-person hallway check.
- **Keep as alternates:** focal (its collision is a B2B RegTech company) and ojo (the warmest, but it collides inside
  crypto).

---

## 2. What all four kits share

- **The dot is the only graphic primitive.** No gradients, glows, neon, emoji or casino iconography. Red appears only as
  a desaturated *loss* colour on numbers, never as a brand colour.
- **Three optical cuts per mark.** Full detail at 57px and up. A simplified cut for 21–56px, which covers the 24px nav
  lockup, the **40px iMessage avatar** (mark at ~66% of the circle) and the 64px contact card. A solid cut at 20px and
  under (favicon), where dotted rings collapse into solid strokes. The marks are generated from code, so every cut
  stays geometrically identical.
- **iMessage keeps Apple's chrome.** Bubbles stay grey and blue. The brand appears in only three places: the contact
  avatar, the display name, and the rich-link card (portfolio, priced card, receipt).
- **Two type families at most, with tabular numerals everywhere money appears.**
- **The voice is unchanged from CHARACTER.md:** lowercase, no exclamation marks, every number from code, no picks.

---

## 3. Four brand kit directions

### 01 · loupe — Optical Swiss

**Positioning:** *Every position, under the glass.*

**Mark: the magnified grid.** A uniform 19-column dot grid (the market) is cropped to a circle and seen through a lens:
- Inside radius 0.62, points are pushed outward by barrel magnification, `m = 1 + 0.45·(1 − (r/R)²)`, and dot area
  scales with `m^2.4`. Dots swell at the centre and crowd together at the lens rim, which forms the iris naturally.
- A solid cobalt dot sits at the focal point as the pupil.
- **Mid cut:** an 11-column grid.
- **Micro cut:** a 3×3 grid with an enlarged cobalt centre.

**Colour:**

| Role | Hex | Contrast |
| --- | --- | --- |
| Canvas | `#F5F5F2` | ink 17.3:1 |
| Surface | `#FFFFFF` | ink 18.9:1 |
| Ink | `#0E1116` | — |
| Muted ink | `#5D626A` | 5.6:1 on canvas |
| Hairline | `#E2E3DF` | decorative |
| Gain | `#137A55` | 5.3:1 on surface |
| Loss | `#B3443A` | 5.5:1 on surface |
| Primary action | `#2340C4` (cobalt), white label | 8.1:1 |
| Dark tile | `#0E1116`, pupil `#93A6FF` | — |

**Type:** Geist (display at −0.055em tracking, plus body) and Geist Mono (all numerals).

**Dot pattern usage:**
- **Charts:** amplitude-modulated (AM) halftone. Dot *size* carries the area under the line.
- **Receipts:** a perforated dot row at the tear line, with the memo hash in Geist Mono.
- **Motion:** the lens focuses, as dots ripple outward from the pupil.

**Voice:**
> **you:** solana ecosystem recovery, no memecoins
> **loupe:** built it. four holdings, 25% each. bonk and wif left out, as you asked.
> **loupe:** min $8. say invest 100 to fill it from your wallet.

> **sam:** jensen's cooking again, i'm not selling
> **loupe:** stamped on solana.
> **loupe:** priced that on solana if anyone wants in. *[Long NVDA 1x · Phoenix · invest 20 · fade 20]*

### 02 · ojo — Archival Warm

**Positioning:** *A calm eye on your money.*

**Mark: the Bayer eye.** A 15×15 dot matrix ordered by an 8×8 Bayer threshold:
- A solid dotted rim at r ≥ 0.84.
- A forest-green solid pupil at r < 0.36, with a one-cell gap ring around it.
- An iris dithered from 50% down to 10% tone.
- One dot left out of the pupil as the catchlight.
- **Mid cut:** a 9×9 matrix at a flat 50% checker.
- **Micro cut:** a solid ring with a solid pupil.

**Colour:**

| Role | Hex | Contrast |
| --- | --- | --- |
| Canvas | `#F2EFE8` (warm archival paper) | ink 14.6:1 |
| Surface | `#FBF9F4` | — |
| Ink | `#1C1E1B` | — |
| Muted ink | `#66665E` | 5.0:1 |
| Hairline | `#DDD8CC` | — |
| Gain | `#2F6B47` | 6.0:1 |
| Loss | `#A3472E` (rust) | 5.7:1 |
| Primary action | `#1E4A35` (deep forest), paper label | 8.8:1 |
| Dark tile | `#161815` | — |

**Type:** DM Sans (display and body) and DM Mono (numerals).

**Dot pattern usage:**
- **Charts:** a Bayer-dithered area, densest at the line and dissolving toward the baseline.
- **Receipts:** an archival stipple border on paper.
- **Motion:** the dither fills in from the pupil outward, like a blink.

**Voice:**
> **you:** ai infrastructure + solana defi, no tsla
> **ojo:** built it. five holdings, 20% each. tsla left out, as you asked.
> **ojo:** min $10. say invest 100 to fill it.

> **maya:** fed cuts in december. i'd put money on it
> **ojo:** stamped on solana. receipt is in the card.
> **ojo:** priced it if anyone wants in. *[Yes · Fed cuts rates in December · 63¢ · invest 20 · fade 20]*

### 03 · squint — Editorial Newsprint

**Positioning:** *Look closer before money moves.*

**Mark: the vesica.** Two circles of radius 58, with centres 72 units apart, overlap in a horizontal almond (a vesica
piscis): a narrowed eye.
- Each circle's dotted arc becomes a lid, extended 7° past the corners so the lids cross like an engraver's line.
- Engraver's stipple (seeded Poisson-disk sampling, sparser toward the corners) fills the white of the eye.
- A solid pupil of radius 24 is clipped by both lids, which is what makes it a squint.
- **Mid cut:** larger, sparser dots.
- **Micro cut:** the almond as a solid stroke with the clipped pupil.

**Colour:**

| Role | Hex | Contrast |
| --- | --- | --- |
| Canvas | `#EEEAE0` (newsprint) | ink 13.6:1 |
| Surface | `#F8F5EE` | — |
| Ink | `#17202E` (ink navy) | — |
| Muted ink | `#565F6E` | 5.4:1 |
| Hairline | `#D7D0C1` | — |
| Gain | `#2E6A59` (verdigris) | 5.8:1 |
| Loss | `#9B4535` (oxide) | 5.9:1 |
| Primary action | `#1F386B`, paper label | 10.5:1 |
| Dark tile | `#17202E` | — |

**Type:** Newsreader (display serif) and IBM Plex Sans (body, with tabular figures for numerals).

**Dot pattern usage:**
- **Charts:** gridless engraved stipple, like a 19th-century share-price plate.
- **Receipts:** a stipple vignette behind the hash, with the date set as a dateline.
- **Motion:** the lids open from the almond, and the stipple settles in.

**Voice:**
> **you:** hedge a hawkish fed with gold and rates
> **squint:** built it. three holdings, a third each. nothing you named was left out.
> **squint:** min $15. say invest 90 to fill it.

> **squint:** receipt check. sam called nvda up on nov 18.
> **squint:** it's up 12% since. sam +$0.60, maya tracked it on paper.

### 04 · focal — Night Graphite (dark-first)

**Positioning:** *Where conviction comes into focus.*

**Mark: the phyllotaxis iris.**
- 300 dots on a golden-angle spiral (137.5°) at radius `47·√(i/n)`.
- Dot size grows outward and tapers at the rim.
- A clear ring separates the dots from a single sage focal dot, the pupil.
- **Mid cut:** 70 dots.
- **Micro cut:** six dots in a hexagon around the focal dot.

**Colour:**

| Role | Hex | Contrast |
| --- | --- | --- |
| Canvas | `#111312` | ink 15.4:1 |
| Surface | `#1A1D1B` | — |
| Ink | `#ECE9E1` | — |
| Muted ink | `#9A9C95` | 6.7:1 |
| Hairline | `#2C302D` | — |
| Gain | `#8DC6A0` (sage) | 8.7:1 |
| Loss | `#E2977C` (clay) | 7.2:1 |
| Primary action | `#CFE3BF` (pale sage), graphite label | 13.7:1 |
| Light tile | `#EFECE4`, pupil `#2F5A3E` | — |

**Type:** Inter Tight (display and body) and JetBrains Mono (numerals).

**Dot pattern usage:**
- **Charts:** columns of evenly spaced dots fading toward the baseline, like stars over a horizon.
- **Receipts:** a row of sage dots marks a confirmed fill.
- **Motion:** the spiral resolves from the edge inward, like a lens pulling focus.

**Voice:**
> **you:** invest 100
> **focal:** filled. five holdings, $19.78 each. $1.10 went to sol for network fees, and it stays yours.
> **focal:** portfolio shows it live. fold closes it.

> **dev:** sol clears 250 by new year, calling it
> **focal:** stamped on solana.
> **focal:** priced it if anyone wants in. *[Yes · SOL above $250 by Dec 31 · 41¢ · invest 20 · fade 20]*

---

## 4. Left out on purpose

- **No code, copy or asset renames.** `server/`, `web/` and the existing brand files are untouched until a name is
  chosen.
- **No custom-drawn wordmarks.** Each kit sets its name in its display face. Letterform tweaks come after selection.
- **No domain or handle availability checks, and no trademark clearance.** Both belong to the finalist only.
- **No expression set** (smirk, nod). The old expressions were tied to roasting. A calm agent needs at most a
  "filled" state, which can wait.
- All prices, odds and returns in the samples are illustrative.
