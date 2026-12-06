// A basket's payoff, Robinhood-style: drag, hover or arrow-key across the curve and the headline P&L rewrites itself
// for that move. x runs along the take's own axis (-40% against it to +60% its way), y is P&L at that point. The
// floor is the max loss: the amount called, never more.
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { breakeven, breakevenLabelLeft, pnlAt, signedUsd, usd } from "../lib/payoff.ts";
import type { PayoffView } from "../public-api.ts";
import "./brand.css";

const MIN = -40;
const MAX = 60;
const W = 1000;
const H = 300;

/** A move to the tenth with a true minus, signed from the rounded value: "+2.5%", "−1.2%", and "0%" for no move. */
function signedPct(movePct: number): string {
  const tenth = Math.round(movePct * 10) / 10;
  return `${tenth > 0 ? "+" : tenth < 0 ? "−" : ""}${Math.abs(tenth)}%`;
}

export function PayoffScrubber(props: {
  curve: PayoffView["curve"];
  maxLossUsd: number;
  /** Words for a point on the axis: "if nvda rises 20%". */
  describe: (movePct: number) => string;
  /** Where the figure rests when nobody's scrubbing. */
  restMove?: number;
}) {
  const binary = props.curve.kind === "binary";
  const points = useMemo(
    () =>
      props.curve.kind === "moves"
        ? props.curve.points
        : [
            { movePct: MIN, pnlUsd: props.curve.wrongUsd },
            { movePct: -0.001, pnlUsd: props.curve.wrongUsd },
            { movePct: 0, pnlUsd: props.curve.rightUsd },
            { movePct: MAX, pnlUsd: props.curve.rightUsd },
          ],
    [props.curve],
  );
  const rest = props.restMove ?? (binary ? 30 : 10);
  const [scrub, setScrub] = useState<number | null>(null);
  const activePointer = useRef<number | null>(null);
  const move = scrub ?? rest;
  const pnl = pnlAt(points, move);
  const figure = signedUsd(pnl);
  const ids = useId();

  const values = points.map((p) => p.pnlUsd);
  const bottom = Math.min(-props.maxLossUsd, ...values) * 1.12;
  const top = Math.max(props.maxLossUsd * 0.3, ...values) * 1.12;
  const x = (m: number) => ((m - MIN) / (MAX - MIN)) * W;
  const y = (p: number) => ((top - p) / (top - bottom)) * H;
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  const zeroY = y(0);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.movePct).toFixed(1)} ${y(p.pnlUsd).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points[points.length - 1]!.movePct)} ${zeroY} L${x(points[0]!.movePct)} ${zeroY} Z`;
  const even = binary ? null : breakeven(points);
  const evenAt = even === null ? null : x(even) / W;
  const plotRef = useRef<HTMLDivElement>(null);
  const evenRef = useRef<HTMLSpanElement>(null);
  const evenLabelRef = useRef<HTMLSpanElement>(null);
  const [evenLeft, setEvenLeft] = useState<number>();

  // Placed from measured widths, so the breakeven label stays inside the plot at any width.
  useLayoutEffect(() => {
    const plot = plotRef.current;
    const evenLine = evenRef.current;
    const label = evenLabelRef.current;
    if (evenAt === null || !plot || !evenLine || !label) return;
    // Layout widths to the fraction (offsetWidth rounds), and unscaled by any transform.
    const widthOf = (element: Element) => parseFloat(getComputedStyle(element).width);
    const place = () => {
      const width = widthOf(plot);
      if (!(width > 0)) return;
      const left = evenAt * width;
      // The label's own left counts from the line's right edge, just past its dash.
      const right = left + evenLine.clientLeft;
      setEvenLeft(breakevenLabelLeft({ left, right }, widthOf(label), width) - right);
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const resized = new ResizeObserver(place);
    resized.observe(plot);
    resized.observe(label);
    return () => resized.disconnect();
  }, [evenAt]);

  function fromPointer(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    const at = MIN + ((e.clientX - box.left) / box.width) * (MAX - MIN);
    setScrub(Math.round(Math.min(MAX, Math.max(MIN, at))));
  }

  function endGesture(e: PointerEvent<HTMLDivElement>) {
    if (e.pointerId !== activePointer.current) return;
    activePointer.current = null;
    setScrub(null);
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 };
    let next: number | null = null;
    if (e.key in steps) next = move + steps[e.key]!;
    else if (e.key === "Home") next = MIN;
    else if (e.key === "End") next = MAX;
    if (next === null) return;
    e.preventDefault();
    setScrub(Math.min(MAX, Math.max(MIN, next)));
  }

  return (
    <div className="payoff">
      <div className="payoff-readout" aria-live="polite">
        <p className={`payoff-figure num tone-${figure.tone}`}>
          {figure.tone === "flat" ? (
            figure.text
          ) : (
            <>
              <span className="payoff-arrow" aria-hidden="true">{figure.text.slice(0, 1)}</span>
              {figure.text.slice(2)}
            </>
          )}
        </p>
        <p className="payoff-caption">{props.describe(move)}</p>
      </div>
      <div
        ref={plotRef}
        className="payoff-plot"
        role="slider"
        tabIndex={0}
        aria-label="payoff by price move"
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={move}
        aria-valuetext={`${props.describe(move)}: ${figure.text}`}
        onPointerDown={(e) => {
          if (e.pointerType !== "mouse") {
            if (activePointer.current !== null) return;
            activePointer.current = e.pointerId;
          }
          e.currentTarget.setPointerCapture?.(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse" || e.pointerId === activePointer.current) fromPointer(e);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setScrub(null);
        }}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
        onLostPointerCapture={endGesture}
        onKeyDown={onKey}
        onBlur={() => {
          activePointer.current = null;
          setScrub(null);
        }}
      >
        {even !== null && (
          <span ref={evenRef} className="payoff-even" style={{ left: pct(x(even), W) }}>
            <span ref={evenLabelRef} className="payoff-even-label num" style={{ left: evenLeft }}>
              breakeven {signedPct(even)}
            </span>
          </span>
        )}
        <div className="payoff-field">
          <svg className="payoff-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <clipPath id={`${ids}up`}>
                <rect x="0" y="0" width={W} height={zeroY} />
              </clipPath>
              <clipPath id={`${ids}down`}>
                <rect x="0" y={zeroY} width={W} height={H - zeroY} />
              </clipPath>
            </defs>
            <path d={area} className="payoff-gain" clipPath={`url(#${ids}up)`} />
            <path d={area} className="payoff-loss" clipPath={`url(#${ids}down)`} />
            <line x1="0" x2={W} y1={zeroY} y2={zeroY} className="payoff-zero" />
            <line x1="0" x2={W} y1={y(-props.maxLossUsd)} y2={y(-props.maxLossUsd)} className="payoff-floor" />
            <path d={line} className="payoff-line" />
          </svg>
          <span className="payoff-floor-label num" style={{ top: pct(y(-props.maxLossUsd), H) }}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m8 2 4.5 2v3.5c0 2.6-1.7 4.5-4.5 6.5-2.8-2-4.5-3.9-4.5-6.5V4L8 2Z" /></svg>
            max loss {usd(props.maxLossUsd)}
          </span>
          <span className="payoff-cursor" style={{ left: pct(x(move), W) }} />
          <span className="payoff-dot" style={{ left: pct(x(move), W), top: pct(y(pnl), H) }} />
        </div>
      </div>
      <div className="payoff-axis num" aria-hidden="true">
        <span>{binary ? "it goes against the take" : "−40% against"}</span>
        {!binary && <span className="payoff-axis-zero">no move</span>}
        <span>{binary ? "the take comes true" : "+60% the take's way"}</span>
      </div>
    </div>
  );
}
