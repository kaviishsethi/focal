// The landing for an AI investor in iMessage, in six bands, each its own geometry: the split hero with the live chat
// stage, a drifting ribbon of what focal does, the day it texts first on a full-bleed horizon, the three ways to invest
// on hairlines, the confirm-only flow with what focal can't do, the iris close, and the footer. Nothing here touches the network: every figure is an
// illustrative example, and says so. Motion is progressive (lib/motion.ts): each band renders whole, and only a browser
// that can animate holds one back below the fold to bring it in.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { ChatStage, ThumbsUp } from "../components/ChatStage.tsx";
import { DotMix, DotRow, VenueOdds, VenuePerp, VenueSpot } from "../components/Dots.tsx";
import { FocalIris } from "../components/FocalIris.tsx";
import { HorizonChart } from "../components/HorizonChart.tsx";
import { SiteNav } from "../components/SiteNav.tsx";
import { HORIZON_PITCH, horizonColumn, ridge } from "../lib/dots.ts";
import { canMove, useOnScreen, useReveal, type Reveal } from "../lib/motion.ts";
import "../landing.css";

export function Landing() {
  return (
    <div className="lp brand brand-calm">
      <SiteNav />
      <main id="main">
        <Hero />
        <Ribbon />
        <Rhythm />
        <Venues />
        <Guard />
        <Close />
      </main>
      <BrandFooter illustrative />
    </div>
  );
}

/** A reveal as a data attribute: absent when there's nothing to do, so a still page carries no motion state. */
const stage = (r: Reveal) => (r === "still" ? undefined : r);

// --- Band 1: the hero and the live stage -------------------------------------------------------------------------

function Hero() {
  return (
    <section className="lp-hero wrap" aria-labelledby="lp-title">
      <div className="lp-hero-copy">
        <h1 id="lp-title" className="lp-display">
          <span>Invest and manage</span> <span className="lp-quiet">money by text.</span>
        </h1>
        <p className="lp-lead">Turn beliefs into portfolios, buy or short stocks and crypto, run 24/7 analyst agents, and split bills—right in iMessage.</p>
        <div className="lp-actions">
          <a className="btn-primary" href="/setup">
            Text focal
          </a>
          <a className="arrow-link" href="#how">
            See how it works ↓
          </a>
        </div>
      </div>
      <ChatStage className="lp-stage" />
    </section>
  );
}

// --- The ribbon: what focal works with, drifting -----------------------------------------------------------------

/** What you can do with focal, drifting. No prices: nothing here is live. */
const FEED = [
  "Turn a belief into a portfolio",
  "Buy or short NVDA",
  "Hold SOL outright",
  "Make focal your NVDA analyst",
  "Ping if SOL drops below $190",
  "Split dinner 4 ways",
  "You confirm every dollar",
];

/** Two copies of the list, so the drift loops seamlessly; the second is for the eye only. */
function Ribbon() {
  return (
    <div className="ribbon">
      <div className="ribbon-track">
        {[0, 1].map((copy) => (
          <ul key={copy} className="ribbon-run" aria-label={copy ? undefined : "What focal does"} aria-hidden={copy ? true : undefined}>
            {FEED.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ))}
      </div>
    </div>
  );
}

// --- Band 2: the day it speaks up --------------------------------------------------------------------------------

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

/** The chart's column grid, read from the canvas: its width and pitch. Null until laid out (and in jsdom). */
function useColumns(plot: RefObject<HTMLDivElement | null>) {
  const [grid, setGrid] = useState<{ width: number; pitch: number } | null>(null);
  useLayoutEffect(() => {
    const el = plot.current?.querySelector("canvas");
    if (!el) return;
    const read = () => {
      const width = el.getBoundingClientRect().width;
      const pitch = parseFloat(getComputedStyle(el).getPropertyValue("--pitch")) || HORIZON_PITCH;
      if (width > 0) setGrid((g) => (g && g.width === width && g.pitch === pitch ? g : { width, pitch }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [plot]);
  /** The column nearest `nx`: its x in px (a percentage before layout) and its own place along the day. */
  return (nx: number) => {
    if (!grid) return { left: `${nx * 100}%`, x: 0, nx };
    const col = horizonColumn(grid.width, nx, grid.pitch);
    return { left: `${col.x}px`, x: col.x, nx: col.index / (col.cols - 1) };
  };
}

function Rhythm() {
  const wrap = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const rise = useReveal(wrap);
  const sweep = useReveal(figure);
  const column = useColumns(plot);
  const [active, setActive] = useState(0);
  // The column under a mouse on the chart, and whether the pointer is scrubbing right now.
  const [scrub, setScrub] = useState<{ nx: number; on: boolean }>({ nx: 0, on: false });
  const callout = CALLOUTS[active]!;
  const guide = column(scrub.nx);

  function scrubTo(e: PointerEvent<HTMLDivElement>) {
    if (e.pointerType === "touch") return;
    const canvas = plot.current?.querySelector("canvas");
    // Over a callout, the pill takes over: the chart goes back to its check-in.
    if (!canvas || (e.target as Element).closest(".day-callout")) return setScrub((s) => (s.on ? { ...s, on: false } : s));
    const box = canvas.getBoundingClientRect();
    const nx = column(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))).nx;
    setScrub((s) => (s.on && s.nx === nx ? s : { nx, on: true }));
  }

  return (
    <section id="how" className="lp-band lp-band-surface" aria-labelledby="lp-how-title">
      <div ref={wrap} className="wrap" data-rise={stage(rise)}>
        <h2 id="lp-how-title" className="lp-h2 lp-head">
          It watches the market. <span className="lp-quiet">And texts you first.</span>
        </h2>
        <figure ref={figure} className="day" aria-label="An example day with focal" data-sweep={stage(sweep)}>
          <p className="day-label">NVDA since entry</p>
          <div ref={plot} className="day-plot" data-scrub={scrub.on || undefined} onPointerMove={scrubTo} onPointerLeave={() => setScrub((s) => ({ ...s, on: false }))}>
            <HorizonChart
              className="day-chart tone-gain"
              values={DAY}
              focus={scrub.on ? scrub.nx : callout.onAxis ? null : column(callout.at).nx}
              sweep={sweep}
              label="Example: NVDA since entry over one day, up 12% by 2:18 PM, with an event settling at 6:04 PM"
            />
            <div className="day-quiet" style={{ left: `${QUIET_FROM * 100}%` }}>
              <span>Quiet hours</span>
              <span className="num">11 PM – 9 AM</span>
            </div>
            <span className={`day-guide${scrub.nx > 0.72 ? " day-guide-flip" : ""}`} style={{ transform: `translateX(${guide.x}px)` }} aria-hidden="true">
              <span className="day-guide-tag num">
                {clockAt(guide.nx)} · {sinceEntryAt(guide.nx)}
              </span>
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
                {active === i && <span className="day-pulse" aria-hidden="true" />}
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
            <span className="day-from">
              focal · <span className="num">{callout.time}</span>
            </span>
            <span className="day-bubble">{callout.line}</span>
          </figcaption>
        </figure>
        <ul className="lp-rules">
          <li>
            <h3 className="lp-h3">Your own AI analysts</h3>
            <p>Make focal your NVDA analyst or set a price trigger. It watches live markets and news, and texts you when it matters.</p>
          </li>
          <li>
            <h3 className="lp-h3">Beliefs into portfolios</h3>
            <p>Text what you believe about the world. focal researches the thesis, builds a real portfolio, and tracks every position.</p>
          </li>
          <li>
            <h3 className="lp-h3">Everyday money, handled</h3>
            <p>Split dinner, track who owes whom, and settle up in USDC with a thumbs-up—in the same thread.</p>
          </li>
        </ul>
      </div>
    </section>
  );
}

// --- Band 3: the venues ------------------------------------------------------------------------------------------

const SPOT_PATH = [40, 41, 39.5, 42, 43.5, 42.8, 44, 46, 45.2, 47.5, 49, 48.1, 50.5, 52, 51.4, 53.8];

function Venues() {
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const rise = useReveal(wrap);
  const enter = useReveal(list);
  const live = useOnScreen(list);
  return (
    <section id="venues" className="lp-band" aria-labelledby="lp-venues-title">
      <div ref={wrap} className="wrap" data-rise={stage(rise)}>
        <h2 id="lp-venues-title" className="lp-h2 lp-head">
          Stocks, crypto, and live odds. <span className="lp-quiet">One wallet.</span>
        </h2>
        <ul ref={list} className="venues" data-enter={stage(enter)} data-live={live || undefined}>
          <li>
            <VenueSpot className="venue-art" path={SPOT_PATH} label="Example: a token's price rising over time" />
            <h3 className="lp-h3">Own crypto outright</h3>
            <p>Buy SOL, JUP, and top tokens directly in your own non-custodial wallet.</p>
            <p className="venue-fact">
              <span className="num">10 tokens</span> settled spot on-chain.
            </p>
          </li>
          <li>
            <VenuePerp className="venue-art" label="Long rises above the line, short falls below it" />
            <h3 className="lp-h3">Go long or short</h3>
            <p>Trade NVDA, TSLA, BTC, gold, and FX either way—1x by default, or isolated leverage when you choose.</p>
            <p className="venue-fact">
              Up to <span className="num">20x</span> isolated margin.
            </p>
          </li>
          <li>
            <VenueOdds className="venue-art" filled={62} label="Example: 62 in 100 odds" />
            <h3 className="lp-h3">Invest in real-world odds</h3>
            <p>Take a position on Fed cuts, earnings, and macro events at live market odds.</p>
            <p className="venue-fact">
              Pays <span className="num">$1 or $0</span> at settlement.
            </p>
          </li>
        </ul>
      </div>
    </section>
  );
}

// --- Band 4: confirm-only ----------------------------------------------------------------------------------------

/** How long one pass of the flow takes, start to settled: a replay waits for the last to finish. */
const FLOW_MS = 2400;

function Guard() {
  const wrap = useRef<HTMLDivElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  const rise = useReveal(wrap);
  const reveal = useReveal(flow);
  // Each replay remounts the flow, which restarts its animations from the top.
  const [pass, setPass] = useState(0);
  const lastPass = useRef(0);
  const state = pass > 0 ? "go" : stage(reveal);
  useEffect(() => {
    if (reveal === "go") lastPass.current = performance.now();
  }, [reveal]);

  function replay() {
    const now = performance.now();
    if (!canMove() || now - lastPass.current < FLOW_MS) return;
    lastPass.current = now;
    setPass((p) => p + 1);
  }

  return (
    <section id="security" className="lp-band lp-band-surface" aria-labelledby="lp-guard-title">
      <div ref={wrap} className="wrap" data-rise={stage(rise)}>
        <h2 id="lp-guard-title" className="lp-h2 lp-head">
          Every dollar approved by you. <span className="lp-quiet">Never a cent more.</span>
        </h2>
        <div ref={flow} key={pass} className="flow-wrap" data-flow={state} onPointerEnter={(e) => e.pointerType === "mouse" && replay()} onClick={replay}>
          <span className="flow-rail" aria-hidden="true">
            <span className="flow-travel">
              <DotRow count={3} />
            </span>
          </span>
          <ol className="flow" aria-label="How a trade goes through">
            <li>
              <span className="flow-art" aria-hidden="true">
                <span className="flow-card">
                  <DotMix parts={[{ venue: "spot", weight: 2 }, { venue: "perp", weight: 1 }]} count={9} label="" />
                  <span className="num">min $15</span>
                </span>
              </span>
              <h3 className="lp-h3">focal builds the trade</h3>
              <p>Every asset, weight, and max loss laid out before a dollar moves.</p>
            </li>
            <li>
              <span className="flow-art" aria-hidden="true">
                <span>
                  <span className="flow-bubble">invest 100</span>
                </span>
              </span>
              <h3 className="lp-h3">You confirm the amount</h3>
              <p>Reply with a number in chat, or confirm straight from your dashboard.</p>
            </li>
            <li>
              <span className="flow-art" aria-hidden="true">
                <span className="flow-sign num">
                  <span>$100.00 · signed</span>
                </span>
              </span>
              <h3 className="lp-h3">Your wallet enforces the cap</h3>
              <p>Non-custodial keys enforced to the exact dollar. Pause in one tap.</p>
            </li>
            <li>
              <span className="flow-art" aria-hidden="true">
                <span className="flow-fill">
                  <DotRow count={3} />
                  <span className="num">$99.82 filled</span>
                </span>
              </span>
              <h3 className="lp-h3">Settled to your wallet</h3>
              <p>Positions land directly in your wallet with an on-chain receipt.</p>
            </li>
          </ol>
        </div>
        <div className="guard-split">
          <h3 className="lp-h3 guard-title">What focal can’t do</h3>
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
          <PausePreview />
        </div>
      </div>
    </section>
  );
}

/** /access's switch row, drawn still: a picture of the control, never a switch that pretends to pause a wallet. The
    real one is behind the link. */
function PausePreview() {
  return (
    <div className="pause">
      <div className="pause-row">
        <span className="pause-what">
          <span className="pause-label">focal can sign</span>
          <span className="pause-state">Only on trades you confirm.</span>
        </span>
        <span className="switch" data-on="true" aria-hidden="true">
          <span className="switch-knob" />
        </span>
      </div>
      <a className="arrow-link pause-link" href="/access">
        Manage in Access →
      </a>
    </div>
  );
}

// --- Band 5: the close -------------------------------------------------------------------------------------------

function Close() {
  const close = useRef<HTMLElement>(null);
  const rise = useReveal(close);
  return (
    <section ref={close} className="lp-close wrap" aria-labelledby="lp-close-title" data-rise={stage(rise)}>
      <FocalIris className="lp-iris" />
      <h2 id="lp-close-title" className="lp-close-title">
        Your investing life, <span className="lp-quiet">one text away.</span>
      </h2>
      <div className="lp-close-actions">
        <a className="btn-primary" href="/setup">
          Text focal
        </a>
        <a className="arrow-link" href="/dashboard">
          Open dashboard →
        </a>
      </div>
    </section>
  );
}
