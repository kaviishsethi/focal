// The landing, in six bands, each its own geometry: the split hero with the live chat stage, the day focal speaks up
// on a full-bleed horizon, the three venues on hairlines, the confirm-only flow with what focal can't do, the iris
// close, and the footer. Nothing here touches the network: every figure is an illustrative example, and says so.
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { BrandFooter } from "../components/BrandFooter.tsx";
import { ChatStage, ThumbsUp } from "../components/ChatStage.tsx";
import { DotMix, DotRow, VenueOdds, VenuePerp, VenueSpot } from "../components/Dots.tsx";
import { FocalIris } from "../components/FocalIris.tsx";
import { HorizonChart } from "../components/HorizonChart.tsx";
import { SiteNav } from "../components/SiteNav.tsx";
import { ridge } from "../lib/dots.ts";
import "../landing.css";

export function Landing() {
  return (
    <div className="lp brand brand-calm">
      <SiteNav />
      <main id="main">
        <Hero />
        <Rhythm />
        <Venues />
        <Guard />
        <Close />
      </main>
      <BrandFooter illustrative />
    </div>
  );
}

/** True once `el` has been at least `ratio` in view. False with no IntersectionObserver (tests) or reduced motion. */
function useSeen(el: RefObject<HTMLElement | null>, ratio = 0.35) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = el.current;
    const reduce = typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!node || reduce || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => {
      if (entry && entry.intersectionRatio >= ratio) {
        setSeen(true);
        io.disconnect();
      }
    }, { threshold: [ratio] });
    io.observe(node);
    return () => io.disconnect();
  }, [el, ratio]);
  return seen;
}

// --- Band 1: the hero and the live stage -------------------------------------------------------------------------

function Hero() {
  return (
    <section className="lp-hero wrap" aria-labelledby="lp-title">
      <div className="lp-hero-copy">
        <h1 id="lp-title" className="lp-display">
          <span>One contact for</span> <span className="lp-quiet">all your money.</span>
        </h1>
        <p className="lp-lead">Build Solana portfolios, price group calls, and split bills with friends in iMessage. Nothing moves until you confirm.</p>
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
  { at: 5.3 / DAY_HOURS, onAxis: false, what: "+12% move check-in", time: "2:18 PM", line: "sam — nvda is up 12% since entry (+$3.99)." },
  { at: 9.07 / DAY_HOURS, onAxis: true, what: "Event settled", time: "6:04 PM", line: "25 bps decrease resolved yes. sam called it (+$5.00)." },
] as const;

/** The axis: a label every six hours, each centred under its tick. */
const HOURS = ["9 AM", "3 PM", "9 PM", "3 AM", "9 AM"];

function Rhythm() {
  const [active, setActive] = useState(0);
  const callout = CALLOUTS[active]!;
  return (
    <section id="how" className="lp-band lp-band-surface" aria-labelledby="lp-how-title">
      <div className="wrap">
        <h2 id="lp-how-title" className="lp-h2 lp-head">
          It texts you first. <span className="lp-quiet">Only when it matters.</span>
        </h2>
        <figure className="day" aria-label="An example day with focal">
          <p className="day-label">NVDA since entry</p>
          <div className="day-plot">
            <HorizonChart className="day-chart tone-gain" values={DAY} focus={callout.onAxis ? null : callout.at} label="Example: NVDA since entry over one day, up 12% by 2:18 PM, with an event settling at 6:04 PM" />
            <div className="day-quiet" style={{ left: `${QUIET_FROM * 100}%` }}>
              <span>Quiet hours</span>
              <span className="num">11 PM – 9 AM</span>
            </div>
            {CALLOUTS.map((c, i) => (
              <div
                key={c.time}
                className={`day-mark day-mark-${i}${c.onAxis ? " day-mark-axis" : ""}`}
                style={{ left: `${c.at * 100}%`, "--crest": c.onAxis ? 1 : 1 - ridge(DAY, c.at) } as CSSProperties}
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
            <h3 className="lp-h3">Moves</h3>
            <p>A 10% move on something you hold, at most once a day per portfolio.</p>
          </li>
          <li>
            <h3 className="lp-h3">Group calls</h3>
            <p>When the group’s argument goes quiet, focal prices the call once, then lets it go.</p>
          </li>
          <li>
            <h3 className="lp-h3">Bills and tabs</h3>
            <p>Splits dinner, tracks who owes whom, and settles in USDC when you approve.</p>
          </li>
        </ul>
      </div>
    </section>
  );
}

// --- Band 3: the venues ------------------------------------------------------------------------------------------

const SPOT_PATH = [40, 41, 39.5, 42, 43.5, 42.8, 44, 46, 45.2, 47.5, 49, 48.1, 50.5, 52, 51.4, 53.8];

function Venues() {
  return (
    <section id="venues" className="lp-band" aria-labelledby="lp-venues-title">
      <div className="wrap">
        <h2 id="lp-venues-title" className="lp-h2 lp-head">
          Three Solana venues. <span className="lp-quiet">One thread.</span>
        </h2>
        <ul className="venues">
          <li>
            <VenueSpot className="venue-art" path={SPOT_PATH} label="Example: a token's price rising over time" />
            <h3 className="lp-h3">Jupiter Spot</h3>
            <p>Own the token outright, in your own wallet.</p>
            <p className="venue-fact">
              <span className="num">10 tokens</span> on an allowlist, enforced at signing.
            </p>
          </li>
          <li>
            <VenuePerp className="venue-art" label="Long rises above the line, short falls below it" />
            <h3 className="lp-h3">Phoenix 1x Perps</h3>
            <p>Take a side on a price, long or short.</p>
            <p className="venue-fact">
              <span className="num">1x</span> exposure only. No leverage, ever.
            </p>
          </li>
          <li>
            <VenueOdds className="venue-art" filled={62} label="Example: 62 in 100 odds" />
            <h3 className="lp-h3">Jupiter Predictions</h3>
            <p>Call a yes-or-no event at the market’s odds.</p>
            <p className="venue-fact">
              Each contract settles to <span className="num">$1 or $0</span>.
            </p>
          </li>
        </ul>
      </div>
    </section>
  );
}

// --- Band 4: confirm-only ----------------------------------------------------------------------------------------

function Guard() {
  const flow = useRef<HTMLDivElement>(null);
  const seen = useSeen(flow);
  return (
    <section id="security" className="lp-band lp-band-surface" aria-labelledby="lp-guard-title">
      <div className="wrap">
        <h2 id="lp-guard-title" className="lp-h2 lp-head">
          Nothing moves without your word. <span className="lp-quiet">Not a cent past what you type.</span>
        </h2>
        <div ref={flow} className={`flow-wrap${seen ? " flow-run" : ""}`}>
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
              <h3 className="lp-h3">focal prices it</h3>
              <p>A card with every holding, its weight and the minimum.</p>
            </li>
            <li>
              <span className="flow-art" aria-hidden="true">
                <span className="flow-bubble">invest 100</span>
              </span>
              <h3 className="lp-h3">You type the amount</h3>
              <p>The number you type is the confirmation.</p>
            </li>
            <li>
              <span className="flow-art" aria-hidden="true">
                <span className="flow-sign num">$100.00 · signed</span>
              </span>
              <h3 className="lp-h3">Your wallet signs exactly that</h3>
              <p>A scoped Privy signer, capped at what you typed.</p>
            </li>
            <li>
              <span className="flow-art" aria-hidden="true">
                <span className="flow-fill">
                  <DotRow count={3} />
                  <span className="num">$99.82 filled</span>
                </span>
              </span>
              <h3 className="lp-h3">Solana settles it</h3>
              <p>The holdings land in your own wallet.</p>
            </li>
          </ol>
        </div>
        <div className="guard-split">
          <h3 className="lp-h3 guard-title">What focal can’t do</h3>
          <ul className="cant">
            <li>Fill a trade you didn’t confirm.</li>
            <li>Spend more than the amount you typed.</li>
            <li>Send money to an address someone types.</li>
            <li>
              <span>
                Pay a friend without your <ThumbsUp className="cant-thumb" />
                <span className="calm-sr">thumbs-up</span> on the readback.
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
          <span className="pause-state">Acting on your confirmed calls.</span>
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
  return (
    <section className="lp-close wrap" aria-labelledby="lp-close-title">
      <FocalIris className="lp-iris" />
      <h2 id="lp-close-title" className="lp-close-title">
        Where conviction comes into focus.
      </h2>
      <a className="btn-primary" href="/setup">
        Text focal
      </a>
    </section>
  );
}
