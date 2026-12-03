import { readFileSync } from "node:fs";

import { Resvg } from "@resvg/resvg-js";

import type { BoardCardData, ReceiptCardData, RivalryCardData } from "./types.ts";

// The card palette is the chip itself: cream paper, one ink outline, chip red.
const CREAM = "#F4EBD9";
const CREAM_PANEL = "#EFE3CB";
const CREAM_LINE = "#DCCDB2";
const INK = "#1B1B1F";
const RED = "#D7263D";
const EMERALD = "#1E7F5C";
const SLATE = "#6E6A63";

const SANS = "'Helvetica Neue', Helvetica, Arial, sans-serif";
const MONO = "Menlo, Monaco, 'Courier New', monospace";

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;

export type ChipExpression = "poker-face" | "smirk" | "nod";

// Master art lives outside the server package so the avatar and the cards never drift.
const BRAND_DIR = new URL("../../../docs/brand/", import.meta.url);
const CHIP_FILES: Record<ChipExpression, string> = {
  "poker-face": "bluff-poker-face.svg",
  smirk: "bluff-smirk.svg",
  nod: "bluff-nod.svg",
};

const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

/** Escapes every character that could end or rewrite an element. */
export function escapeXml(value: string): string {
  return value
    .replace(INVALID_XML, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Wraps by character count, never by measured width, so a card renders the same everywhere.
 * Words longer than a line are hard-broken; anything past the last line is ellipsized.
 */
export function wrapText(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  if (maxCharsPerLine < 1 || maxLines < 1) throw new RangeError("wrapText needs a positive width and line count");
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";

  const hardBreak = (word: string): void => {
    let rest = word;
    while (rest.length > maxCharsPerLine) {
      lines.push(rest.slice(0, maxCharsPerLine));
      rest = rest.slice(maxCharsPerLine);
    }
    current = rest;
  };

  for (const word of words) {
    if (word.length > maxCharsPerLine) {
      if (current) lines.push(current);
      hardBreak(word);
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  if (lines.length === 0) return [""];
  if (lines.length <= maxLines) return lines;

  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1] ?? "";
  const marked = last.endsWith("…") ? last : `${last}…`;
  kept[maxLines - 1] = truncate(marked, maxCharsPerLine);
  return kept;
}

function n(value: number): number {
  return Math.round(value * 100) / 100;
}

function textLines(
  lines: readonly string[],
  x: number,
  firstBaseline: number,
  lineHeight: number,
  attrs: string,
): string {
  return lines
    .map((line, index) => `<text x="${n(x)}" y="${n(firstBaseline + index * lineHeight)}" ${attrs}>${escapeXml(line)}</text>`)
    .join("");
}

function hairline(x1: number, x2: number, y: number, color = CREAM_LINE): string {
  return `<line x1="${n(x1)}" y1="${n(y)}" x2="${n(x2)}" y2="${n(y)}" stroke="${color}" stroke-width="1.5"/>`;
}

type PillStyle = { fill: string; stroke: string; color: string };

function measurePill(text: string, size: number, tracking: number, padX: number): { width: number; height: number } {
  return {
    width: Math.round(text.length * (size * 0.62 + tracking) + padX * 2),
    height: Math.round(size * 2.45),
  };
}

function pillEnd(
  text: string,
  right: number,
  centerY: number,
  style: PillStyle,
  size = 14,
  tracking = 2,
): { svg: string; width: number } {
  const { width, height } = measurePill(text, size, tracking, 18);
  const x = right - width;
  const y = centerY - height / 2;
  const svg =
    `<rect x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}" rx="${n(height / 2)}" ` +
    `fill="${style.fill}" stroke="${style.stroke}" stroke-width="2"/>` +
    `<text x="${n(x + width / 2)}" y="${n(centerY + size * 0.35)}" font-family="${MONO}" font-size="${size}" ` +
    `font-weight="700" letter-spacing="${tracking}" fill="${style.color}" text-anchor="middle">${escapeXml(text)}</text>`;
  return { svg, width };
}

const INK_PILL: PillStyle = { fill: INK, stroke: INK, color: CREAM };
const SETTLED_PILL: PillStyle = { fill: "none", stroke: INK, color: INK };
const QUIET_PILL: PillStyle = { fill: "none", stroke: SLATE, color: SLATE };

const STATUS_LABEL: Record<ReceiptCardData["status"], string> = {
  open: "OPEN",
  won: "WON",
  lost: "LOST",
  closed: "CLOSED",
  all_talk: "ALL TALK",
};

function statusStyle(status: ReceiptCardData["status"]): PillStyle {
  switch (status) {
    case "open":
      return INK_PILL;
    case "won":
      return { fill: EMERALD, stroke: EMERALD, color: CREAM };
    case "lost":
      return { fill: RED, stroke: RED, color: CREAM };
    case "closed":
      return SETTLED_PILL;
    case "all_talk":
      return QUIET_PILL;
  }
}

function pnlColor(direction: ReceiptCardData["pnlDirection"]): string {
  switch (direction) {
    case "up":
      return EMERALD;
    case "down":
      return RED;
    case "flat":
      return SLATE;
  }
}

function labelColor(label: string): string {
  const trimmed = label.trim();
  if (trimmed.startsWith("-")) return RED;
  if (trimmed.startsWith("+")) return EMERALD;
  return SLATE;
}

const chipCache = new Map<ChipExpression, string>();

function fallbackChip(expression: ChipExpression): string {
  const mouth =
    expression === "nod"
      ? `M 222 314 L 290 314`
      : expression === "smirk"
        ? `M 218 318 L 274 318 Q 296 316 304 300`
        : `M 222 318 L 290 318`;
  const stripes = Array.from({ length: 8 }, (_, index) => {
    const angle = 22.5 + index * 45;
    return `<g transform="rotate(${angle} 256 256)"><path d="M 233 20 L 279 20 L 276 66 L 236 66 Z" fill="${CREAM}"/></g>`;
  }).join("");
  return (
    `<circle cx="256" cy="256" r="236" fill="${RED}"/>` +
    stripes +
    `<circle cx="256" cy="256" r="236" fill="none" stroke="${INK}" stroke-width="9"/>` +
    `<circle cx="256" cy="256" r="182" fill="${RED}" stroke="${INK}" stroke-width="9"/>` +
    `<circle cx="256" cy="256" r="160" fill="none" stroke="${CREAM}" stroke-width="7" stroke-dasharray="22 16" stroke-linecap="round"/>` +
    `<ellipse cx="204" cy="236" rx="34" ry="27" fill="${CREAM}"/>` +
    `<circle cx="204" cy="246" r="12" fill="${INK}"/>` +
    `<rect x="166" y="205" width="76" height="29" fill="${RED}"/>` +
    `<line x1="168" y1="234" x2="240" y2="234" stroke="${INK}" stroke-width="9" stroke-linecap="round"/>` +
    `<ellipse cx="204" cy="236" rx="34" ry="27" fill="none" stroke="${INK}" stroke-width="9"/>` +
    `<ellipse cx="308" cy="236" rx="34" ry="27" fill="${CREAM}"/>` +
    `<circle cx="308" cy="246" r="12" fill="${INK}"/>` +
    `<rect x="270" y="205" width="76" height="29" fill="${RED}"/>` +
    `<line x1="272" y1="234" x2="344" y2="234" stroke="${INK}" stroke-width="9" stroke-linecap="round"/>` +
    `<ellipse cx="308" cy="236" rx="34" ry="27" fill="none" stroke="${INK}" stroke-width="9"/>` +
    `<path d="${mouth}" fill="none" stroke="${INK}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`
  );
}

function readChip(expression: ChipExpression): string {
  const cached = chipCache.get(expression);
  if (cached) return cached;
  let inner: string;
  try {
    const source = readFileSync(new URL(CHIP_FILES[expression], BRAND_DIR), "utf8");
    inner = source
      .replace(/^[\s\S]*?<svg\b[^>]*>/i, "")
      .replace(/<\/svg>\s*$/i, "")
      .trim();
    if (!inner) throw new Error("empty chip artwork");
  } catch {
    inner = fallbackChip(expression);
  }
  chipCache.set(expression, inner);
  return inner;
}

/** Inlines a master chip and namespaces its clip paths so several can share one card. */
function chip(expression: ChipExpression, x: number, y: number, size: number, prefix: string): string {
  let inner = readChip(expression);
  const ids = [...inner.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1] ?? "");
  for (const id of [...new Set(ids)].sort((a, b) => b.length - a.length)) {
    inner = inner
      .split(`id="${id}"`)
      .join(`id="${prefix}-${id}"`)
      .split(`url(#${id})`)
      .join(`url(#${prefix}-${id})`);
  }
  return (
    `<svg x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" viewBox="0 0 512 512">` +
    `${inner}</svg>`
  );
}

function cardShell(title: string, body: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" ` +
    `viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img">` +
    `<title>${escapeXml(title)}</title>` +
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${CREAM}"/>` +
    `<rect x="26" y="26" width="1148" height="578" rx="18" fill="none" stroke="${INK}" stroke-width="3"/>` +
    body +
    `</svg>`
  );
}

function cardHeader(expression: ChipExpression, pill: string): string {
  return (
    chip(expression, 72, 66, 74, "head") +
    `<text x="162" y="125" font-family="${SANS}" font-size="42" font-weight="700" fill="${INK}" letter-spacing="-1">bluff</text>` +
    pill +
    `<line x1="72" y1="164" x2="1128" y2="164" stroke="${CREAM_LINE}" stroke-width="1.5"/>`
  );
}

function receiptFooter(receiptHash: string | null, signature: string | null, paperMode: boolean): string {
  const verified = Boolean(signature);
  const badgeText = verified ? "VERIFIED ON SOLANA" : "LOCAL RECEIPT";
  const badge = pillEnd(
    badgeText,
    1128,
    558,
    verified ? { fill: EMERALD, stroke: EMERALD, color: CREAM } : QUIET_PILL,
    12,
    2,
  );
  const hash = receiptHash ? truncate(receiptHash, 26) : "none";
  const hashLine =
    `<text x="72" y="552" font-family="${MONO}" font-size="13" letter-spacing="1.5">` +
    `<tspan fill="${SLATE}">RECEIPT </tspan><tspan fill="${INK}" font-weight="700">${escapeXml(hash)}</tspan></text>`;
  const signatureLine = signature
    ? `<text x="72" y="578" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${SLATE}">SOLANA · ${escapeXml(truncate(signature, 56))}</text>`
    : "";
  const paper = paperMode
    ? pillEnd("PAPER MODE", 1128 - badge.width - 14, 558, INK_PILL, 11, 2).svg
    : "";
  return hairline(72, 1128, 522) + hashLine + signatureLine + paper + badge.svg;
}

/** Every resolved belief becomes one of these: the quote, the legs, the receipt. */
export function renderReceiptCardSvg(data: ReceiptCardData): string {
  const expression: ChipExpression =
    data.pnlDirection === "up" ? "nod" : data.pnlDirection === "down" || data.status === "all_talk" ? "smirk" : "poker-face";

  const statusPill = pillEnd(STATUS_LABEL[data.status], 1128, 104, statusStyle(data.status), 14, 2.5).svg;

  const quoteSource = data.quote.replace(/\s+/g, " ").trim();
  const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 30, 4);
  const quoteRuleBottom = 300 + (quoteLines.length - 1) * 54 + 14;
  const quote =
    `<rect x="72" y="272" width="4" height="${n(quoteRuleBottom - 272)}" fill="${RED}"/>` +
    textLines(quoteLines, 100, 300, 54, `font-family="${SANS}" font-size="42" font-weight="500" fill="${INK}"`);

  const eyebrow = `FROM THE CHAT${data.timestampLabel ? ` · ${data.timestampLabel.toUpperCase()}` : ""}`;
  const member =
    `<rect x="72" y="236" width="10" height="10" fill="${RED}"/>` +
    `<text x="94" y="246" font-family="${SANS}" font-size="22" font-weight="600" fill="${INK}">${escapeXml(truncate(data.memberName, 28))}</text>`;

  const legs = data.legs.length > 4 ? data.legs.slice(0, 3) : data.legs;
  const extraLegs = data.legs.length - legs.length;
  let legRows = "";
  if (legs.length === 0) {
    legRows += `<text x="820" y="270" font-family="${SANS}" font-size="16" font-style="italic" fill="${SLATE}">no legs · all talk</text>`;
  }
  legs.forEach((leg, index) => {
    const y = 260 + index * 36;
    const amount = truncate(leg.amountLabel, 14);
    // Keep the label clear of the right-aligned amount at the widest possible font size.
    const labelMax = Math.max(8, Math.floor((284 - amount.length * 9.3 - 12) / 8));
    legRows +=
      `<text x="820" y="${n(y)}" font-family="${SANS}" font-size="16" fill="${INK}">${escapeXml(truncate(leg.label, labelMax))}</text>` +
      `<text x="1104" y="${n(y)}" font-family="${MONO}" font-size="15" fill="${INK}" text-anchor="end">${escapeXml(amount)}</text>`;
    if (index < legs.length - 1) legRows += hairline(820, 1104, y + 13);
  });
  if (extraLegs > 0) {
    legRows +=
      `<text x="820" y="${n(260 + legs.length * 36)}" font-family="${MONO}" font-size="12" letter-spacing="1" fill="${SLATE}">` +
      `+${extraLegs} MORE</text>`;
  }

  // Scale to the panel rather than clip a number: a cut-off P&L reads as a different one.
  const pnlText = truncate(data.pnlLabel?.trim() || "—", 32);
  const pnlSize = Math.min(40, Math.max(14, Math.floor(284 / (0.62 * pnlText.length))));
  const pnlFill = data.pnlLabel ? pnlColor(data.pnlDirection) : SLATE;
  const rail =
    `<rect x="796" y="196" width="332" height="304" rx="16" fill="${CREAM_PANEL}" stroke="${INK}" stroke-width="2"/>` +
    `<text x="820" y="228" font-family="${MONO}" font-size="12" letter-spacing="3" fill="${SLATE}">THE POSITION</text>` +
    legRows +
    hairline(820, 1104, 390, "#CBBBA0") +
    `<text x="820" y="416" font-family="${MONO}" font-size="12" letter-spacing="2.5" fill="${SLATE}">P&amp;L SINCE THE CALL</text>` +
    `<text x="1104" y="468" font-family="${MONO}" font-size="${pnlSize}" font-weight="700" fill="${pnlFill}" text-anchor="end">${escapeXml(pnlText)}</text>`;

  const body =
    cardHeader(expression, statusPill) +
    `<text x="72" y="204" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${SLATE}">${escapeXml(truncate(eyebrow, 62))}</text>` +
    member +
    quote +
    rail +
    receiptFooter(data.receiptHash, data.onChainSignature, data.paperMode === true);

  return cardShell(`Bluff receipt · ${data.memberName}`, body);
}

/** You're long, he's short. The card puts both sides on the table. */
export function renderRivalryCardSvg(data: RivalryCardData): string {
  const status = data.statusLabel.toLowerCase();
  const expression: ChipExpression = status.includes("fader")
    ? "smirk"
    : status.includes("caller")
      ? "nod"
      : "poker-face";
  const statusLabel = truncate(data.statusLabel.toUpperCase(), 30);
  const statusPill = pillEnd(statusLabel, 1128, 104, INK_PILL, 13, 2).svg;
  const verified = Boolean(data.onChainSignature);

  const quoteSource = data.quote.replace(/\s+/g, " ").trim();
  const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 60, 2);
  const quote = textLines(quoteLines, 72, 236, 40, `font-family="${SANS}" font-size="32" font-weight="500" fill="${INK}"`);
  const subjectY = 236 + (quoteLines.length - 1) * 40 + 36;
  const subject =
    `<rect x="72" y="${n(subjectY - 10)}" width="8" height="8" fill="${RED}"/>` +
    `<text x="92" y="${n(subjectY)}" font-family="${MONO}" font-size="14" letter-spacing="2.5" fill="${INK}">${escapeXml(truncate(data.subject.toUpperCase(), 54))}</text>`;

  const columnsRule = hairline(72, 1128, 336);
  const headings =
    `<text x="72" y="370" font-family="${MONO}" font-size="13" letter-spacing="4" fill="${EMERALD}">CALL</text>` +
    `<text x="1128" y="370" font-family="${MONO}" font-size="13" letter-spacing="4" fill="${RED}" text-anchor="end">FADE</text>`;

  const callers = stakesRows(data.callers, 72, 520, 384);
  const faders = stakesRows(data.faders, 680, 1128, 384);

  const centre =
    `<circle cx="600" cy="428" r="64" fill="${CREAM}"/>` +
    chip(expression, 552, 380, 96, "split");

  const body =
    cardHeader(expression, statusPill) +
    `<text x="72" y="200" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${SLATE}">THE RIVALRY</text>` +
    quote +
    subject +
    columnsRule +
    headings +
    callers +
    faders +
    centre +
    hairline(72, 1128, 522) +
    `<text x="72" y="562" font-family="${MONO}" font-size="13" letter-spacing="1.5">` +
    `<tspan fill="${SLATE}">RECEIPT </tspan><tspan fill="${INK}" font-weight="700">${escapeXml(data.receiptHash ? truncate(data.receiptHash, 26) : "none")}</tspan></text>` +
    pillEnd(
      verified ? "VERIFIED ON SOLANA" : "LOCAL RECEIPT",
      1128,
      562,
      verified ? { fill: EMERALD, stroke: EMERALD, color: CREAM } : QUIET_PILL,
      12,
      2,
    ).svg;

  return cardShell(`Bluff rivalry · ${data.subject}`, body);
}

function stakesRows(
  rows: RivalryCardData["callers"],
  x: number,
  right: number,
  top: number,
): string {
  const shown = rows.length > 3 ? rows.slice(0, 2) : rows;
  let svg = "";
  if (shown.length === 0) {
    svg += `<text x="${n(x)}" y="${n(top + 18)}" font-family="${SANS}" font-size="16" font-style="italic" fill="${SLATE}">nobody yet</text>`;
  }
  shown.forEach((row, index) => {
    const y = top + index * 38;
    svg +=
      `<text x="${n(x)}" y="${n(y + 18)}" font-family="${SANS}" font-size="19" font-weight="600" fill="${INK}">${escapeXml(truncate(row.name, 18))}</text>` +
      `<text x="${n(x)}" y="${n(y + 36)}" font-family="${MONO}" font-size="12" fill="${SLATE}">${escapeXml(truncate(row.amountLabel, 24))}</text>` +
      `<text x="${n(right)}" y="${n(y + 22)}" font-family="${MONO}" font-size="17" font-weight="700" fill="${labelColor(row.pnlLabel)}" text-anchor="end">${escapeXml(truncate(row.pnlLabel, 18))}</text>`;
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="${n(x)}" y="${n(top + shown.length * 38 + 26)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${SLATE}">` +
      `+${extra} MORE</text>`;
  }
  return svg;
}

/** The group's two boards: skin in the game, and all talk. */
export function renderBoardCardSvg(data: BoardCardData): string {
  const expression: ChipExpression = data.topCallers.length > 0 ? "nod" : "poker-face";
  const groupPill = pillEnd(truncate(data.groupLabel.toUpperCase(), 26), 1128, 104, INK_PILL, 13, 2).svg;

  const headings =
    `<text x="72" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${INK}">SKIN IN THE GAME</text>` +
    `<rect x="72" y="220" width="44" height="4" fill="${RED}"/>` +
    `<text x="636" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${INK}">ALL TALK</text>` +
    `<text x="748" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${RED}">($0 DOWN)</text>` +
    `<rect x="1084" y="220" width="44" height="4" fill="${RED}"/>` +
    hairline(72, 1128, 240) +
    `<line x1="598" y1="258" x2="598" y2="500" stroke="${CREAM_LINE}" stroke-width="1.5"/>`;

  return cardShell(
    `Bluff board · ${data.groupLabel}`,
    cardHeader(expression, groupPill) +
      headings +
      callerBoard(data.topCallers) +
      allTalkBoard(data.allTalk) +
      hairline(72, 1128, 522) +
      `<text x="72" y="562" font-family="${MONO}" font-size="12" letter-spacing="1.5" fill="${SLATE}">BOARD · ${escapeXml(data.dateLabel.toUpperCase())}</text>` +
      `<text x="1128" y="562" font-family="${SANS}" font-size="15" font-style="italic" fill="${SLATE}" text-anchor="end">talk is free. positions aren&apos;t.</text>`,
  );
}

function callerBoard(rows: BoardCardData["topCallers"]): string {
  const shown = rows.length > 4 ? rows.slice(0, 3) : rows;
  if (shown.length === 0) {
    return `<text x="72" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${SLATE}">nobody has money down yet</text>`;
  }
  let svg = "";
  shown.forEach((row, index) => {
    const top = 268 + index * 58;
    svg +=
      `<text x="72" y="${n(top + 22)}" font-family="${MONO}" font-size="14" fill="${SLATE}">${escapeXml(truncate(String(row.rank).padStart(2, "0"), 3))}</text>` +
      `<text x="116" y="${n(top + 22)}" font-family="${SANS}" font-size="20" font-weight="600" fill="${INK}">${escapeXml(truncate(row.name, 18))}</text>` +
      `<text x="116" y="${n(top + 42)}" font-family="${MONO}" font-size="12" fill="${SLATE}">${escapeXml(truncate(row.hitRateLabel, 20))}</text>` +
      `<text x="560" y="${n(top + 26)}" font-family="${MONO}" font-size="19" font-weight="700" fill="${labelColor(row.pnlLabel)}" text-anchor="end">${escapeXml(truncate(row.pnlLabel, 16))}</text>`;
    if (index < shown.length - 1) svg += hairline(72, 560, top + 50);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="72" y="${n(268 + shown.length * 58 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${SLATE}">` +
      `+${extra} MORE CALLERS</text>`;
  }
  return svg;
}

function allTalkBoard(rows: BoardCardData["allTalk"]): string {
  const shown = rows.length > 4 ? rows.slice(0, 3) : rows;
  if (shown.length === 0) {
    return `<text x="636" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${SLATE}">no takes yet</text>`;
  }
  let svg = "";
  shown.forEach((row, index) => {
    const top = 268 + index * 58;
    svg +=
      `<text x="636" y="${n(top + 22)}" font-family="${SANS}" font-size="20" font-weight="600" fill="${INK}">${escapeXml(truncate(row.name, 18))}</text>` +
      `<text x="636" y="${n(top + 42)}" font-family="${MONO}" font-size="12" fill="${SLATE}">${escapeXml(truncate(`${row.takesCount} takes`, 20))}</text>` +
      `<text x="1128" y="${n(top + 26)}" font-family="${MONO}" font-size="17" font-weight="700" fill="${SLATE}" text-anchor="end">${escapeXml(truncate(row.hitRateLabel, 16))}</text>`;
    if (index < shown.length - 1) svg += hairline(636, 1128, top + 50);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="1128" y="${n(268 + shown.length * 58 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${SLATE}" text-anchor="end">` +
      `+${extra} MORE</text>`;
  }
  return svg;
}

/** Rasterizes any card at the chat's 1200px share width. */
export function svgToPng(svg: string): Uint8Array {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: CARD_WIDTH },
    font: { loadSystemFonts: true },
  });
  return resvg.render().asPng();
}

export function renderReceiptCardPng(data: ReceiptCardData): Uint8Array {
  return svgToPng(renderReceiptCardSvg(data));
}

export function renderRivalryCardPng(data: RivalryCardData): Uint8Array {
  return svgToPng(renderRivalryCardSvg(data));
}

export function renderBoardCardPng(data: BoardCardData): Uint8Array {
  return svgToPng(renderBoardCardSvg(data));
}
