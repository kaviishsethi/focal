// focal's dot language as small SVG pieces (docs/brand/BRAND_KIT.md §5). Every dot here carries data:
//   DotMix      an allocation strip: one dot per share, grouped by holding, toned by venue
//   OddsGrid    n of 100 filled, for an event's odds
//   DotRow      the confirmation row: one sage dot per leg that filled
//   VenueSpot · VenuePerp · VenueOdds   the landing's three venues, each a full-width 120px box of the same dots
// Every dot is r 3 on a 10 pitch, accent dots in sage (--gain). The words for each are the caller's `label`; the
// dots are one image to a screen reader. Each dot or column carries its place (--i, --c) so CSS can stagger it in.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import "./dots.css";

export type Venue = "spot" | "perp" | "event";

export interface MixPart {
  venue: Venue;
  weight: number;
}

const PITCH = 10;
const R = 3;

/** A dot's or column's place in its piece, for staggered motion in CSS. */
const at = (name: "--i" | "--c" | "--r", n: number) => ({ [name]: n }) as CSSProperties;

/** `count` dots split across `weights` by largest remainder, so they always add up. */
export function apportion(weights: readonly number[], count: number): number[] {
  const total = weights.reduce((a, b) => a + Math.max(0, b), 0);
  if (total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (Math.max(0, w) / total) * count);
  const out = exact.map(Math.floor);
  let left = count - out.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k]![1]]! += 1;
  return out;
}

/** An allocation strip: spot in ink, 1x perps in sage, events as pale-sage rings. A one-dot gap between holdings. */
export function DotMix({ parts, count = 30, label, className }: { parts: readonly MixPart[]; count?: number; label: string; className?: string }) {
  const sizes = apportion(
    parts.map((p) => p.weight),
    count,
  );
  const dots: { x: number; venue: Venue }[] = [];
  let x = R + 1;
  sizes.forEach((n, i) => {
    if (n === 0) return;
    if (dots.length) x += PITCH;
    for (let k = 0; k < n; k++, x += PITCH) dots.push({ x, venue: parts[i]!.venue });
  });
  const width = Math.max(x - PITCH + R + 1, 2 * R + 2);
  return (
    <svg className={`dots dot-mix${className ? ` ${className}` : ""}`} viewBox={`0 0 ${width} ${2 * R + 2}`} width={width} height={2 * R + 2} role="img" aria-label={label}>
      {dots.map((d, i) => (
        <circle key={i} className={`dot-${d.venue}`} cx={d.x} cy={R + 1} r={d.venue === "event" ? R - 0.6 : R} style={at("--i", i)} />
      ))}
    </svg>
  );
}

/**
 * n of 100: filled in pale sage from the top-left, the rest as quiet hairline dots. Each dot carries `--r`, its step
 * out from the top-left corner (0 to 18), for a ripple that runs the way the grid fills.
 */
export function OddsGrid({ filled, label, className }: { filled: number; label: string; className?: string }) {
  const n = Math.max(0, Math.min(100, Math.round(filled)));
  return (
    <svg className={`dots odds-grid${className ? ` ${className}` : ""}`} viewBox="0 0 100 100" role="img" aria-label={label}>
      {Array.from({ length: 100 }, (_, i) => (
        <circle key={i} className={i < n ? "dot-on" : "dot-off"} cx={5 + (i % 10) * 10} cy={5 + Math.floor(i / 10) * 10} r={R} style={at("--r", (i % 10) + Math.floor(i / 10))} />
      ))}
    </svg>
  );
}

/** The confirmation row: one pale-sage dot per filled leg. The words that read it back sit beside it. */
export function DotRow({ count, className }: { count: number; className?: string }) {
  const n = Math.max(1, count);
  const width = n * PITCH - (PITCH - 2 * R);
  return (
    <svg className={`dots dot-confirm${className ? ` ${className}` : ""}`} viewBox={`0 0 ${width} ${2 * R}`} width={width} height={2 * R} aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <circle key={i} cx={R + i * PITCH} cy={R} r={R} style={at("--i", i)} />
      ))}
    </svg>
  );
}

// --- The venues: one 120px-tall, full-width box each, redrawn to its width -------------------------------------

const VENUE_H = 120;

/** The box's width in CSS pixels, kept current. Before layout (and in jsdom) a typical column's 360. */
function useBoxWidth() {
  const ref = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(360);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

function VenueBox({ label, className, draw }: { label: string; className?: string; draw: (width: number) => ReactNode }) {
  const { ref, width } = useBoxWidth();
  return (
    <svg ref={ref} className={`dots venue-dots${className ? ` ${className}` : ""}`} viewBox={`0 0 ${width} ${VENUE_H}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={label}>
      {draw(width)}
    </svg>
  );
}

/** Columns on the 10 pitch across `width`, centred: each one's x. */
function columns(width: number): number[] {
  const n = Math.max(2, Math.floor((width - 2 * R) / PITCH) + 1);
  const left = (width - ((n - 1) * PITCH + 2 * R)) / 2 + R;
  return Array.from({ length: n }, (_, c) => left + c * PITCH);
}

/** `path` read straight between evenly spaced points at t (0..1), normalised to 0..1. */
function along(path: readonly number[], t: number): number {
  const lo = Math.min(...path);
  const hi = Math.max(...path);
  const at = t * (path.length - 1);
  const i = Math.min(path.length - 2, Math.floor(at));
  const v = path[i]! + (path[i + 1]! - path[i]!) * (at - i);
  return hi > lo ? (v - lo) / (hi - lo) : 0.5;
}

/** Spot: a rising horizon. Each column climbs to the price at its x; its crest dot is sage, the rest ink, fading down. */
export function VenueSpot({ path, label, className }: { path: readonly number[]; label: string; className?: string }) {
  return (
    <VenueBox
      label={label}
      className={className}
      draw={(width) => {
        const xs = columns(width);
        return xs.map((x, c) => {
          const rows = 3 + Math.round(along(path, c / (xs.length - 1)) * 8);
          return (
            <g key={c} className="spot-col" style={at("--c", c)}>
              {Array.from({ length: rows }, (_, k) => {
                const crest = k === rows - 1;
                return <circle key={k} className={crest ? "dot-perp spot-crest" : "dot-spot"} cx={x} cy={VENUE_H - R - 1 - k * PITCH} r={R} style={crest ? undefined : { opacity: 0.12 + (0.4 * (k + 1)) / rows }} />;
              })}
            </g>
          );
        });
      }}
    />
  );
}

const LONG = (c: number, n: number) => Math.max(1, Math.min(5, Math.round(2.4 + 1.4 * Math.sin(c * 0.55) + (1.6 * c) / n)));
const SHORT = (c: number) => Math.max(1, Math.min(5, Math.round(2.2 + 1.5 * Math.sin(c * 0.8 + 2.1))));

/** A 1x perp: mirrored columns across a midline, anchored to the shared 120px box bottom baseline. */
export function VenuePerp({ label, className }: { label: string; className?: string }) {
  const base = VENUE_H - R - 1;
  const mid = base - 5 * PITCH - 2;
  return (
    <VenueBox
      label={label}
      className={className}
      draw={(width) => {
        const xs = columns(width);
        return [
          <line key="mid" className="perp-mid" x1={0} x2={width} y1={mid} y2={mid} />,
          ...xs.flatMap((x, c) => [
            <g key={`l${c}`} className="perp-long" style={at("--c", c)}>
              {Array.from({ length: LONG(c, xs.length) }, (_, k) => (
                <circle key={k} className="dot-perp" cx={x} cy={mid - 6 - k * PITCH} r={R} />
              ))}
            </g>,
            <g key={`s${c}`} className="perp-short" style={at("--c", c)}>
              {Array.from({ length: SHORT(c) }, (_, k) => (
                <circle key={k} className="dot-spot" cx={x} cy={mid + 6 + k * PITCH} r={R} style={{ opacity: 0.45 }} />
              ))}
            </g>,
          ]),
        ];
      }}
    />
  );
}

/** An event's odds: 100 dots in a 20 by 5 grid filling the box down to the shared bottom baseline. The last filled dot,
    the market's frontier, carries a ring for CSS to pulse. */
export function VenueOdds({ filled, label, className }: { filled: number; label: string; className?: string }) {
  const n = Math.max(0, Math.min(100, Math.round(filled)));
  const rows = 5;
  const cols = 20;
  const rowStep = 20;
  const base = VENUE_H - R - 1;
  const top = base - (rows - 1) * rowStep;
  return (
    <VenueBox
      label={label}
      className={className}
      draw={(width) => {
        const step = (width - 2 * R) / (cols - 1);
        const place = (i: number) => ({ cx: R + Math.floor(i / rows) * step, cy: top + (i % rows) * rowStep });
        return [
          ...Array.from({ length: 100 }, (_, i) =>
            i < n ? <circle key={i} className="dot-on" {...place(i)} r={R} style={at("--i", i)} /> : <circle key={i} className="dot-off" {...place(i)} r={R} />,
          ),
          n > 0 && <circle key="ring" className="odds-ring" {...place(n - 1)} r={R} style={at("--i", n - 1)} />,
        ];
      }}
    />
  );
}

const VENUE_WORD: Record<Venue, string> = { spot: "spot", perp: "1x perp", event: "event" };

/** The words for a DotMix: "Allocation: 67% spot, 33% 1x perp". */
export function describeMix(parts: readonly MixPart[]): string {
  const total = parts.reduce((a, p) => a + Math.max(0, p.weight), 0);
  if (total <= 0) return "Allocation: nothing yet";
  const by = new Map<Venue, number>();
  for (const p of parts) by.set(p.venue, (by.get(p.venue) ?? 0) + Math.max(0, p.weight));
  return `Allocation: ${[...by].map(([v, w]) => `${Math.round((w / total) * 100)}% ${VENUE_WORD[v]}`).join(", ")}`;
}
