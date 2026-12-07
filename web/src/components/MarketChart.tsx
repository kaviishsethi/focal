// Official asset logos, 30D sparklines, and interactive historical price area charts for /dashboard.
import { useId, useState, type PointerEvent } from "react";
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
      <span className="db-logo db-logo-mono" style={{ width: size, height: size }} aria-hidden="true">
        <svg width={Math.round(size * 0.5)} height={Math.round(size * 0.5)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <line x1="12" y1="2" x2="12" y2="22" />
          <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
        </svg>
      </span>
    );
  }
  if (props.kind === "event") {
    return (
      <span className="db-logo db-logo-mono db-logo-event" style={{ width: size, height: size }} aria-hidden="true">
        YES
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

export function Sparkline(props: { prices: readonly number[]; positive: boolean; width?: number; height?: number }) {
  const id = useId();
  const w = props.width ?? 76;
  const h = props.height ?? 24;
  const pts = props.prices;
  if (pts.length < 2) return <span className="db-spark-empty" aria-hidden="true">—</span>;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const padY = 2.5;
  const coords = pts.map((v, i) => {
    const x = (i / (pts.length - 1)) * w;
    const y = h - padY - ((v - min) / span) * (h - padY * 2);
    return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const;
  });
  const line = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  const area = `${line} L${w},${h} L0,${h} Z`;
  const stroke = props.positive ? "var(--gain)" : "var(--loss)";
  return (
    <svg className="db-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.18" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} />
      <path d={line} stroke={stroke} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function formatAxisPrice(v: number): string {
  if (v >= 1000) return `$${Math.round(v).toLocaleString("en-US")}`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toFixed(4)}`;
}

function formatPointDate(t: number, range: ChartRange): string {
  const d = new Date(t);
  if (range === "1D") return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (range === "1Y" || range === "ALL") return d.toLocaleDateString("en-US", { month: "short", year: "2-digit" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function PriceAreaChart(props: {
  points: readonly ChartPoint[];
  range: ChartRange;
  positive: boolean;
  label: string;
  onHover?: (point: ChartPoint | null) => void;
}) {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const { points, range } = props;
  if (points.length < 2) return null;

  const width = 680;
  const height = 248;
  const right = width - 72;
  const top = 14;
  const bottom = height - 28;
  const chartW = right;
  const chartH = bottom - top;

  const values = points.map((p) => p.price);
  const minRaw = Math.min(...values);
  const maxRaw = Math.max(...values);
  const pad = (maxRaw - minRaw) * 0.14 || maxRaw * 0.02 || 1;
  const min = minRaw - pad;
  const max = maxRaw + pad;
  const span = max - min || 1;

  const coords = points.map((p, i) => {
    const x = (i / (points.length - 1)) * chartW;
    const y = bottom - ((p.price - min) / span) * chartH;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), point: p };
  });

  const line = coords.map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  const area = `${line} L${coords.at(-1)!.x},${bottom} L0,${bottom} Z`;
  const stroke = props.positive ? "var(--gain)" : "var(--loss)";
  const prevY = coords[0]!.y;
  const active = hoverIdx !== null ? coords[hoverIdx]! : coords.at(-1)!;

  const yTicks = [0, 0.33, 0.66, 1].map((t) => ({
    y: Number((top + t * chartH).toFixed(1)),
    label: formatAxisPrice(min + (1 - t) * span),
  }));

  const xIndices = [0, Math.floor((points.length - 1) * 0.25), Math.floor((points.length - 1) * 0.5), Math.floor((points.length - 1) * 0.75), points.length - 1];
  const uniqueX = [...new Set(xIndices)];

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (e.clientX - rect.left) / (rect.width * (chartW / width));
    const clamped = Math.max(0, Math.min(1, ratio));
    const idx = Math.round(clamped * (points.length - 1));
    setHoverIdx(idx);
    props.onHover?.(points[idx] ?? null);
  }

  function onLeave() {
    setHoverIdx(null);
    props.onHover?.(null);
  }

  return (
    <svg
      className="db-area-chart"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={props.label}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.18" />
          <stop offset="85%" stopColor={stroke} stopOpacity="0.02" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      {yTicks.map((tick) => (
        <g key={tick.y}>
          <line x1="0" y1={tick.y} x2={right} y2={tick.y} stroke="#1f2320" strokeWidth="1" />
          <text x={right + 10} y={tick.y + 4} fill="var(--ink-2)" fontFamily="var(--font-num)" fontSize="13">
            {tick.label}
          </text>
        </g>
      ))}
      <line x1="0" y1={prevY} x2={right} y2={prevY} stroke="var(--line-strong)" strokeWidth="1" strokeDasharray="4 4" />
      <path d={area} fill={`url(#${gradId})`} />
      <path d={line} stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      {hoverIdx !== null && <line x1={active.x} y1={top} x2={active.x} y2={bottom} stroke="var(--line-strong)" strokeWidth="1" />}
      <circle cx={active.x} cy={active.y} r="4" fill={stroke} stroke="var(--bg)" strokeWidth="2" />
      {uniqueX.map((idx, i) => {
        const pt = coords[idx]!;
        const anchor = i === 0 ? "start" : i === uniqueX.length - 1 ? "end" : "middle";
        return (
          <text key={idx} x={pt.x} y={height - 5} textAnchor={anchor} fill="var(--ink-2)" fontFamily="var(--font-num)" fontSize="13">
            {formatPointDate(pt.point.t, range)}
          </text>
        );
      })}
    </svg>
  );
}
