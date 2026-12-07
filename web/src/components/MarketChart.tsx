// Official asset logos, 30D sparklines, and the scrubbable price chart for /dashboard.
// Every line here is a coloured stroke over a gradient that fades to nothing: never a closed outline. Lines are
// monotone cubic splines (no overshoot past the real highs and lows), so a smooth curve never invents a price.
import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { ChartPoint, ChartRange } from "../public-api.ts";

/** Official Phoenix CDN SVG logos for common markets when a feed entry omits logoUri (e.g. demo mode or older server). */
const KNOWN_LOGOS: Record<string, string> = {
  NVDA: "https://phoenixcdn.trade/logos/NVDA/625b14891bf1562684704d0f8f2b3b536b9ca13d2d2ae96f9094f0b728259f25.svg",
  SOL: "https://phoenixcdn.trade/logos/SOL/b82944495839f0a92b535eaa8923ea68283b875e8c444840b9eff4fac8819c01.svg",
  BTC: "https://phoenixcdn.trade/logos/BTC/29e92755162f3146841609e71d09b81142196df38b3d7301c82d4cb51dd692dd.svg",
  ETH: "https://phoenixcdn.trade/logos/ETH/b3e3b01e539aed5885ba95670767e8a88bb5c43f1db39c7cbeccec1aeb1899a7.svg",
  TSLA: "https://phoenixcdn.trade/logos/TSLA/c61faa4743f931d5bac1b24424d5be564dfb24e0e89ebfc03f636530ddba8f84.svg",
  AAPL: "https://phoenixcdn.trade/logos/AAPL/b051c10671321f665ba528b9ee32ad500c0410cf06d44e99a3fabdf6ecccacee.svg",
  MSFT: "https://phoenixcdn.trade/logos/MSFT/e27b41fe33090791593f1deeddb6a06b36333b49d02e71b9b31438ca704fc10b.svg",
  AMZN: "https://phoenixcdn.trade/logos/AMZN/e316d2239790f78864badf9166c53708b173115c12330697d076611694f36cf1.svg",
  META: "https://phoenixcdn.trade/logos/META/04607c98a1f50d10ec0f5473133e1c7547a73da45bb2e8ec64fbefdc731e2d2c.svg",
  SPY: "https://phoenixcdn.trade/logos/SPY/b063b0e5de7a638f097536717c268f682edb8a6b5586df74297e2952493806.svg",
  QQQ: "https://phoenixcdn.trade/logos/QQQ/b6b9c4be4f3d15cb5572b6134ad834ee71d4ea06adbdd0be2dd5b650bfa5a62.svg",
  GOLD: "https://phoenixcdn.trade/logos/GOLD/f745ce39bc4dac585e4b10077ff7c54e2f8192c0aa21b244e6122def06f9fe7e.svg",
  XAU: "https://phoenixcdn.trade/logos/GOLD/f745ce39bc4dac585e4b10077ff7c54e2f8192c0aa21b244e6122def06f9fe7e.svg",
  JUP: "https://phoenixcdn.trade/logos/JUP/83139e852e26e9d32c0c8d4c059697a55bc0ac35419187495c2e503602ee2112.svg",
};

export function logoUriFor(symbol: string, explicit?: string): string | null {
  if (explicit) return explicit;
  const upper = symbol.trim().toUpperCase().replace(/^K/, "");
  return KNOWN_LOGOS[symbol.trim().toUpperCase()] ?? KNOWN_LOGOS[upper] ?? null;
}

export function AssetLogo(props: { symbol: string; logoUri?: string; size?: number; kind?: "price" | "event" | "cash" }) {
  const size = props.size ?? 34;
  const [failed, setFailed] = useState(false);
  if (props.kind === "cash") {
    return (
      <span className="db-logo db-logo-mono db-logo-cash" style={{ width: size, height: size }} aria-hidden="true">
        <svg width={Math.round(size * 0.5)} height={Math.round(size * 0.5)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3v18" />
          <path d="M16.5 6.5H10a3 3 0 0 0 0 6h4a3 3 0 0 1 0 6H7" />
        </svg>
      </span>
    );
  }
  if (props.kind === "event") {
    return (
      <span className="db-logo db-logo-mono db-logo-event" style={{ width: size, height: size }} aria-hidden="true">
        <svg width={Math.round(size * 0.52)} height={Math.round(size * 0.52)} viewBox="0 0 20 20" fill="currentColor">
          {[0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => <circle key={`${r}${c}`} cx={4 + c * 6} cy={4 + r * 6} r="1.9" opacity={r * 3 + c < 5 ? 1 : 0.28} />))}
        </svg>
      </span>
    );
  }
  const src = failed ? null : logoUriFor(props.symbol, props.logoUri);
  if (src) {
    const inner = Math.round(size * 0.62);
    return (
      <span className="db-logo" style={{ width: size, height: size }} aria-hidden="true">
        <img src={src} alt="" width={inner} height={inner} loading="lazy" onError={() => setFailed(true)} />
      </span>
    );
  }
  return (
    <span className="db-logo db-logo-mono" style={{ width: size, height: size }} aria-hidden="true">
      {props.symbol.slice(0, 3).toUpperCase()}
    </span>
  );
}

/** A point on a curve, and the two control points of the cubic segment that arrives at it. */
export interface CurvePoint {
  x: number;
  y: number;
  /** Control points of the segment ending here (absent on the first point). */
  c?: readonly [number, number, number, number];
}

/**
 * A monotone cubic (Fritsch–Carlson) through `pts`, sorted by x: smooth, but never above or below its neighbours
 * between them, so a spline can't draw a high or a low that never traded.
 */
export function smoothCurve(pts: readonly (readonly [number, number])[]): CurvePoint[] {
  const n = pts.length;
  if (n === 0) return [];
  if (n < 3) return pts.map(([x, y], i) => (i === 0 ? { x, y } : { x, y, c: [pts[0]![0], pts[0]![1], x, y] as const }));
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1]![0] - pts[i]![0] || 1e-6);
    m.push((pts[i + 1]![1] - pts[i]![1]) / dx[i]!);
  }
  const t: number[] = [m[0]!];
  for (let i = 1; i < n - 1; i++) {
    const a = m[i - 1]!;
    const b = m[i]!;
    if (a * b <= 0) t.push(0);
    else {
      const w1 = 2 * dx[i]! + dx[i - 1]!;
      const w2 = dx[i]! + 2 * dx[i - 1]!;
      t.push((w1 + w2) / (w1 / a + w2 / b));
    }
  }
  t.push(m[n - 2]!);
  return pts.map(([x, y], i) => {
    if (i === 0) return { x, y };
    const [px, py] = pts[i - 1]!;
    const h = dx[i - 1]! / 3;
    return { x, y, c: [px + h, py + t[i - 1]! * h, x - h, y - t[i]! * h] as const };
  });
}

/** An SVG path through a curve's points. */
function pathOf(curve: readonly CurvePoint[]): string {
  return curve
    .map((p, i) => (i === 0 || !p.c ? `${i === 0 ? "M" : "L"}${r1(p.x)},${r1(p.y)}` : `C${r1(p.c[0])},${r1(p.c[1])} ${r1(p.c[2])},${r1(p.c[3])} ${r1(p.x)},${r1(p.y)}`))
    .join(" ");
}
const r1 = (v: number) => Math.round(v * 10) / 10;

/** A gradient ID safe inside url(#…) whatever shape React's useId takes. */
function useSvgId(prefix: string): string {
  return `${prefix}${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

/** A coloured spline over a soft fade, with a crisp dot on the last price. No outline, no axis: a glance. */
export function Sparkline(props: { prices: readonly number[]; positive: boolean; width?: number; height?: number }) {
  const id = useSvgId("spark");
  const w = props.width ?? 76;
  const h = props.height ?? 24;
  const pts = props.prices;
  if (pts.length < 2) return <span className="db-spark-empty" aria-hidden="true">—</span>;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  // Room for the end dot's halo on the right, and for the stroke at the top and bottom.
  const padX = 3.5;
  const padY = 3;
  const coords = pts.map((v, i) => [(i / (pts.length - 1)) * (w - padX), h - padY - ((v - min) / span) * (h - padY * 2)] as const);
  const curve = smoothCurve(coords);
  const line = pathOf(curve);
  const end = coords.at(-1)!;
  const area = `${line} L${r1(end[0])},${h} L0,${h} Z`;
  const tone = props.positive ? "var(--gain)" : "var(--loss)";
  return (
    <svg className={`db-spark ${props.positive ? "db-spark-up" : "db-spark-down"}`} width={w} height={h} viewBox={`0 0 ${w} ${h}`} fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={tone} stopOpacity="0.28" />
          <stop offset="70%" stopColor={tone} stopOpacity="0.05" />
          <stop offset="100%" stopColor={tone} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} stroke="none" />
      <path d={line} fill="none" stroke={tone} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={end[0]} cy={end[1]} r="3.6" fill={tone} fillOpacity="0.18" stroke="none" />
      <circle cx={end[0]} cy={end[1]} r="1.9" fill={tone} stroke="none" />
    </svg>
  );
}

/** "$199.80", "$96,400", "$0.8123". */
function fmtPrice(v: number): string {
  if (v >= 1000) return `$${v.toLocaleString("en-US", { maximumFractionDigits: v >= 10_000 ? 0 : 2, minimumFractionDigits: v >= 10_000 ? 0 : 2 })}`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toLocaleString("en-US", { maximumSignificantDigits: 4 })}`;
}

/** An axis tick: no more digits than the step between ticks needs. */
function fmtTick(v: number, step: number): string {
  const digits = step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step)));
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function fmtWhen(t: number, range: ChartRange): string {
  const d = new Date(t);
  if (range === "1D") return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (range === "1Y" || range === "ALL") return d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** "+12.4%", "−3.1%", "0%". */
function fmtPct(v: number): string {
  const r = Math.round(v * 10) / 10;
  if (r === 0) return "0%";
  return `${r > 0 ? "+" : "−"}${Math.abs(r)}%`;
}

/** At most four round ticks inside [lo, hi]. */
function niceTicks(lo: number, hi: number): { ticks: number[]; step: number } {
  const span = hi - lo || Math.abs(hi) * 0.02 || 1;
  const rough = span / 3;
  const mag = 10 ** Math.floor(Math.log10(rough));
  let step = ([1, 2, 2.5, 5, 10].find((s) => s * mag >= rough) ?? 10) * mag;
  let ticks: number[] = [];
  for (let k = 0; k < 3; k++) {
    ticks = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
    if (ticks.length <= 4) break;
    step *= 2;
  }
  return { ticks, step };
}

/** The element's width, kept current; 680 before layout and where there's no layout (jsdom). */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(680);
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

/** A focal moment on the chart: a fill the member made, or a text one of their agents sent. */
export interface ChartMarker {
  t: number;
  kind: "fill" | "alert";
  /** What it was, read in the scrub pill: "You bought · $20", "Agent texted · “…”". */
  label: string;
}

const GUTTER = 66;
const TOP = 18;
const FOOT = 30;

/**
 * The asset page's price chart: a luminous spline over a gradient that fades to the floor, a dashed line at the
 * range's first price, at most four round price ticks in a gutter the line never crosses, and focal's own moments as
 * iris dots on the line. Hover or drag (mouse, pen or touch) and a crosshair rides the line with a glass pill reading
 * "$199.80 · Dec 6 · +12.4%"; `onHover` tells the page so its headline price follows. The line draws in on each
 * range, then its last price lights as a beacon; while scrubbing, the crosshair, the lit point and the pill glide
 * to each price on a short spring rather than jumping (all of it still under reduced motion).
 */
export function PriceAreaChart(props: {
  points: readonly ChartPoint[];
  range: ChartRange;
  positive: boolean;
  label: string;
  onHover?: (point: ChartPoint | null) => void;
  markers?: readonly ChartMarker[];
}) {
  const fade = useSvgId("area");
  const { ref, width } = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const touch = useRef<number | null>(null);
  const { points, range } = props;
  if (points.length < 2) return null;

  const height = width < 520 ? 228 : 300;
  const right = Math.max(120, width - GUTTER);
  const bottom = height - FOOT;
  const plotH = bottom - TOP;

  const prices = points.map((p) => p.price);
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const pad = (hi - lo) * 0.12 || hi * 0.02 || 1;
  const min = lo - pad;
  const max = hi + pad;
  const span = max - min || 1;
  const xOf = (i: number) => (i / (points.length - 1)) * right;
  const yOf = (v: number) => TOP + (1 - (v - min) / span) * plotH;

  const coords = points.map((p, i) => [xOf(i), yOf(p.price)] as const);
  const line = pathOf(smoothCurve(coords));
  const area = `${line} L${r1(right)},${bottom} L0,${bottom} Z`;
  const tone = props.positive ? "var(--gain)" : "var(--loss)";
  const first = points[0]!.price;
  // Ticks anywhere in the padded field, so a narrow range still gets three of them.
  const { ticks, step } = niceTicks(min, max);
  const xIdx = [...new Set([0, Math.round((points.length - 1) / 2), points.length - 1])];

  const t0 = points[0]!.t;
  const t1 = points.at(-1)!.t;
  const nearest = (t: number) => {
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i]!.t - t) < Math.abs(points[best]!.t - t)) best = i;
    return best;
  };
  const marks = (props.markers ?? []).filter((m) => m.t >= t0 && m.t <= t1).map((m) => ({ ...m, i: nearest(m.t) }));

  const active = at ?? points.length - 1;
  const [ax, ay] = coords[active]!;
  const point = points[active]!;
  const here = marks.filter((m) => Math.abs(m.i - active) <= Math.max(1, Math.round(points.length / 60)));

  function scrubTo(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const nx = Math.min(1, Math.max(0, ((e.clientX - box.left) / box.width) * (width / right)));
    const i = Math.round(nx * (points.length - 1));
    if (i === at) return;
    setAt(i);
    props.onHover?.(points[i] ?? null);
  }
  function clear() {
    touch.current = null;
    setAt(null);
    props.onHover?.(null);
  }

  // The pill rides the top of the plot beside the crosshair, flipping to its left past 70% so it never leaves the chart.
  // Positions are transforms, so the glide between prices never lays the page out again.
  const flip = ax / width > 0.7;
  const drawKey = `${range}${points.length}`;

  return (
    <div ref={ref} className={`pc${at !== null ? " pc-on" : ""}`}>
      <svg
        className="db-area-chart"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={props.label}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse") return;
          touch.current = e.pointerId;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          scrubTo(e);
        }}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse" || e.pointerId === touch.current) scrubTo(e);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") clear();
        }}
        onPointerUp={(e) => e.pointerId === touch.current && clear()}
        onPointerCancel={clear}
      >
        <defs>
          <linearGradient id={fade} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={tone} stopOpacity="0.3" />
            <stop offset="45%" stopColor={tone} stopOpacity="0.1" />
            <stop offset="100%" stopColor={tone} stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((v) => (
          <g key={v} className="pc-grid">
            <line x1="0" x2={right} y1={yOf(v)} y2={yOf(v)} />
            <text x={right + 12} y={yOf(v) + 4}>
              {fmtTick(v, step)}
            </text>
          </g>
        ))}
        <line className="pc-base" x1="0" x2={right} y1={yOf(first)} y2={yOf(first)} />
        <path key={`a${drawKey}`} className="pc-area" d={area} fill={`url(#${fade})`} stroke="none" />
        <path key={`g${drawKey}`} className="pc-glow" d={line} pathLength={1} fill="none" stroke={tone} />
        <path key={`l${drawKey}`} className="pc-line" d={line} pathLength={1} fill="none" stroke={tone} />
        {marks.map((m) => (
          <g key={`${m.kind}${m.t}`} className={`pc-mark pc-mark-${m.kind}`} transform={`translate(${r1(coords[m.i]![0])} ${r1(coords[m.i]![1])})`}>
            <circle r="7" />
            <circle r="2.4" className="pc-mark-core" />
          </g>
        ))}
        {at !== null && <line className="pc-cross" x1={0} x2={0} y1={TOP - 6} y2={bottom} style={{ transform: `translateX(${r1(ax)}px)` }} />}
        <g key={`h${drawKey}`} className="pc-head" style={{ transform: `translate(${r1(ax)}px, ${r1(ay)}px)` }}>
          <circle className="pc-ring" r="6" fill="none" stroke={tone} />
          <circle className="pc-halo" r="9" fill={tone} stroke="none" />
          <circle className="pc-dot" r="4.5" fill={tone} />
        </g>
        {xIdx.map((i, k) => (
          <text key={i} className="pc-x" x={xOf(i)} y={height - 9} textAnchor={k === 0 ? "start" : k === xIdx.length - 1 ? "end" : "middle"}>
            {fmtWhen(points[i]!.t, range)}
          </text>
        ))}
      </svg>
      {at !== null && (
        <div className={`pc-pill${flip ? " pc-pill-flip" : ""}`} style={{ translate: `${r1(ax)}px 0` }} aria-hidden="true">
          <span className="pc-pill-main num">
            {fmtPrice(point.price)} · {fmtWhen(point.t, range)} · <span className={point.price >= first ? "tone-gain" : "tone-loss"}>{fmtPct(((point.price - first) / first) * 100)}</span>
          </span>
          {here.map((m) => (
            <span key={`${m.kind}${m.t}`} className={`pc-pill-mark pc-pill-${m.kind}`}>
              {m.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
