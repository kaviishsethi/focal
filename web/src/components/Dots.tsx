// focal's dot language as small SVG pieces (docs/brand/BRAND_KIT.md §5). Every dot here carries data:
//   DotMix     an allocation strip: one dot per share, grouped by holding, toned by venue
//   OddsGrid   n of 100 filled, for an event's odds
//   PerpPair   mirrored columns: long rises above the midline, short falls below it
//   DotRow     the confirmation row: one pale-sage dot per leg that filled
// The words for each are the caller's `label`; the dots are one image to a screen reader.
import "./dots.css";

export type Venue = "spot" | "perp" | "event";

export interface MixPart {
  venue: Venue;
  weight: number;
}

const PITCH = 10;
const R = 3;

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
        <circle key={i} className={`dot-${d.venue}`} cx={d.x} cy={R + 1} r={d.venue === "event" ? R - 0.6 : R} />
      ))}
    </svg>
  );
}

/** n of 100: filled in pale sage from the top-left, the rest as quiet hairline dots. */
export function OddsGrid({ filled, label, className }: { filled: number; label: string; className?: string }) {
  const n = Math.max(0, Math.min(100, Math.round(filled)));
  return (
    <svg className={`dots odds-grid${className ? ` ${className}` : ""}`} viewBox="0 0 100 100" role="img" aria-label={label}>
      {Array.from({ length: 100 }, (_, i) => (
        <circle key={i} className={i < n ? "dot-on" : "dot-off"} cx={5 + (i % 10) * 10} cy={5 + Math.floor(i / 10) * 10} r={3.1} />
      ))}
    </svg>
  );
}

/** Mirrored columns for a 1x perp: long climbs above the midline in sage, short drops below it in ink. */
export function PerpPair({ label, className }: { label: string; className?: string }) {
  const long = [2, 3, 3, 4, 5, 4, 6, 7];
  const short = [1, 2, 2, 3, 2, 4, 3, 5];
  const cols = long.length;
  const mid = 60;
  const step = 8;
  return (
    <svg className={`dots perp-pair${className ? ` ${className}` : ""}`} viewBox={`0 0 ${cols * 14} 120`} role="img" aria-label={label}>
      <line className="perp-mid" x1="0" x2={cols * 14} y1={mid} y2={mid} />
      {long.map((h, c) =>
        Array.from({ length: h }, (_, k) => <circle key={`l${c}-${k}`} className="dot-perp" cx={7 + c * 14} cy={mid - 7 - k * step} r={2.6} style={{ opacity: 0.35 + (0.65 * (k + 1)) / h }} />),
      )}
      {short.map((h, c) =>
        Array.from({ length: h }, (_, k) => <circle key={`s${c}-${k}`} className="dot-spot" cx={7 + c * 14} cy={mid + 7 + k * step} r={2.6} style={{ opacity: 0.2 + (0.5 * (k + 1)) / h }} />),
      )}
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
        <circle key={i} cx={R + i * PITCH} cy={R} r={R} />
      ))}
    </svg>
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
