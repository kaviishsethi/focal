// The venue triptych: three glass instruments, one per way to invest, each a small working model in focal's dots.
//   Own it        a SOL dot horizon you can scrub by day (pointer, touch or arrow keys); a highlight wave runs the
//                 columns while a mouse rests on the card, and a luminous beacon glides from day to day
//   Long / short  a leverage control from 1x to 20x: exposure springs up as a wave and its figure rolls, while max loss
//                 stays locked at $20 and pulses a protective ring each time the leverage climbs
//   Real odds     a 10×10 matrix at 62¢: pick YES or NO and a diagonal ripple runs the dots to that side, with its
//                 payout rolling to the new figure
// Cards tilt toward a mouse (≤ 4°, spring settle) under a specular top edge that tracks it, and open a short "how it
// works". Every figure is an example and the shared caption says so; nothing here ticks or touches the network.
// Rolled figures keep only the current value as text (the leaving one is drawn from an attribute), so what a screen
// reader or a test reads is always the settled number.
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { motion, useSpring } from "motion/react";
import { SPRING_OBJECT, SPRING_UI } from "../lib/motion.ts";

/** Whether this pointer can hover and the visitor hasn't asked for less motion. */
function canTilt() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function VenueInteractive() {
  return (
    <>
      <ul className="vi-grid">
        <li>
          <PerpCard />
        </li>
        <li>
          <OddsCard />
        </li>
        <li>
          <SpotCard />
        </li>
      </ul>
      <p className="vi-caption">Example data · 7 Dec 2026. Live quotes in chat.</p>
    </>
  );
}

/**
 * A figure that rolls to its new value: the new one springs into the slot from below when it grows (above when it
 * shrinks) while the old one leaves the other way. Only the new one is text.
 */
function Roll({ value }: { value: string }) {
  const last = useRef(value);
  const [leaving, setLeaving] = useState<{ from: string; up: boolean } | null>(null);
  useLayoutEffect(() => {
    if (last.current === value) return;
    const num = (v: string) => parseFloat(v.replace(/[^\d.]/g, "")) || 0;
    setLeaving({ from: last.current, up: num(value) >= num(last.current) });
    last.current = value;
  }, [value]);
  // The leaving copy clears when its roll ends, or after a beat when nothing animates it.
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(() => setLeaving(null), 700);
    return () => window.clearTimeout(t);
  }, [leaving]);
  return (
    <span className="vi-roll" data-dir={leaving ? (leaving.up ? "up" : "down") : undefined}>
      <span key={value} className={leaving ? "vi-roll-in" : undefined}>
        {value}
      </span>
      {leaving && <span key={`${leaving.from}>${value}`} className="vi-roll-out" data-v={leaving.from} aria-hidden="true" onAnimationEnd={() => setLeaving(null)} />}
    </span>
  );
}

/** A glass instrument that leans toward the pointer (≤ 4° each way) and lights its rim where the pointer is. */
function TiltCard({ className, children }: { className?: string; children: ReactNode }) {
  const card = useRef<HTMLElement>(null);
  const rx = useSpring(0, SPRING_OBJECT);
  const ry = useSpring(0, SPRING_OBJECT);
  const allow = useRef(false);
  useEffect(() => {
    allow.current = canTilt();
  }, []);
  function onMove(e: PointerEvent<HTMLElement>) {
    const el = card.current;
    if (!el || e.pointerType !== "mouse" || !allow.current) return;
    const box = el.getBoundingClientRect();
    const px = (e.clientX - box.left) / box.width - 0.5;
    const py = (e.clientY - box.top) / box.height - 0.5;
    // Pressed (dragging a control): lean barely, so the control stays put under the pointer.
    const k = e.buttons ? 0.25 : 1;
    ry.set(px * 8 * k);
    rx.set(-py * 8 * k);
    el.style.setProperty("--mx", `${e.clientX - box.left}px`);
    el.style.setProperty("--my", `${e.clientY - box.top}px`);
  }
  function onLeave() {
    rx.set(0);
    ry.set(0);
  }
  return (
    <motion.article ref={card} className={`vi-card${className ? ` ${className}` : ""}`} style={{ rotateX: rx, rotateY: ry, transformPerspective: 1100 }} onPointerMove={onMove} onPointerLeave={onLeave}>
      {/* The machined top edge: a hairline of light that slides along it under the pointer. Out of flow. */}
      <span className="vi-specular" aria-hidden="true" />
      {children}
    </motion.article>
  );
}

/** A disclosure under each card: two plain sentences on how the venue works. */
function HowItWorks({ children }: { children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="vi-more" data-open={open || undefined}>
      <button type="button" className="vi-more-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <span>{open ? "Less" : "How it works"}</span>
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className="vi-more-body" id={id}>
        <p>{children}</p>
      </div>
    </div>
  );
}

// --- Own it: SOL, scrubbable by day --------------------------------------------------------------------------------

/** SOL's example close each day, 7 Nov to 7 Dec 2026. */
const SOL = [
  162.4, 164.1, 161.85, 160.2, 163.75, 166.3, 165.1, 168.9, 167.4, 170.25, 169.1, 172.8, 171.35, 168.7, 170.95, 174.2, 173.1, 176.85, 175.4, 178.1, 176.2,
  179.65, 181.3, 179.9, 182.75, 180.6, 183.1, 185.2, 183.7, 182.95, 184.6,
];
const SOL_LO = Math.min(...SOL);
const SOL_HI = Math.max(...SOL);
const SPOT_ROWS = 16;
const SPOT_W = SOL.length * 10;
const SPOT_H = SPOT_ROWS * 10 + 10;

function dayOf(i: number) {
  const d = new Date(Date.UTC(2026, 10, 7 + i));
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
const usd = (v: number) => `$${v.toFixed(2)}`;
const rowsAt = (v: number) => 2 + Math.round(((v - SOL_LO) / (SOL_HI - SOL_LO)) * (SPOT_ROWS - 2));

function SpotCard() {
  const last = SOL.length - 1;
  const [day, setDay] = useState(last);
  const [scrubbing, setScrubbing] = useState(false);
  const art = useRef<SVGSVGElement>(null);
  const price = SOL[day]!;
  const change = ((price - SOL[0]!) / SOL[0]!) * 100;

  function dayAt(clientX: number) {
    const box = art.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return day;
    return Math.max(0, Math.min(last, Math.round(((clientX - box.left) / box.width) * SPOT_W / 10 - 0.5)));
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const to = e.key === "ArrowRight" || e.key === "ArrowUp" ? day + 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? day - 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to === null) return;
    e.preventDefault();
    setDay(Math.max(0, Math.min(last, to)));
  }
  const crest = SOL.map((v, i) => [5 + i * 10, SPOT_H - 5 - (rowsAt(v) - 1) * 10] as const);

  return (
    <TiltCard className="vi-spot">
      <p className="vi-tag">Jupiter · spot</p>
      <div className="vi-viz">
        <div className="vi-readout" aria-hidden="true">
          <span className="vi-sym">SOL</span>
          <span className="vi-figure">{usd(price)}</span>
          <span className="vi-sub">
            <span className="tone-gain">{change >= 0 ? `▲ +${change.toFixed(1)}%` : `▼ −${(-change).toFixed(1)}%`}</span> · since {dayOf(0)} · {dayOf(day)}
          </span>
        </div>
        <div
          className="vi-scrub"
          role="slider"
          tabIndex={0}
          aria-label="SOL price by day"
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={day}
          aria-valuetext={`${dayOf(day)}: ${usd(price)}`}
          data-scrub={scrubbing || undefined}
          onKeyDown={onKey}
          onPointerMove={(e) => {
            setScrubbing(true);
            setDay(dayAt(e.clientX));
          }}
          onPointerDown={(e) => setDay(dayAt(e.clientX))}
          onPointerLeave={() => {
            setScrubbing(false);
            setDay(last);
          }}
        >
          <svg ref={art} className="vi-spot-art" viewBox={`0 0 ${SPOT_W} ${SPOT_H}`} aria-hidden="true">
            <polyline className="vi-spot-glow" points={crest.map((p) => p.join(",")).join(" ")} />
            <polyline className="vi-spot-line" points={crest.map((p) => p.join(",")).join(" ")} />
            {SOL.map((v, i) => {
              const rows = rowsAt(v);
              const on = i === day;
              return (
                <g key={i} className={on ? "vi-col vi-col-on" : "vi-col"} style={{ "--c": i } as CSSProperties}>
                  {Array.from({ length: rows }, (_, k) => {
                    const top = k === rows - 1;
                    return (
                      <circle
                        key={k}
                        className={top ? "vi-crest" : "vi-dot"}
                        cx={5 + i * 10}
                        cy={SPOT_H - 5 - k * 10}
                        r={3}
                        style={top ? undefined : ({ "--a": (0.14 + (0.5 * (k + 1)) / rows).toFixed(3) } as CSSProperties)}
                      />
                    );
                  })}
                </g>
              );
            })}
            {/* One beacon and one guide that glide between days, instead of a ring that jumps column to column. */}
            <g className="vi-guide-g" style={{ transform: `translateX(${5 + day * 10}px)` }}>
              <line className="vi-guide" x1={0} x2={0} y1={0} y2={SPOT_H} />
            </g>
            <g className="vi-beacon" style={{ transform: `translate(${crest[day]![0]}px, ${crest[day]![1]}px)` }}>
              <circle className="vi-beacon-halo" r={11} />
              <circle className="vi-beacon-ping" r={7} />
              <circle className="vi-ring" r={7} />
            </g>
          </svg>
        </div>
      </div>
      <h3 className="lp-h3">Plus spot crypto</h3>
      <p className="vi-copy">Hold SOL, JUP, WBTC, and top spot tokens straight in your own wallet.</p>
      <p className="venue-fact">
        <span className="num">10</span> curated tokens settled spot on-chain.
      </p>
      <HowItWorks>Jupiter routes the swap and the tokens settle to your non-custodial Privy wallet. Sell any time with a text.</HowItWorks>
    </TiltCard>
  );
}

// --- Long or short: leverage, with the loss locked ------------------------------------------------------------------

const LEVERAGE = [1, 2, 5, 10, 20] as const;
const COLLATERAL = 20;
const WAVE_COLS = 26;
const WAVE_ROWS = 10;
/** How many rows of exposure each leverage lights, above the one locked row of collateral. */
const WAVE_HEIGHT = [1.4, 2.6, 4.6, 6.8, 9] as const;

function waveRows(c: number, idx: number) {
  const h = WAVE_HEIGHT[idx]!;
  return Math.max(1, Math.min(WAVE_ROWS - 1, Math.round(h * (0.64 + 0.36 * Math.sin(c * 0.52 + 0.7)))));
}

function PerpCard() {
  const base = useId();
  const [idx, setIdx] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  const dragging = useRef(false);
  const lev = LEVERAGE[idx]!;
  // Each step up in leverage pulses a protective ring around the locked max loss: more exposure, the same loss.
  const [guard, setGuard] = useState(0);
  const was = useRef(idx);
  useEffect(() => {
    if (idx > was.current) setGuard((g) => g + 1);
    was.current = idx;
  }, [idx]);

  function idxAt(clientX: number) {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return idx;
    return Math.max(0, Math.min(LEVERAGE.length - 1, Math.floor(((clientX - box.left) / box.width) * LEVERAGE.length)));
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? LEVERAGE.length - 1 : step ? Math.max(0, Math.min(LEVERAGE.length - 1, idx + step)) : -1;
    if (to < 0) return;
    e.preventDefault();
    setIdx(to);
    radios.current[to]?.focus();
  }

  return (
    <TiltCard className="vi-perp">
      <p className="vi-tag">Phoenix · RWAs &amp; perps</p>
      <div className="vi-viz">
        <div className="vi-perp-read">
          <div>
            <span className="vi-label">Exposure</span>
            <span className="vi-figure vi-exposure" aria-live="polite">
              <Roll value={`$${COLLATERAL * lev}`} />
            </span>
            <span className="vi-sub">SOL long · ${COLLATERAL} at {lev}x</span>
          </div>
          <div className="vi-lock" data-guard={guard || undefined}>
            {guard > 0 && <span key={guard} className="vi-lock-ring" aria-hidden="true" />}
            <span className="vi-label">
              <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                <rect x="2" y="5.5" width="8" height="5.5" rx="1.4" fill="currentColor" />
                <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
              </svg>
              Max loss
            </span>
            <span className="vi-figure vi-locked">$20.00</span>
            <span className="vi-sub">isolated</span>
          </div>
        </div>
        <svg className="vi-wave" viewBox={`0 0 ${WAVE_COLS * 10} ${WAVE_ROWS * 10 + 14}`} aria-hidden="true">
          {Array.from({ length: WAVE_COLS }, (_, c) => {
            const lit = waveRows(c, idx);
            return (
              <g key={c}>
                {Array.from({ length: WAVE_ROWS }, (_, r) => (
                  <circle
                    key={r}
                    className={r === 0 ? "vi-w-floor" : r <= lit ? "vi-w-on" : "vi-w-off"}
                    cx={5 + c * 10}
                    cy={WAVE_ROWS * 10 + 9 - r * 10}
                    r={3}
                    style={{ "--c": c, "--r": r } as CSSProperties}
                  />
                ))}
              </g>
            );
          })}
          <line className="vi-w-limit" x1={0} x2={WAVE_COLS * 10} y1={WAVE_ROWS * 10 + 3} y2={WAVE_ROWS * 10 + 3} />
        </svg>
        <div
          ref={track}
          className="vi-lev"
          role="radiogroup"
          aria-label="leverage preview"
          onKeyDown={onKey}
          onPointerDown={(e) => {
            dragging.current = true;
            track.current?.setPointerCapture?.(e.pointerId);
            setIdx(idxAt(e.clientX));
          }}
          onPointerMove={(e) => dragging.current && setIdx(idxAt(e.clientX))}
          onPointerUp={() => {
            dragging.current = false;
          }}
          onPointerCancel={() => {
            dragging.current = false;
          }}
        >
          {LEVERAGE.map((l, i) => (
            <button
              key={l}
              ref={(el) => {
                radios.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={i === idx}
              tabIndex={i === idx ? 0 : -1}
              className="vi-lev-opt"
              onClick={() => setIdx(i)}
            >
              {i === idx && <motion.span layoutId={`${base}-lev`} className="vi-lev-thumb" transition={SPRING_UI} aria-hidden="true" />}
              <span className="vi-lev-label num">{l}x</span>
            </button>
          ))}
        </div>
      </div>
      <h3 className="lp-h3">Trade RWAs &amp; perps</h3>
      <p className="vi-copy">Long or short NVDA, TSLA, SPY, gold, FX, and BTC on isolated margin.</p>
      <p className="venue-fact">1x by default, up to 20x isolated where the market allows (stocks up to 10x).</p>
      <HowItWorks>Phoenix isolated margin: a position can only ever lose the collateral you confirm, whatever the leverage. Caps are set per market.</HowItWorks>
    </TiltCard>
  );
}

// --- Real-world odds: a 10×10 matrix at 62¢ -----------------------------------------------------------------------

const YES = 62;
const STAKE = 20;

function OddsCard() {
  const [side, setSide] = useState<"yes" | "no">("yes");
  const [preview, setPreview] = useState<"yes" | "no" | null>(null);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  const shown = preview ?? side;
  const price = shown === "yes" ? YES : 100 - YES;
  const payout = (STAKE * 100) / price;
  // Each change of side runs one diagonal ripple across the matrix; the attribute alternates so the wave restarts.
  const [ripple, setRipple] = useState(0);
  const was = useRef(shown);
  useEffect(() => {
    if (was.current === shown) return;
    was.current = shown;
    setRipple((r) => r + 1);
  }, [shown]);

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const to = e.key === "Home" ? "yes" : e.key === "End" ? "no" : side === "yes" ? "no" : "yes";
    setSide(to);
    radios.current[to === "yes" ? 0 : 1]?.focus();
  }

  return (
    <TiltCard className="vi-odds">
      <p className="vi-tag">Jupiter · prediction markets</p>
      <div className="vi-viz">
        <div className="vi-odds-body">
          <svg
            className="vi-matrix"
            viewBox="0 0 100 100"
            role="img"
            aria-label="Example: 62 in 100 odds"
            data-side={shown}
            data-ripple={ripple ? (ripple % 2 ? "a" : "b") : undefined}
          >
            {Array.from({ length: 100 }, (_, i) => {
              const yes = i < YES;
              const lit = shown === "yes" ? yes : !yes;
              const row = Math.floor(i / 10);
              const col = i % 10;
              return (
                <circle
                  key={i}
                  className={`${yes ? "dot-yes" : "dot-no"}${lit ? " dot-lit" : ""}`}
                  cx={5 + col * 10}
                  cy={5 + row * 10}
                  r={3.2}
                  style={{ "--d": shown === "yes" ? row + col : 18 - row - col } as CSSProperties}
                />
              );
            })}
          </svg>
          <div className="vi-odds-read">
            <span className="vi-sub">Fed cuts in December</span>
            <span className="vi-figure">
              <Roll value={`${price}¢`} />
            </span>
            <span className="vi-payout num">
              ${STAKE} → <Roll value={`$${payout.toFixed(2)}`} /> if {shown.toUpperCase()}
            </span>
          </div>
        </div>
        <div className="vi-sides" role="radiogroup" aria-label="odds side" onKeyDown={onKey}>
          {(["yes", "no"] as const).map((s, i) => (
            <button
              key={s}
              ref={(el) => {
                radios.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={side === s}
              tabIndex={side === s ? 0 : -1}
              className={`vi-side vi-side-${s}`}
              onClick={() => setSide(s)}
              onPointerEnter={(e) => e.pointerType === "mouse" && setPreview(s)}
              onPointerLeave={() => setPreview(null)}
            >
              {s.toUpperCase()} <span className="num">{s === "yes" ? YES : 100 - YES}¢</span>
            </button>
          ))}
        </div>
      </div>
      <h3 className="lp-h3">Trade prediction markets</h3>
      <p className="vi-copy">Take a position on Fed cuts, earnings, and macro events at live market odds.</p>
      <p className="venue-fact">
        Pays <span className="num">$1 or $0</span> at settlement.
      </p>
      <HowItWorks>Each contract pays $1 if its side happens and $0 if not. The price is the market&rsquo;s odds, in cents.</HowItWorks>
    </TiltCard>
  );
}
