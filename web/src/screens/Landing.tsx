// The landing, in seven bands, each its own geometry, never two alike in a row:
//   1. the Aperture: a centred monument over the living iris field, with the glass chat stage rising out of it
//   2. a drifting ribbon of what focal does
//   3. the 24-hour radar (#how): a left-set head over a full-bleed glass chart of the day it texts first
//   4. the venue triptych (#venues): a centred head over three working instruments
//   5. the vault (#security): a split of the live policy check and what focal can't do, with the Access preview
//   6. the iris close, inside its aperture rings
//   7. the sculptural footer
// The page shares three bits of state: the stage's scene (the lead's rolling noun), its confirms (the field's focus
// pull), and the vault's switch (pausing the page's motion). Nothing here touches the network: every figure is an
// illustrative example, and says so. Nothing ever rests below full opacity: arrivals move, they don't fade from hidden.
// Motion is layered on top and never load-bearing: scroll stays native (the hero's depth reads the scroll, it never
// drives it), every loop rests off screen and under the vault's switch, and reduced motion gets still, whole frames.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";
import { AnimatePresence, motion, useScroll, useSpring, useTransform } from "motion/react";
import irisSrc from "../../../docs/brand/focal-mark-mid.svg";
import { ApertureField } from "../components/ApertureField.tsx";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { ChatStage, ThumbsUp } from "../components/ChatStage.tsx";
import { FocalIris } from "../components/FocalIris.tsx";
import { HorizonChart } from "../components/HorizonChart.tsx";
import { AccessSwitch, PolicyVault } from "../components/PolicyVault.tsx";
import { AssetLogo } from "../components/MarketChart.tsx";
import { MagneticLink, SiteNav } from "../components/SiteNav.tsx";
import { VenueInteractive } from "../components/VenueInteractive.tsx";
import { HORIZON_PITCH, horizonColumn, irisDots, ridge } from "../lib/dots.ts";
import { canMove, SPRING_OBJECT, SPRING_UI, useOnScreen, useReveal } from "../lib/motion.ts";
import "../landing.css";

export function Landing() {
  const [focus, setFocus] = useState(0);
  const [paused, setPaused] = useState(false);
  const [scene, setScene] = useState(0);
  const actions = useRef<HTMLDivElement>(null);
  const heroKey = useUnderNav(actions);
  return (
    <div className="lp brand brand-calm" data-paused={paused || undefined}>
      <div className="film-grain" aria-hidden="true" />
      <SiteNav quiet={heroKey} />
      <main id="main">
        <Hero actions={actions} focus={focus} paused={paused} scene={scene} onConfirm={() => setFocus((f) => f + 1)} onScene={setScene} />
        <Ribbon />
        <Radar />
        <ContrastStrip />
        <Venues />
        <Vault paused={paused} onPausedChange={setPaused} />
        <Close />
      </main>
      <BrandFooter illustrative />
    </div>
  );
}

/**
 * Whether `el` is on screen below the nav bar. True until measured (and without IntersectionObserver), so the first
 * paint has one lit key: the hero's.
 */
function useUnderNav(el: RefObject<Element | null>) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setOn(!!entry?.isIntersecting), { rootMargin: "-68px 0px 0px 0px" });
    io.observe(node);
    return () => io.disconnect();
  }, [el]);
  return on;
}

/**
 * Lift on arrival: a band below the fold waits a step down (never dimmed) and rises into place as it scrolls in. On
 * screen at load, without IntersectionObserver, or with reduced motion, it simply stands where it is.
 */
type Lift = "still" | "wait" | "go";
function useLift(el: RefObject<Element | null>): Lift {
  const [state, setState] = useState<Lift>("still");
  useEffect(() => {
    const node = el.current;
    if (!node || !canMove() || node.getBoundingClientRect().top < window.innerHeight * 0.9) return;
    setState("wait");
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setState("go");
        io.disconnect();
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [el]);
  return state;
}
const lifted = (s: Lift) => (s === "still" ? undefined : s);

/** Whether this browser gets the page's motion: false on first paint, in jsdom and under reduced motion. */
function useLive() {
  const [live, setLive] = useState(false);
  useEffect(() => setLive(canMove()), []);
  return live;
}

/** A spotlight group: the card under a mouse gets --mx/--my (px) for its rim light. rAF-throttled, mouse only. */
function useSpotlight(group: RefObject<HTMLElement | null>, selector: string) {
  useEffect(() => {
    const root = group.current;
    if (!root || !canMove()) return;
    let frame = 0;
    let last: globalThis.PointerEvent | null = null;
    const paint = () => {
      frame = 0;
      const e = last;
      const card = (e?.target as Element | null)?.closest<HTMLElement>(selector);
      if (!e || !card || !root.contains(card)) return;
      const box = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - box.left}px`);
      card.style.setProperty("--my", `${e.clientY - box.top}px`);
    };
    const onMove = (e: globalThis.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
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

// --- Band 1: the Aperture ----------------------------------------------------------------------------------------

/** The lead's rolling noun, one per stage scene: Invest, Analysts, Group call, Split. */
const NOUNS = ["RWAs & perps", "24/7 analysts", "prediction markets", "group tabs"] as const;

/** Curated live-market marks cycled in the hero pill (5 fixed icons, cached once, zero polling). */
const HERO_MARKS = [
  { symbol: "NVDA", name: "NVDA", tag: "RWA Perp", kind: "price" as const },
  { symbol: "XAU", name: "Gold", tag: "RWA Perp", kind: "price" as const },
  { symbol: "TSLA", name: "TSLA", tag: "RWA Perp", kind: "price" as const },
  { symbol: "FED", name: "Fed Odds", tag: "Prediction", kind: "event" as const },
  { symbol: "SOL", name: "SOL", tag: "Spot Crypto", kind: "price" as const },
] as const;

/** Compact optical glass pill cycling focal's flagship RWA, perp, event, and spot marks above the headline. */
function HeroTickerPill({ paused }: { paused: boolean }) {
  const pill = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(pill);
  const live = useLive();
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (!live || paused || !onScreen) return;
    const t = window.setInterval(() => setIdx((i) => (i + 1) % HERO_MARKS.length), 2800);
    return () => window.clearInterval(t);
  }, [live, paused, onScreen]);
  const item = HERO_MARKS[idx]!;
  return (
    <div ref={pill} className="lp-hero-pill" aria-hidden="true">
      <span className="lp-hero-pill-dot" />
      <span className="lp-hero-pill-slot">
        {live ? (
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={item.symbol}
              className="lp-hero-pill-item"
              initial={{ y: 18 }}
              animate={{ y: 0 }}
              exit={{ y: -18, transition: { duration: 0.14, ease: "easeIn" } }}
              transition={SPRING_UI}
            >
              <AssetLogo symbol={item.symbol} kind={item.kind} size={20} />
              <span className="lp-hero-pill-name">{item.name}</span>
              <span className="lp-hero-pill-sep">·</span>
              <span className="lp-hero-pill-tag">{item.tag}</span>
            </motion.span>
          </AnimatePresence>
        ) : (
          <span className="lp-hero-pill-item">
            <AssetLogo symbol={item.symbol} kind={item.kind} size={20} />
            <span className="lp-hero-pill-name">{item.name}</span>
            <span className="lp-hero-pill-sep">·</span>
            <span className="lp-hero-pill-tag">{item.tag}</span>
          </span>
        )}
      </span>
    </div>
  );
}

/** Words that rise one by one out of a mask, with real spaces between them so the heading reads as one sentence. */
function Words({ text, from = 0 }: { text: string; from?: number }) {
  return (
    <>
      {text.split(" ").map((w, i) => (
        <Fragment key={i}>
          {i > 0 && " "}
          <span className="kw">
            <span style={{ "--w": from + i } as CSSProperties}>{w}</span>
          </span>
        </Fragment>
      ))}
    </>
  );
}

/**
 * An odometer for one word: the new word rolls up into the slot while the old one leaves above it, and the slot eases
 * to the new width. Only the current word is text; the leaving one is drawn from an attribute, for the eye only.
 */
function Odometer({ word }: { word: string }) {
  const slot = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const last = useRef(word);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (last.current !== word) {
      setLeaving(last.current);
      last.current = word;
    }
    const w = text.current?.offsetWidth ?? 0;
    if (w > 0) setWidth(w);
  }, [word]);
  return (
    <span ref={slot} className="odo" style={width ? { width } : undefined}>
      <span key={word} ref={text} className={`odo-word${leaving ? " odo-in" : ""}`}>
        {word}
      </span>
      {leaving && <span key={`${leaving}>${word}`} className="odo-out" data-word={leaving} aria-hidden="true" onAnimationEnd={() => setLeaving(null)} />}
    </span>
  );
}

function Hero({
  actions,
  focus,
  paused,
  scene,
  onConfirm,
  onScene,
}: {
  actions: RefObject<HTMLDivElement | null>;
  focus: number;
  paused: boolean;
  scene: number;
  onConfirm: () => void;
  onScene: (i: number) => void;
}) {
  // Depth on scroll: the stage is the near plane and gains on the page a little as the hero leaves (the field, the far
  // plane, lags inside its own canvas). A transform read from native scroll; nothing listens for wheel or touch.
  const hero = useRef<HTMLElement>(null);
  const live = useLive();
  const { scrollYProgress } = useScroll({ target: hero, offset: ["start start", "end start"] });
  const near = useTransform(scrollYProgress, [0, 1], [0, -64]);
  return (
    <section ref={hero} className="lp-hero" aria-labelledby="lp-title">
      <ApertureField className="lp-aperture" pulseKey={focus} paused={paused} />
      <div className="lp-hero-inner wrap">
        <div className="lp-hero-copy" data-aperture-calm>
          <HeroTickerPill paused={paused} />
          <h1 id="lp-title" className="lp-display">
            <Words text="One contact for" />{" "}
            <em className="serif-accent">
              <Words text="all your money." from={3} />
            </em>
          </h1>
          <p className="lp-lead">
            focal lives in iMessage and Telegram, in DMs and group chats. One text away from your <Odometer word={NOUNS[scene] ?? NOUNS[0]} />.
          </p>
          <div ref={actions} className="lp-actions">
            <MagneticLink href="/setup" className="btn-primary">
              Text focal
            </MagneticLink>
            <a className="arrow-link lp-how" href="#how">
              See how it works ↓
            </a>
          </div>
        </div>
        <div className="lp-stage-wrap">
          <motion.div className="lp-stage-depth" style={live ? { y: near } : undefined}>
            <ChatStage className="lp-stage" anchor paused={paused} onConfirm={onConfirm} onScene={onScene} />
          </motion.div>
        </div>
      </div>
    </section>
  );
}

// --- Band 2: the ribbon ------------------------------------------------------------------------------------------

/** What focal does, drifting. No prices: nothing here is live. */
const FEED = [
  "Trade RWAs: NVDA, TSLA, gold & FX",
  "Long or short perps (up to 20x)",
  "Prediction markets at live odds",
  "Hold SOL & spot crypto on-chain",
  "24/7 NVDA analyst agent",
  "Group calls with receipts",
  "Confirm every dollar",
];

const MINI_IRIS = irisDots(26);
/** The iris as a 14px separator: geometry only, lit by its colour. */
function MiniIris() {
  return (
    <svg className="ribbon-iris" viewBox="0 0 100 100" width="14" height="14" aria-hidden="true">
      {MINI_IRIS.map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={d.r * 1.5} />
      ))}
      <circle className="ribbon-pupil" cx="50" cy="50" r="12" />
    </svg>
  );
}

/** Two copies of the list, so the drift loops seamlessly; the second is for the eye only. */
function Ribbon() {
  return (
    <div className="ribbon">
      <div className="ribbon-track">
        {[0, 1].map((copy) => (
          <ul key={copy} className="ribbon-run" aria-label={copy ? undefined : "What focal does"} aria-hidden={copy ? true : undefined}>
            {FEED.map((f) => (
              <li key={f}>
                <MiniIris />
                {f}
              </li>
            ))}
          </ul>
        ))}
      </div>
    </div>
  );
}

// --- Band 3: the 24-hour radar -----------------------------------------------------------------------------------

/** NVDA since entry over an example day, 9 AM to 9 AM, every 15 minutes: a quiet morning, the 12% climb to 2:18 PM, a
    drift back, then quiet hours. The 6:04 PM callout is a result focal texts about, not a move on this line. */
const DAY_HOURS = 24;
const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};
const DAY = Array.from({ length: DAY_HOURS * 4 + 1 }, (_, i) => {
  const t = i / 4;
  const drift = 0.7 * Math.sin(t * 1.3) + 0.45 * Math.sin(t * 3.1 + 1) + 0.25 * Math.sin(t * 7.3);
  return 100 + drift + 12 * smooth(3.4, 5.3, t) - 3 * smooth(5.6, 7.5, t);
});

const QUIET_FROM = 14 / DAY_HOURS; // 11 PM

const CALLOUTS = [
  { at: 5.3 / DAY_HOURS, onAxis: false, what: "+12% move check-in", time: "2:18 PM", line: "nvidia analyst — nvda is up 12% since entry (+$3.99)." },
  { at: 9.07 / DAY_HOURS, onAxis: true, what: "Event settled", time: "6:04 PM", line: "25 bps decrease resolved yes. sam +$5.00." },
] as const;

/** The axis: a label every six hours, each centred under its tick. */
const HOURS = ["9 AM", "3 PM", "9 PM", "3 AM", "9 AM"];

/** The clock time `nx` (0..1) of the way through the example day, to the series' 15 minutes: "2:15 PM". */
function clockAt(nx: number) {
  const mins = (9 * 60 + Math.round(nx * DAY_HOURS * 4) * 15) % (24 * 60);
  const h = Math.floor(mins / 60);
  return `${h % 12 || 12}:${String(mins % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** NVDA since entry at `nx`, to the whole percent: "+12%", "−1%", "0%". */
function sinceEntryAt(nx: number) {
  const v = Math.round(DAY[Math.round(nx * (DAY.length - 1))]! - 100);
  return v > 0 ? `+${v}%` : v < 0 ? `−${-v}%` : "0%";
}

/** The chart's column grid, read from the canvas: its size and pitch. Null until laid out (and in jsdom). */
type Grid = { width: number; height: number; pitch: number };
function useColumns(plot: RefObject<HTMLDivElement | null>) {
  const [grid, setGrid] = useState<Grid | null>(null);
  useLayoutEffect(() => {
    const el = plot.current?.querySelector("canvas");
    if (!el) return;
    const read = () => {
      const { width, height } = el.getBoundingClientRect();
      const pitch = parseFloat(getComputedStyle(el).getPropertyValue("--pitch")) || HORIZON_PITCH;
      if (width > 0 && height > 0)
        setGrid((g) => (g && g.width === width && g.height === height && g.pitch === pitch ? g : { width, height, pitch }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [plot]);
  /** The column nearest `nx`: its x in px (a percentage before layout) and its own place along the day. */
  const column = (nx: number) => {
    if (!grid) return { left: `${nx * 100}%`, x: 0, nx };
    const col = horizonColumn(grid.width, nx, grid.pitch);
    return { left: `${col.x}px`, x: col.x, nx: col.index / (col.cols - 1) };
  };
  return { column, grid };
}

/** The crest as the chart's trace draws it (midpoint quadratics through the column tops), as an SVG path in px. */
function crestPath({ width, height, pitch }: Grid) {
  const { cols } = horizonColumn(width, 0, pitch);
  const last = width - 10;
  const pts = Array.from({ length: cols }, (_, c) => [last - (cols - 1 - c) * pitch, height - ridge(DAY, c / (cols - 1)) * height] as const);
  const f = (n: number) => Math.round(n * 10) / 10;
  let d = `M${f(pts[0]![0])} ${f(pts[0]![1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i]!;
    const [nx, ny] = pts[i + 1]!;
    d += `Q${f(x)} ${f(y)} ${f((x + nx) / 2)} ${f((y + ny) / 2)}`;
  }
  return `${d}L${f(pts.at(-1)![0])} ${f(pts.at(-1)![1])}`;
}

/**
 * The signal comet: four front-aligned dashes on the crest (a wide halo, a tail, a bright core and a round head), so it
 * glows without a filter. Each travels by stroke-dashoffset alone, in path units of 1000: it rides the sweep's leading
 * edge as the chart draws in, then runs the day again every few seconds while the chart is on screen. At rest every
 * dash waits past the line's end, so there is nothing to see and nothing faded.
 */
const COMET = [
  { part: "halo", seg: 220 },
  { part: "tail", seg: 130 },
  { part: "core", seg: 44 },
  { part: "head", seg: 1 },
] as const;
const COMET_END = 1160;
function Comet({ grid }: { grid: Grid }) {
  const d = crestPath(grid);
  return (
    <svg className="day-comet" viewBox={`0 0 ${grid.width} ${grid.height}`} width={grid.width} height={grid.height} aria-hidden="true">
      {COMET.map(({ part, seg }) => (
        <path
          key={part}
          className={`day-comet-${part}`}
          d={d}
          pathLength={1000}
          style={{ strokeDasharray: `${seg} 4000`, "--run-from": seg, "--draw-from": seg - 120, "--run-to": seg - COMET_END } as CSSProperties}
        />
      ))}
    </svg>
  );
}

/** The check-in as it lands on your phone. Live, it drops in like a notification and the old one lifts away first. */
function DayNote({ callout, live }: { callout: (typeof CALLOUTS)[number]; live: boolean }) {
  return (
    <motion.span
      className="day-note"
      initial={live ? { y: 8, scale: 0.985 } : false}
      animate={{ y: 0, scale: 1 }}
      exit={live ? { y: -6, scale: 0.985, opacity: 0, transition: { duration: 0.13, ease: "easeIn" } } : undefined}
      transition={SPRING_UI}
    >
      <img className="day-note-avatar" src={irisSrc} alt="" width={30} height={30} />
      <span className="day-note-body">
        <span className="day-from">
          focal · <span className="num">{callout.time}</span>
        </span>
        <span className="day-bubble">{callout.line}</span>
      </span>
    </motion.span>
  );
}

function Radar() {
  const head = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const pillars = useRef<HTMLUListElement>(null);
  const rise = useLift(head);
  const sweep = useReveal(figure);
  const onScreen = useOnScreen(figure);
  const live = useLive();
  const { column, grid } = useColumns(plot);
  useSpotlight(pillars, ".lp-pillar");
  const [active, setActive] = useState(0);
  // The column under the pointer on the chart, and whether it is scrubbing right now.
  const [scrub, setScrub] = useState<{ nx: number; on: boolean }>({ nx: 0, on: false });
  const callout = CALLOUTS[active]!;
  const guide = column(scrub.nx);

  function scrubTo(e: PointerEvent<HTMLDivElement>) {
    const canvas = plot.current?.querySelector("canvas");
    // Over a callout, the pill takes over: the chart goes back to its check-in.
    if (!canvas || (e.target as Element).closest(".day-callout")) return setScrub((s) => (s.on ? { ...s, on: false } : s));
    const box = canvas.getBoundingClientRect();
    const nx = column(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))).nx;
    setScrub((s) => (s.on && s.nx === nx ? s : { nx, on: true }));
  }

  return (
    <section id="how" className="lp-band lp-band-deep" aria-labelledby="lp-how-title">
      <div ref={head} className="wrap lp-radar-head" data-lift={lifted(rise)}>
        <h2 id="lp-how-title" className="lp-h2">
          It watches the market.{" "}
          <span className="lp-line">
            And texts you <em className="serif-accent">first.</em>
          </span>
        </h2>
        <p className="lp-aside">focal checks in when a position moves 10% or an event settles. Never between 11 PM and 9 AM.</p>
      </div>
      <div className="lp-radar">
        <figure
          ref={figure}
          className="day"
          aria-label="An example day with focal"
          data-sweep={sweep === "still" ? undefined : sweep}
          data-comet={(sweep === "go" && onScreen) || undefined}
        >
          <div className="day-top">
            <p className="day-label">NVDA since entry</p>
            <p className="day-honest">Example data · 7 Dec 2026</p>
          </div>
          <div
            ref={plot}
            className="day-plot"
            data-scrub={scrub.on || undefined}
            onPointerMove={scrubTo}
            onPointerDown={scrubTo}
            onPointerLeave={() => setScrub((s) => ({ ...s, on: false }))}
          >
            <HorizonChart
              className="day-chart tone-gain"
              values={DAY}
              trace
              focus={scrub.on ? scrub.nx : callout.onAxis ? null : column(callout.at).nx}
              sweep={sweep}
              label="Example: NVDA since entry over one day, up 12% by 2:18 PM, with an event settling at 6:04 PM"
            />
            {live && grid && <Comet grid={grid} />}
            <div className="day-quiet" style={{ left: `${QUIET_FROM * 100}%` }}>
              <span className="day-quiet-pill">
                <svg className="day-moon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                  <path d="M13.2 10.4A5.6 5.6 0 0 1 5.6 2.8a5.6 5.6 0 1 0 7.6 7.6Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                </svg>
                <span className="day-quiet-name">Quiet hours</span>
                <span className="num">11 PM – 9 AM</span>
              </span>
            </div>
            <span className={`day-guide${scrub.nx > 0.72 ? " day-guide-flip" : ""}`} style={{ transform: `translateX(${guide.x}px)` }} aria-hidden="true">
              <span className="day-guide-tag num">
                {clockAt(guide.nx)} · {sinceEntryAt(guide.nx)}
              </span>
              <span className="day-guide-dot" style={{ "--crest": 1 - ridge(DAY, guide.nx) } as CSSProperties} />
            </span>
            {CALLOUTS.map((c, i) => (
              <div
                key={c.time}
                className={`day-mark day-mark-${i}${c.onAxis ? " day-mark-axis" : ""}`}
                style={{ left: column(c.at).left, "--crest": c.onAxis ? 1 : 1 - ridge(DAY, column(c.at).nx) } as CSSProperties}
              >
                <button
                  type="button"
                  className="day-callout"
                  aria-pressed={active === i}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onClick={() => setActive(i)}
                >
                  <span>{c.what}</span> <span className="num">{c.time}</span>
                </button>
                <span className="day-stem" aria-hidden="true" />
                {c.onAxis && <span className={`day-axis-ring${active === i ? " day-axis-ring-on" : ""}`} aria-hidden="true" />}
                {active === i && (
                  <span className="day-pulse" aria-hidden="true">
                    <span />
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="day-axis num" aria-hidden="true">
            {HOURS.map((h, i) => (
              <span key={i} style={{ left: `${(i / (HOURS.length - 1)) * 100}%` }}>
                {h}
              </span>
            ))}
          </div>
          <figcaption className="day-readout" aria-live="polite">
            {live ? (
              <AnimatePresence mode="wait" initial={false}>
                <DayNote key={active} callout={callout} live />
              </AnimatePresence>
            ) : (
              <DayNote key={active} callout={callout} live={false} />
            )}
          </figcaption>
        </figure>
      </div>
      <ul ref={pillars} className="wrap lp-pillars">
        <li className="lp-pillar">
          <PillarIcon kind="radar" />
          <h3 className="lp-h3">Your own AI analysts</h3>
          <p>Make focal your NVDA analyst or set a price trigger. It watches live markets and news, and texts you when it matters.</p>
        </li>
        <li className="lp-pillar">
          <PillarIcon kind="belief" />
          <h3 className="lp-h3">Beliefs into portfolios</h3>
          <p>Text what you believe about the world. focal researches the thesis, builds a real portfolio, and tracks every position.</p>
        </li>
        <li className="lp-pillar">
          <PillarIcon kind="split" />
          <h3 className="lp-h3">Everyday money, handled</h3>
          <p>Split dinner, track who owes whom, and settle up in USDC with a thumbs-up, in the same thread.</p>
        </li>
      </ul>
    </section>
  );
}

function PillarIcon({ kind }: { kind: "radar" | "belief" | "split" }) {
  return (
    <span className="lp-pillar-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {kind === "radar" && (
          <>
            <circle cx="12" cy="12" r="8.5" />
            <circle cx="12" cy="12" r="4.5" />
            <path d="M12 12 18 6" />
            <circle cx="12" cy="12" r="1.2" fill="currentColor" />
          </>
        )}
        {kind === "belief" && (
          <>
            <path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-7l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5Z" />
            <path d="M12 8.2v2.6M10.7 9.5h2.6" />
          </>
        )}
        {kind === "split" && (
          <>
            <path d="M12 20v-7M12 13 6.5 7.5M12 13l5.5-5.5" />
            <path d="M6.5 11V7.5H10M17.5 11V7.5H14" />
          </>
        )}
      </svg>
    </span>
  );
}

// --- Contrast strip: three verifiable architectural truths separating pillars from venues -----------------------

const CONTRAST = [
  {
    figure: "1 thread",
    body: "Other apps split RWAs, perps, prediction markets, and spot across four tabs. focal puts them in one iMessage or Telegram thread.",
  },
  {
    figure: "$0 unconfirmed",
    body: "No blind approvals, no autonomous drain, no hidden leverage. Nothing leaves your Privy wallet past the exact dollar you type.",
  },
  {
    figure: "100% isolated",
    body: "Long or short up to 20× on crypto & commodities (10× on stocks). Every trade is capped at the margin you put in—never your wallet.",
  },
] as const;

function ContrastStrip() {
  const ref = useRef<HTMLDivElement>(null);
  const rise = useLift(ref);
  return (
    <section className="lp-contrast" aria-label="Why focal">
      <div ref={ref} className="wrap" data-lift={lifted(rise)}>
        <dl className="lp-contrast-grid">
          {CONTRAST.map((item) => (
            <div key={item.figure} className="lp-contrast-cell">
              <dt className="lp-contrast-fig">{item.figure}</dt>
              <dd className="lp-contrast-body">{item.body}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

// --- Band 4: the venues ------------------------------------------------------------------------------------------

function Venues() {
  const head = useRef<HTMLDivElement>(null);
  const rise = useLift(head);
  return (
    <section id="venues" className="lp-band lp-venues" aria-labelledby="lp-venues-title">
      <div ref={head} className="wrap" data-lift={lifted(rise)}>
        <h2 id="lp-venues-title" className="lp-h2 lp-center">
          RWAs, perps, and <em className="serif-accent">prediction markets.</em> <span className="lp-line lp-soft">One wallet.</span>
        </h2>
        <VenueInteractive />
      </div>
    </section>
  );
}

// --- Band 5: the vault -------------------------------------------------------------------------------------------

function Vault({ paused, onPausedChange }: { paused: boolean; onPausedChange: (p: boolean) => void }) {
  const head = useRef<HTMLDivElement>(null);
  const rise = useLift(head);
  return (
    <section id="security" className="lp-band lp-band-deep lp-vault" aria-labelledby="lp-guard-title">
      <div ref={head} className="wrap lp-vault-grid" data-lift={lifted(rise)}>
        <div className="lp-vault-left">
          <h2 id="lp-guard-title" className="lp-h2">
            Every dollar approved by <em className="serif-accent">you.</em> <span className="lp-line lp-soft">Never a cent more.</span>
          </h2>
          <PolicyVault paused={paused} />
        </div>
        <div className="lp-vault-right">
          <h3 className="lp-h3 cant-title">What focal can’t do</h3>
          <ul className="cant">
            <li>Never places a trade you didn’t confirm.</li>
            <li>Never spends a cent past the amount you set.</li>
            <li>Never sends money to an address pasted in chat.</li>
            <li>
              <span>
                Never pays a friend without your <ThumbsUp className="cant-thumb" />
                <span className="calm-sr">thumbs-up</span> approval.
              </span>
            </li>
          </ul>
          <AccessSwitch paused={paused} onChange={onPausedChange} />
        </div>
      </div>
    </section>
  );
}

// --- Band 6: the iris close --------------------------------------------------------------------------------------

/** Lens-barrel ticks for the middle ring: 72, every fifth one longer. */
const TICKS = Array.from({ length: 72 }, (_, i) => {
  const a = (i / 72) * Math.PI * 2;
  const long = i % 5 === 0;
  const r1 = 75;
  const r2 = long ? 81 : 78;
  return { x1: 100 + r1 * Math.cos(a), y1: 100 + r1 * Math.sin(a), x2: 100 + r2 * Math.cos(a), y2: 100 + r2 * Math.sin(a), long };
});

/**
 * Aperture rings around the iris, a precision lens at rest: the tick barrel turns clockwise once every 44s and the
 * dashed outer ring counter-clockwise every 68s, both resting off screen. They counter the pointer's lean and the
 * barrel turns ±4° with it; aiming at the iris or the close's key pulls them concentric (the lean springs home) while
 * the CSS tightens them to 96% and lights the ticks.
 */
function ApertureRings({ tight }: { tight: boolean }) {
  const host = useRef<SVGSVGElement>(null);
  const spinning = useOnScreen(host);
  const turn = useSpring(0, SPRING_OBJECT);
  const ox = useSpring(0, SPRING_OBJECT);
  const oy = useSpring(0, SPRING_OBJECT);
  useEffect(() => {
    const el = host.current;
    if (!el || !canMove() || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let frame = 0;
    let last: globalThis.PointerEvent | null = null;
    const apply = () => {
      frame = 0;
      if (!last) return;
      if ((last.target as Element | null)?.closest?.(".lp-optic, .lp-close-actions .btn-primary")) {
        ox.set(0);
        oy.set(0);
        turn.set(0);
        return;
      }
      const box = el.getBoundingClientRect();
      const dx = last.clientX - (box.left + box.width / 2);
      const dy = last.clientY - (box.top + box.height / 2);
      const d = Math.hypot(dx, dy) || 1;
      const lean = Math.min(1, d / 700) * 7;
      ox.set((-dx / d) * lean);
      oy.set((-dy / d) * lean);
      turn.set(Math.max(-4, Math.min(4, (dx / window.innerWidth) * 8)));
    };
    const onMove = (e: globalThis.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      last = e;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [turn, ox, oy]);
  return (
    <svg
      ref={host}
      className={`lp-rings${tight ? " lp-rings-tight" : ""}`}
      viewBox="0 0 200 200"
      aria-hidden="true"
      data-spin={spinning || undefined}
    >
      <motion.g style={{ x: ox, y: oy }} className="lp-ring lp-ring-1">
        <circle cx="100" cy="100" r="61" />
      </motion.g>
      <motion.g style={{ rotate: turn }} className="lp-ring lp-ring-2">
        <g className="lp-ring-spin lp-ring-cw">
          {TICKS.map((t, i) => (
            <line key={i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} className={t.long ? "lp-tick-long" : undefined} />
          ))}
        </g>
      </motion.g>
      <motion.g style={{ x: ox, y: oy }} className="lp-ring lp-ring-3">
        <g className="lp-ring-spin lp-ring-ccw">
          <circle cx="100" cy="100" r="93" />
        </g>
      </motion.g>
    </svg>
  );
}

function Close() {
  const close = useRef<HTMLElement>(null);
  const rise = useLift(close);
  const [tight, setTight] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function lock() {
    if (!canMove()) return;
    setTight(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setTight(false), 620);
  }
  return (
    <section ref={close} className="lp-close" aria-labelledby="lp-close-title" data-lift={lifted(rise)}>
      <div className="lp-optic" onPointerDown={lock}>
        <ApertureRings tight={tight} />
        <FocalIris className="lp-iris" />
      </div>
      <h2 id="lp-close-title" className="lp-close-title">
        Where conviction comes into <em className="serif-accent">focus.</em>
      </h2>
      <div className="lp-close-actions">
        <MagneticLink href="/setup" className="btn-primary">
          Text focal
        </MagneticLink>
        <a className="arrow-link" href="/dashboard">
          Open dashboard →
        </a>
      </div>
    </section>
  );
}
