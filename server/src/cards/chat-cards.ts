// Dynamic, on-the-fly Retina PNG cards for iMessage (and any chat transport supporting image attachments).
// Rendered purely in-memory via SVG + @resvg/resvg-js (< 15ms, zero browser, zero static assets), so every
// card reflects live odds, live prices, live weights and live P&L at the exact instant it is sent.
import { Resvg } from "@resvg/resvg-js";
import { config as basketConfig, formatMoney } from "../basket/index.ts";
import type { Basket, Leg } from "../basket/index.ts";
import { escapeXml, wrapText } from "./render.ts";

// Night Graphite tokens — identical to web/src/components/stage.css & Dots.tsx.
const SURFACE = "#1A1D1B";
const HAIRLINE = "#2C302D";
const DOT_OFF = "#2E3330";
const INK = "#ECE9E1";
const MUTED = "#9A9C95";
const GAIN = "#8DC6A0";
const LOSS = "#E2977C";
const ACCENT = "#CFE3BF";

const SANS = "'Inter Tight', 'SF Pro Display', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const MONO = "'JetBrains Mono', 'SF Mono', Menlo, Monaco, 'Courier New', monospace";

/** Logical width in CSS-like units; rasterized at 2x (840px) for crisp Retina iMessage display. */
const LOGICAL_WIDTH = 420;
const RETINA_WIDTH = 840;
const PAD = 24;

export interface ChatEventCardInput {
  title: string;
  outcome: "yes" | "no";
  /** Market price for the held side in whole cents (1..99), lighting that many of the 100 dots. */
  cents: number;
  minUsd: number;
  investUsd: number;
  /** Included on group cards where fading is available; omitted in 1:1 DMs. */
  fadeUsd?: number;
}

export interface ChatPortfolioRow {
  label: string;
  sharePct: number;
  kind: "spot" | "perp" | "event";
}

export interface ChatPortfolioCardInput {
  title: string;
  rows: readonly ChatPortfolioRow[];
  skippedTickers?: readonly string[];
  skippedReason?: string;
  minUsd: number;
  investUsd: number;
  fadeUsd?: number;
}

export interface ChatHoldingCardInput {
  title: string;
  valueLabel: string;
  pnlLabel: string;
  tone: "gain" | "loss" | "flat";
  /** Ordered value series (at least 2 points) drawn as a dot-column horizon chart. */
  series: readonly number[];
  footer?: string;
}

const fmtUsdCompact = (usd: number) => (Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`);
const fmtAmountCompact = (usd: number) => (Number.isInteger(usd) ? String(usd) : usd.toFixed(2));
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Largest-remainder apportionment so dot counts always sum to `count`. */
function apportion(weights: readonly number[], count: number): number[] {
  const total = weights.reduce((a, b) => a + Math.max(0, b), 0);
  if (total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (Math.max(0, w) / total) * count);
  const out = exact.map(Math.floor);
  let left = count - out.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k]![1]]! += 1;
  return out;
}

function cardShell(height: number, body: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${LOGICAL_WIDTH}" height="${height}" viewBox="0 0 ${LOGICAL_WIDTH} ${height}">`,
    `<rect x="0.75" y="0.75" width="${LOGICAL_WIDTH - 1.5}" height="${height - 1.5}" rx="20" fill="${SURFACE}" stroke="${HAIRLINE}" stroke-width="1.5"/>`,
    body,
    "</svg>",
  ].join("");
}

/** Rasterizes any chat card SVG at 2x Retina PNG (840px wide). */
export function chatSvgToPng(svg: string): Uint8Array {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: RETINA_WIDTH },
    font: { loadSystemFonts: true },
  });
  return resvg.render().asPng();
}

/**
 * Event odds card: title, outcome subtitle, dynamic 10x10 sage dot-matrix odds grid,
 * large monospace cents figure + "$1 payout" line, and confirm-only footer.
 */
export function renderChatEventCardSvg(input: ChatEventCardInput): string {
  const cents = Math.max(1, Math.min(99, Math.round(input.cents)));
  const titleLines = wrapText(input.title, 30, 2);
  let y = PAD + 22;

  const parts: string[] = [];
  for (const line of titleLines) {
    parts.push(`<text x="${PAD}" y="${y}" font-family="${SANS}" font-size="22" font-weight="600" letter-spacing="-0.4" fill="${INK}">${escapeXml(line)}</text>`);
    y += 27;
  }

  const sideWord = input.outcome === "yes" ? "YES" : "NO";
  parts.push(`<text x="${PAD}" y="${y + 4}" font-family="${SANS}" font-size="14" fill="${MUTED}">${sideWord} · Live event odds</text>`);

  // 10x10 dot matrix: 100 dots on a 10px pitch (96x96 box).
  const gridX = PAD;
  const gridY = y + 22;
  const pitch = 9.5;
  const r = 3.0;
  for (let i = 0; i < 100; i++) {
    const col = i % 10;
    const row = Math.floor(i / 10);
    const cx = round2(gridX + r + col * pitch);
    const cy = round2(gridY + r + row * pitch);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${i < cents ? GAIN : DOT_OFF}"/>`);
  }

  // Large live odds readout right of the dot grid.
  const readoutX = gridX + 116;
  parts.push(`<text x="${readoutX}" y="${gridY + 48}" font-family="${MONO}" font-size="40" font-weight="500" letter-spacing="-1.2" fill="${INK}">${cents}¢</text>`);
  const payoutText = input.outcome === "yes" ? "pays $1 if it happens" : "pays $1 if it doesn't";
  parts.push(`<text x="${readoutX}" y="${gridY + 74}" font-family="${SANS}" font-size="14" fill="${MUTED}">${escapeXml(payoutText)}</text>`);

  // Hairline + monospace action footer.
  const footRuleY = gridY + 112;
  parts.push(`<line x1="${PAD}" y1="${footRuleY}" x2="${LOGICAL_WIDTH - PAD}" y2="${footRuleY}" stroke="${HAIRLINE}" stroke-width="1"/>`);

  const footerItems = [
    `min ${fmtUsdCompact(input.minUsd)}`,
    `invest ${fmtAmountCompact(input.investUsd)}`,
    ...(input.fadeUsd !== undefined ? [`fade ${fmtAmountCompact(input.fadeUsd)}`] : []),
  ];
  parts.push(`<text x="${PAD}" y="${footRuleY + 25}" font-family="${MONO}" font-size="13" fill="${MUTED}">${escapeXml(footerItems.join(" · "))}</text>`);

  const height = footRuleY + 46;
  return cardShell(height, parts.join(""));
}

export function renderChatEventCardPng(input: ChatEventCardInput): Uint8Array {
  return chatSvgToPng(renderChatEventCardSvg(input));
}

/**
 * Portfolio / multi-asset basket card: title, live asset weight rows, apportioned 30-dot allocation bar,
 * optional skipped-assets line, and confirm-only footer.
 */
export function renderChatPortfolioCardSvg(input: ChatPortfolioCardInput): string {
  const titleLines = wrapText(input.title, 30, 2);
  let y = PAD + 22;
  const parts: string[] = [];

  for (const line of titleLines) {
    parts.push(`<text x="${PAD}" y="${y}" font-family="${SANS}" font-size="21" font-weight="600" letter-spacing="-0.4" fill="${INK}">${escapeXml(line)}</text>`);
    y += 26;
  }

  y += 10;
  const rows = input.rows.slice(0, 6);
  for (const row of rows) {
    const pct = Number.isInteger(row.sharePct) ? `${row.sharePct}%` : `${row.sharePct.toFixed(1)}%`;
    parts.push(`<text x="${PAD}" y="${y}" font-family="${SANS}" font-size="15" font-weight="500" fill="${INK}">${escapeXml(row.label)}</text>`);
    parts.push(`<text x="${LOGICAL_WIDTH - PAD}" y="${y}" font-family="${MONO}" font-size="14" fill="${MUTED}" text-anchor="end">${escapeXml(pct)}</text>`);
    y += 24;
  }

  // Dynamic 30-dot allocation strip with 1-dot gaps between holdings.
  const dotY = y + 6;
  const counts = apportion(rows.map((r) => r.sharePct), 28);
  const pitch = 10.5;
  const r = 3.0;
  let dx = PAD + r;
  let placed = false;
  counts.forEach((n, idx) => {
    if (n <= 0) return;
    if (placed) dx += pitch;
    const kind = rows[idx]!.kind;
    for (let k = 0; k < n && dx <= LOGICAL_WIDTH - PAD - r; k++, dx += pitch) {
      placed = true;
      if (kind === "event") {
        parts.push(`<circle cx="${round2(dx)}" cy="${dotY}" r="${round2(r - 0.5)}" fill="none" stroke="${ACCENT}" stroke-width="1.4"/>`);
      } else {
        parts.push(`<circle cx="${round2(dx)}" cy="${dotY}" r="${r}" fill="${kind === "perp" ? GAIN : INK}"/>`);
      }
    }
  });

  let nextY = dotY + 24;
  if (input.skippedTickers && input.skippedTickers.length > 0) {
    const tickers = input.skippedTickers.join(", ");
    const reason = input.skippedReason ?? "left out.";
    parts.push(
      `<text x="${PAD}" y="${nextY}" font-family="${SANS}" font-size="13" fill="${MUTED}">` +
      `<tspan text-decoration="line-through">${escapeXml(tickers)}</tspan> ${escapeXml(reason)}</text>`,
    );
    nextY += 20;
  }

  const footRuleY = nextY + 4;
  parts.push(`<line x1="${PAD}" y1="${footRuleY}" x2="${LOGICAL_WIDTH - PAD}" y2="${footRuleY}" stroke="${HAIRLINE}" stroke-width="1"/>`);
  const footerItems = [
    `min ${fmtUsdCompact(input.minUsd)}`,
    `invest ${fmtAmountCompact(input.investUsd)}`,
    ...(input.fadeUsd !== undefined ? [`fade ${fmtAmountCompact(input.fadeUsd)}`] : []),
  ];
  parts.push(`<text x="${PAD}" y="${footRuleY + 25}" font-family="${MONO}" font-size="13" fill="${MUTED}">${escapeXml(footerItems.join(" · "))}</text>`);

  const height = footRuleY + 46;
  return cardShell(height, parts.join(""));
}

export function renderChatPortfolioCardPng(input: ChatPortfolioCardInput): Uint8Array {
  return chatSvgToPng(renderChatPortfolioCardSvg(input));
}

/**
 * Holding / check-in card: title, live dollar value + signed sage/clay P&L,
 * dynamic dot-column horizon chart, and footer.
 */
export function renderChatHoldingCardSvg(input: ChatHoldingCardInput): string {
  const titleLines = wrapText(input.title, 30, 2);
  let y = PAD + 22;
  const parts: string[] = [];

  for (const line of titleLines) {
    parts.push(`<text x="${PAD}" y="${y}" font-family="${SANS}" font-size="20" font-weight="600" letter-spacing="-0.4" fill="${INK}">${escapeXml(line)}</text>`);
    y += 25;
  }

  const toneColor = input.tone === "gain" ? GAIN : input.tone === "loss" ? LOSS : MUTED;
  parts.push(`<text x="${PAD}" y="${y + 18}" font-family="${MONO}" font-size="26" font-weight="500" letter-spacing="-0.8" fill="${INK}">${escapeXml(input.valueLabel)}</text>`);
  parts.push(`<text x="${LOGICAL_WIDTH - PAD}" y="${y + 16}" font-family="${MONO}" font-size="15" font-weight="500" fill="${toneColor}" text-anchor="end">${escapeXml(input.pnlLabel)}</text>`);

  // Dot-column horizon chart from live series.
  const chartTop = y + 36;
  const chartHeight = 76;
  const chartBottom = chartTop + chartHeight;
  const chartWidth = LOGICAL_WIDTH - PAD * 2;
  const pitch = 10;
  const r = 2.8;
  const cols = Math.max(8, Math.floor((chartWidth - 2 * r) / pitch) + 1);
  const series = input.series.length >= 2 ? input.series : [100, 100];
  const lo = Math.min(...series);
  const hi = Math.max(...series);
  const maxRows = 7;

  const sample = (t: number) => {
    const at = t * (series.length - 1);
    const i = Math.min(series.length - 2, Math.floor(at));
    const v = series[i]! + (series[i + 1]! - series[i]!) * (at - i);
    return hi > lo ? (v - lo) / (hi - lo) : 0.5;
  };

  for (let c = 0; c < cols; c++) {
    const cx = round2(PAD + r + c * pitch);
    const norm = sample(c / (cols - 1));
    const rows = Math.max(2, 2 + Math.round(norm * (maxRows - 2)));
    for (let k = 0; k < rows; k++) {
      const cy = round2(chartBottom - r - k * pitch);
      const crest = k === rows - 1;
      const opacity = crest ? 1 : round2(0.14 + (0.36 * (k + 1)) / rows);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${crest ? toneColor : INK}" fill-opacity="${opacity}"/>`);
    }
  }

  const footRuleY = chartBottom + 16;
  parts.push(`<line x1="${PAD}" y1="${footRuleY}" x2="${LOGICAL_WIDTH - PAD}" y2="${footRuleY}" stroke="${HAIRLINE}" stroke-width="1"/>`);
  const footer = input.footer ?? "reply close to exit.";
  parts.push(`<text x="${PAD}" y="${footRuleY + 25}" font-family="${MONO}" font-size="13" fill="${MUTED}">${escapeXml(footer)}</text>`);

  const height = footRuleY + 46;
  return cardShell(height, parts.join(""));
}

export function renderChatHoldingCardPng(input: ChatHoldingCardInput): Uint8Array {
  return chatSvgToPng(renderChatHoldingCardSvg(input));
}

function formatLegLabel(leg: Leg): string {
  if (leg.kind === "spot") return `${leg.symbol.toUpperCase()} · Spot`;
  if (leg.kind === "perp") {
    const side = leg.side === "short" ? "Short" : "Long";
    return `${leg.symbol.toUpperCase()} · ${side} ${leg.leverage}x`;
  }
  const title = leg.description || leg.title;
  return `${leg.outcome.toUpperCase()} · ${title.slice(0, 24)}`;
}

function legWeight(leg: Leg): number {
  if (leg.kind === "spot") return Number(leg.usdcMicros);
  if (leg.kind === "perp") return Number(leg.collateral);
  return Number(leg.deposit);
}

/**
 * High-level helper: renders the right live chat card PNG for any offered Basket.
 * - Single event leg -> Event odds dot-matrix card (exact live cents from leg.averagePrice).
 * - Single or multi-leg spot/perp/mixed basket -> Portfolio allocation dot-strip card.
 */
export function renderBasketChatCardPng(
  basket: Basket,
  options: { title?: string; minMicros: bigint; investMicros: bigint; canFade?: boolean; skippedTickers?: readonly string[]; skippedReason?: string },
): Uint8Array | null {
  if (basket.legs.length === 0) return null;
  const minUsd = Number(options.minMicros) / 1e6;
  const investUsd = Number(options.investMicros) / 1e6;
  const fadeUsd = options.canFade ? investUsd : undefined;

  if (basket.legs.length === 1 && basket.legs[0]!.kind === "event") {
    const leg = basket.legs[0]!;
    const cents = Math.max(1, Math.min(99, Number((leg.averagePrice + basketConfig.event.feeRounding / 2n) / basketConfig.event.feeRounding)));
    const rawTitle = options.title ?? (leg.title && leg.title.toLowerCase() !== "yes" ? leg.title : leg.eventTitle);
    return renderChatEventCardPng({
      title: rawTitle,
      outcome: leg.outcome,
      cents,
      minUsd,
      investUsd,
      fadeUsd,
    });
  }

  const weights = basket.legs.map(legWeight);
  const sum = weights.reduce((a, b) => a + b, 0) || basket.legs.length;
  const rows: ChatPortfolioRow[] = basket.legs.map((leg, i) => ({
    label: formatLegLabel(leg),
    sharePct: Math.round(((weights[i]! || 1) / sum) * 1000) / 10,
    kind: leg.kind,
  }));
  const title = options.title ?? (basket.instrument?.name ?? basket.belief.quote);
  return renderChatPortfolioCardPng({
    title,
    rows,
    skippedTickers: options.skippedTickers,
    skippedReason: options.skippedReason,
    minUsd,
    investUsd,
    fadeUsd,
  });
}

export { formatMoney };
