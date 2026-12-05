import { readFileSync } from "node:fs";

import { Resvg } from "@resvg/resvg-js";

import type { BoardCardData, CardStanding, CardVerdict, ReceiptCardData, RivalryCardData, TakeCardData } from "./types.ts";

// The Tell's palette (docs/brand/BRAND_KIT.md §4): bone card stock, a white card raised on it, ink for words, and
// colour only where it means something: crimson is money at stake, emerald and the gain green are up, felt is the
// receipt's stamp.
const BONE = "#F7F4EE";
const CARD = "#FFFFFF";
const SUNK = "#EEEAE2";
/** --line (10% ink) flattened onto white, so resvg draws it the same everywhere. */
const LINE = "#E7E7E8";
const INK = "#111214";
const INK_2 = "#55534E";
const CRIMSON = "#D7263D";
const LOSS = "#BF1E36";
const GAIN = "#0C6E4D";
const EMERALD = "#0F7B57";
const FELT = "#0E3B2E";
const SLATE = "#6E6A63";
// The dark side (BRAND_KIT.md §4 dark values): the receipt and the board are shared into dark chats and read at a
// glance, so they're obsidian with bone words. Lines are flattened onto the card so resvg draws them the same.
const OBSIDIAN = "#0B0C0E";
const NIGHT_CARD = "#151619";
const NIGHT_SUNK = "#1E2024";
const NIGHT_LINE = "#2B2C2E";
const NIGHT_SUNK_LINE = "#35373A";
const NIGHT_INK = "#F3F0EA";
const NIGHT_INK_2 = "#A7A49D";
const NIGHT_INK_3 = "#8C8981";
const NIGHT_GAIN = "#34C98E";
const NIGHT_LOSS = "#FF5A6E";
// The names the layout code below was written against.
const CREAM = CARD;
const CREAM_LINE = LINE;
const RED = CRIMSON;

const SANS = "'Helvetica Neue', Helvetica, Arial, sans-serif";
const MONO = "Menlo, Monaco, 'Courier New', monospace";

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;

export type ChipExpression = "poker-face" | "smirk" | "nod";
/** The chip's expressions are for bone and white; on obsidian it's the dark mark (BRAND_KIT.md: pick by background). */
type ChipArt = ChipExpression | "mark-dark";

// Master art lives outside the server package so the avatar and the cards never drift.
const BRAND_DIR = new URL("../../../docs/brand/", import.meta.url);
const CHIP_FILES: Record<ChipArt, string> = {
  "mark-dark": "bluff-mark-dark.svg",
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
const QUIET_PILL: PillStyle = { fill: "none", stroke: SLATE, color: SLATE };

const STATUS_LABEL: Record<ReceiptCardData["status"], string> = {
  open: "OPEN",
  won: "WON",
  lost: "LOST",
  closed: "CLOSED",
  all_talk: "ALL TALK",
};

function labelColor(label: string): string {
  const trimmed = label.trim();
  if (trimmed.startsWith("-")) return LOSS;
  if (trimmed.startsWith("+")) return GAIN;
  return SLATE;
}

const chipCache = new Map<ChipArt, string>();

/** The Tell drawn from its geometry (BRAND_KIT.md §3), for when the master file can't be read. */
function fallbackChip(expression: ChipArt): string {
  if (expression === "mark-dark") {
    return `<rect x="16" y="16" width="480" height="480" rx="120" fill="${CRIMSON}"/>` +
      `<path fill="${BONE}" d="M76 208H436A200.64 200.64 0 0 1 76 208Z"/>` +
      `<path fill="${INK}" d="M270.42 208L373.58 208A54 54 0 1 1 270.42 208Z"/>`;
  }
  const plaque = `<path fill="${INK}" d="M256 0A256 256 0 0 1 512 224V224A32 32 0 0 0 512 288A256 256 0 0 1 0 288A32 32 0 0 0 0 224A256 256 0 0 1 256 0Z"/>`;
  const pupil = expression === "nod" ? "" : `<path fill="${CRIMSON}" d="M270.42 208L373.58 208A54 54 0 1 1 270.42 208Z"/>`;
  return `${plaque}<path fill="${BONE}" d="M76 208H436A200.64 200.64 0 0 1 76 208Z"/>${pupil}`;
}

function readChip(expression: ChipArt): string {
  const cached = chipCache.get(expression);
  if (cached) return cached;
  let inner: string;
  try {
    const source = readFileSync(new URL(CHIP_FILES[expression], BRAND_DIR), "utf8");
    inner = source
      .replace(/^[\s\S]*?<svg\b[^>]*>/i, "")
      .replace(/<\/svg>\s*$/i, "")
      .replace(/<title>[\s\S]*?<\/title>/i, "")
      .trim();
    if (!inner) throw new Error("empty chip artwork");
  } catch {
    inner = fallbackChip(expression);
  }
  chipCache.set(expression, inner);
  return inner;
}

/** Inlines a master chip and namespaces its clip paths so several can share one card. */
function chip(expression: ChipArt, x: number, y: number, size: number, prefix: string): string {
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

/**
 * The card: a white card raised on bone. `tearY` puts the tear-ticket's notch pair on that line (BRAND_KIT.md: only
 * on a take's conviction card and a receipt), the hairline between them plain, never dashed.
 */
function cardShell(title: string, body: string, tearY?: number, night = false): string {
  const page = night ? OBSIDIAN : BONE;
  const tear = tearY === undefined ? "" :
    hairline(26, 1174, tearY, night ? NIGHT_LINE : LINE) +
    `<circle cx="26" cy="${n(tearY)}" r="${NOTCH}" fill="${page}"/>` +
    `<circle cx="1174" cy="${n(tearY)}" r="${NOTCH}" fill="${page}"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" ` +
    `viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img">` +
    `<title>${escapeXml(title)}</title>` +
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${page}"/>` +
    `<rect x="26" y="26" width="1148" height="578" rx="18" fill="${night ? NIGHT_CARD : CARD}"/>` +
    body +
    tear +
    `</svg>`
  );
}

/** The notch radius: 8px where a 1200px card is shown at about half size, as chat previews show it. */
const NOTCH = 16;

function cardHeader(expression: ChipExpression, pill: string, night = false): string {
  return (
    chip(night ? "mark-dark" : expression, 72, 66, 74, "head") +
    `<text x="162" y="125" font-family="${SANS}" font-size="42" font-weight="700" fill="${night ? NIGHT_INK : INK}" letter-spacing="-1">bluff</text>` +
    pill +
    `<line x1="72" y1="164" x2="1128" y2="164" stroke="${night ? NIGHT_LINE : CREAM_LINE}" stroke-width="1.5"/>`
  );
}

/** Where a receipt's tear line runs: the felt stamp below it is the stub you keep. */
const RECEIPT_TEAR = 516;

/** The receipt's stamp: felt below the tear line, with the hash, the signature and whether it's on Solana. */
function receiptFooter(receiptHash: string | null, signature: string | null, paperMode: boolean): string {
  const verified = Boolean(signature);
  const badgeText = verified ? "VERIFIED ON SOLANA" : "LOCAL RECEIPT";
  const badge = pillEnd(
    badgeText,
    1128,
    560,
    verified ? { fill: EMERALD, stroke: EMERALD, color: CARD } : { fill: "none", stroke: BONE, color: BONE },
    12,
    2,
  );
  const hash = receiptHash ? truncate(receiptHash, 26) : "none";
  const stamp =
    `<rect x="26" y="${RECEIPT_TEAR}" width="1148" height="${604 - RECEIPT_TEAR}" rx="18" fill="${FELT}"/>` +
    `<rect x="26" y="${RECEIPT_TEAR}" width="1148" height="24" fill="${FELT}"/>`;
  const hashLine =
    `<text x="72" y="${signature ? 556 : 566}" font-family="${MONO}" font-size="13" letter-spacing="1.5">` +
    `<tspan fill="#A9BDB4">RECEIPT </tspan><tspan fill="${BONE}" font-weight="700">${escapeXml(hash)}</tspan></text>`;
  const signatureLine = signature
    ? `<text x="72" y="580" font-family="${MONO}" font-size="11" letter-spacing="1" fill="#A9BDB4">SOLANA · ${escapeXml(truncate(signature, 56))}</text>`
    : "";
  const paper = paperMode
    ? pillEnd("PAPER MODE", 1128 - badge.width - 14, 560, { fill: BONE, stroke: BONE, color: INK }, 11, 2).svg
    : "";
  return stamp + hashLine + signatureLine + paper + badge.svg;
}

/** A night pill: ink-on-bone for a fact, outlined for a quiet one. */
const NIGHT_PILL: PillStyle = { fill: NIGHT_INK, stroke: NIGHT_INK, color: NIGHT_CARD };
const NIGHT_QUIET_PILL: PillStyle = { fill: "none", stroke: NIGHT_INK_3, color: NIGHT_INK_2 };

function nightStatusStyle(status: ReceiptCardData["status"]): PillStyle {
  switch (status) {
    case "won":
      return { fill: NIGHT_GAIN, stroke: NIGHT_GAIN, color: OBSIDIAN };
    case "lost":
      return { fill: NIGHT_LOSS, stroke: NIGHT_LOSS, color: OBSIDIAN };
    case "open":
      return NIGHT_PILL;
    case "closed":
    case "all_talk":
      return NIGHT_QUIET_PILL;
  }
}

function nightPnlColor(direction: ReceiptCardData["pnlDirection"]): string {
  return direction === "up" ? NIGHT_GAIN : direction === "down" ? NIGHT_LOSS : NIGHT_INK_2;
}

function nightLabelColor(label: string): string {
  const trimmed = label.trim();
  if (trimmed.startsWith("-") || trimmed.startsWith("−")) return NIGHT_LOSS;
  if (trimmed.startsWith("+")) return NIGHT_GAIN;
  return NIGHT_INK_2;
}

/** "DEC 31, 2026" in UTC, so a card reads the same wherever it's drawn. */
function cardDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).toUpperCase();
}

/** The position, beside the words and under the verdict in weight: its legs and its P&L, never more than it says. */
function positionRail(data: ReceiptCardData, withStatus: boolean): string {
  const legs = data.legs.length > 4 ? data.legs.slice(0, 3) : data.legs;
  const extraLegs = data.legs.length - legs.length;
  let legRows = "";
  if (legs.length === 0) {
    legRows += `<text x="820" y="270" font-family="${SANS}" font-size="16" font-style="italic" fill="${NIGHT_INK_2}">no legs · all talk</text>`;
  }
  legs.forEach((leg, index) => {
    const y = 260 + index * 36;
    const amount = truncate(leg.amountLabel, 14);
    // Keep the label clear of the right-aligned amount at the widest possible font size.
    const labelMax = Math.max(8, Math.floor((284 - amount.length * 9.3 - 12) / 8));
    legRows +=
      `<text x="820" y="${n(y)}" font-family="${SANS}" font-size="16" fill="${NIGHT_INK}">${escapeXml(truncate(leg.label, labelMax))}</text>` +
      `<text x="1104" y="${n(y)}" font-family="${MONO}" font-size="15" fill="${NIGHT_INK}" text-anchor="end">${escapeXml(amount)}</text>`;
    if (index < legs.length - 1) legRows += hairline(820, 1104, y + 13, NIGHT_SUNK_LINE);
  });
  if (extraLegs > 0) {
    legRows +=
      `<text x="820" y="${n(260 + legs.length * 36)}" font-family="${MONO}" font-size="12" letter-spacing="1" fill="${NIGHT_INK_2}">` +
      `+${extraLegs} MORE</text>`;
  }
  // Scale to the panel rather than clip a number: a cut-off P&L reads as a different one.
  const pnlText = truncate(data.pnlLabel?.trim() || "—", 32);
  const pnlSize = Math.min(40, Math.max(14, Math.floor(284 / (0.62 * pnlText.length))));
  const pnlFill = data.pnlLabel ? nightPnlColor(data.pnlDirection) : NIGHT_INK_2;
  const heading = withStatus ? `THE POSITION · ${STATUS_LABEL[data.status]}` : "THE POSITION";
  return (
    `<rect x="796" y="196" width="332" height="304" rx="16" fill="${NIGHT_SUNK}"/>` +
    `<text x="820" y="228" font-family="${MONO}" font-size="12" letter-spacing="2.5" fill="${NIGHT_INK_2}">${escapeXml(heading)}</text>` +
    legRows +
    hairline(820, 1104, 390, NIGHT_SUNK_LINE) +
    `<text x="820" y="416" font-family="${MONO}" font-size="12" letter-spacing="2.5" fill="${NIGHT_INK_2}">P&amp;L SINCE THE CALL</text>` +
    `<text x="1104" y="468" font-family="${MONO}" font-size="${pnlSize}" font-weight="700" fill="${pnlFill}" text-anchor="end">${escapeXml(pnlText)}</text>`
  );
}

const VERDICT_WORD: Record<CardVerdict["status"], string> = { right: "RIGHT", wrong: "WRONG", pending: "PENDING" };

/**
 * Every belief becomes one of these. With a verdict it leads: right, wrong or pending, the market that decides it and
 * when, then the words as said. The position sits to the side. The stamp below the tear says only what's true.
 */
export function renderReceiptCardSvg(data: ReceiptCardData): string {
  const verdict = data.verdict;
  const quoteSource = data.quote.replace(/\s+/g, " ").trim();
  const member = truncate(data.memberName, 28);
  let left: string;
  let pill: string;

  if (verdict) {
    pill = data.timestampLabel
      ? pillEnd(truncate(data.timestampLabel.toUpperCase(), 24), 1128, 104, NIGHT_QUIET_PILL, 13, 2).svg
      : "";
    const word = VERDICT_WORD[verdict.status];
    const wordFill = verdict.status === "right" ? NIGHT_GAIN : verdict.status === "wrong" ? NIGHT_LOSS : NIGHT_INK;
    const callLines = wrapText(`${member} said ${verdict.side} on “${verdict.title.replace(/\s+/g, " ").trim()}”`, 50, 2);
    const callBottom = 336 + (callLines.length - 1) * 30;
    const outcome = verdict.status === "pending"
      ? `GRADES AFTER ${cardDate(verdict.cutoffAt)}`
      : `${verdict.result ? `RESOLVED ${verdict.result.toUpperCase()}` : "GRADED"}${verdict.gradedAt ? ` · ${cardDate(verdict.gradedAt)}` : ""}`;
    const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 46, 2);
    const quoteTop = callBottom + 70;
    left =
      `<text x="72" y="204" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${NIGHT_INK_2}">THE VERDICT · RULE V${verdict.ruleVersion}</text>` +
      `<text x="68" y="290" font-family="${SANS}" font-size="88" font-weight="800" letter-spacing="-2" fill="${wordFill}">${word}</text>` +
      textLines(callLines, 72, 336, 30, `font-family="${SANS}" font-size="22" font-weight="600" fill="${NIGHT_INK}"`) +
      `<text x="72" y="${n(callBottom + 28)}" font-family="${MONO}" font-size="12" letter-spacing="2" fill="${NIGHT_INK_2}">${escapeXml(truncate(outcome, 60))}</text>` +
      `<rect x="72" y="${n(quoteTop - 22)}" width="4" height="${n((quoteLines.length - 1) * 32 + 30)}" fill="${RED}"/>` +
      textLines(quoteLines, 92, quoteTop, 32, `font-family="${SANS}" font-size="24" font-weight="500" fill="${NIGHT_INK_2}"`);
  } else {
    pill = pillEnd(STATUS_LABEL[data.status], 1128, 104, nightStatusStyle(data.status), 14, 2.5).svg;
    const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 30, 4);
    const quoteRuleBottom = 300 + (quoteLines.length - 1) * 54 + 14;
    const eyebrow = `FROM THE CHAT${data.timestampLabel ? ` · ${data.timestampLabel.toUpperCase()}` : ""}`;
    left =
      `<text x="72" y="204" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${NIGHT_INK_2}">${escapeXml(truncate(eyebrow, 62))}</text>` +
      `<rect x="72" y="236" width="10" height="10" fill="${RED}"/>` +
      `<text x="94" y="246" font-family="${SANS}" font-size="22" font-weight="600" fill="${NIGHT_INK}">${escapeXml(member)}</text>` +
      `<rect x="72" y="272" width="4" height="${n(quoteRuleBottom - 272)}" fill="${RED}"/>` +
      textLines(quoteLines, 100, 300, 54, `font-family="${SANS}" font-size="42" font-weight="500" fill="${NIGHT_INK}"`);
  }

  const body =
    cardHeader("poker-face", pill, true) +
    left +
    positionRail(data, verdict !== undefined) +
    receiptFooter(data.receiptHash, data.onChainSignature, data.paperMode === true);
  return cardShell(`Bluff receipt · ${data.memberName}`, body, RECEIPT_TEAR, true);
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
    `<text x="72" y="370" font-family="${MONO}" font-size="13" letter-spacing="4" fill="${GAIN}">CALL</text>` +
    `<text x="1128" y="370" font-family="${MONO}" font-size="13" letter-spacing="4" fill="${LOSS}" text-anchor="end">FADE</text>`;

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

/**
 * The group's board. With standings, the record leads (right or wrong, no money) and money down sits beside it;
 * without, the two older boards: skin in the game, and all talk.
 */
export function renderBoardCardSvg(data: BoardCardData): string {
  const groupPill = pillEnd(truncate(data.groupLabel.toUpperCase(), 26), 1128, 104, NIGHT_PILL, 13, 2).svg;
  const recordLed = data.standings !== undefined;
  const headings = recordLed
    ? `<text x="72" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${NIGHT_INK}">THE RECORD</text>` +
      `<rect x="72" y="220" width="44" height="4" fill="${RED}"/>` +
      `<text x="460" y="210" font-family="${MONO}" font-size="11" letter-spacing="2" fill="${NIGHT_INK_2}" text-anchor="end">W–L</text>` +
      `<text x="560" y="210" font-family="${MONO}" font-size="11" letter-spacing="2" fill="${NIGHT_INK_2}" text-anchor="end">STREAK</text>` +
      `<text x="680" y="210" font-family="${MONO}" font-size="11" letter-spacing="2" fill="${NIGHT_INK_2}" text-anchor="end">RIGHT</text>` +
      `<text x="768" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${NIGHT_INK}">MONEY DOWN</text>` +
      hairline(72, 1128, 240, NIGHT_LINE) +
      `<line x1="728" y1="258" x2="728" y2="500" stroke="${NIGHT_LINE}" stroke-width="1.5"/>`
    : `<text x="72" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${NIGHT_INK}">SKIN IN THE GAME</text>` +
      `<rect x="72" y="220" width="44" height="4" fill="${RED}"/>` +
      `<text x="636" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${NIGHT_INK}">ALL TALK</text>` +
      `<text x="748" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${NIGHT_LOSS}">($0 DOWN)</text>` +
      `<rect x="1084" y="220" width="44" height="4" fill="${RED}"/>` +
      hairline(72, 1128, 240, NIGHT_LINE) +
      `<line x1="598" y1="258" x2="598" y2="500" stroke="${NIGHT_LINE}" stroke-width="1.5"/>`;
  const columns = data.standings !== undefined
    ? recordBoard(data.standings) + moneyBoard(data.topCallers, 768)
    : callerBoard(data.topCallers) + allTalkBoard(data.allTalk);

  return cardShell(
    `Bluff board · ${data.groupLabel}`,
    cardHeader("poker-face", groupPill, true) +
      headings +
      columns +
      hairline(72, 1128, 522, NIGHT_LINE) +
      `<text x="72" y="562" font-family="${MONO}" font-size="12" letter-spacing="1.5" fill="${NIGHT_INK_2}">BOARD · ${escapeXml(data.dateLabel.toUpperCase())}</text>` +
      `<text x="1128" y="562" font-family="${SANS}" font-size="15" font-style="italic" fill="${NIGHT_INK_2}" text-anchor="end">talk is free. positions aren&apos;t.</text>`,
    undefined,
    true,
  );
}

/** Up to five standings; past five, four and a count. Signs and arrows carry the streak, not colour alone. */
function recordBoard(rows: readonly CardStanding[]): string {
  if (rows.length === 0) {
    return `<text x="72" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${NIGHT_INK_2}">no graded calls yet</text>`;
  }
  const shown = rows.length > 5 ? rows.slice(0, 4) : rows;
  let svg = "";
  shown.forEach((row, index) => {
    const top = 256 + index * 48;
    const streak = row.streak > 0 ? `▲ +${row.streak}` : row.streak < 0 ? `▼ −${-row.streak}` : "0";
    const streakFill = row.streak > 0 ? NIGHT_GAIN : row.streak < 0 ? NIGHT_LOSS : NIGHT_INK_2;
    const accuracy = row.accuracyPct === null ? "—" : `${Math.round(row.accuracyPct)}%`;
    svg +=
      `<text x="72" y="${n(top + 26)}" font-family="${MONO}" font-size="14" fill="${index === 0 ? NIGHT_INK : NIGHT_INK_3}">${String(index + 1).padStart(2, "0")}</text>` +
      `<text x="116" y="${n(top + 26)}" font-family="${SANS}" font-size="20" font-weight="600" fill="${NIGHT_INK}">${escapeXml(truncate(row.name, 16))}</text>` +
      `<text x="460" y="${n(top + 26)}" font-family="${MONO}" font-size="17" fill="${NIGHT_INK}" text-anchor="end">${escapeXml(`${row.wins}–${row.losses}`)}</text>` +
      `<text x="560" y="${n(top + 26)}" font-family="${MONO}" font-size="16" font-weight="700" fill="${streakFill}" text-anchor="end">${escapeXml(streak)}</text>` +
      `<text x="680" y="${n(top + 27)}" font-family="${MONO}" font-size="22" font-weight="700" fill="${NIGHT_INK}" text-anchor="end">${escapeXml(accuracy)}</text>`;
    if (index < shown.length - 1) svg += hairline(72, 680, top + 40, NIGHT_LINE);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="72" y="${n(256 + shown.length * 48 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${NIGHT_INK_2}">` +
      `+${extra} MORE</text>`;
  }
  return svg;
}

/** Money down beside the record: names and P&L, at most four. */
function moneyBoard(rows: BoardCardData["topCallers"], x: number): string {
  if (rows.length === 0) {
    return `<text x="${x}" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${NIGHT_INK_2}">nobody has money down yet</text>`;
  }
  const shown = rows.length > 4 ? rows.slice(0, 3) : rows;
  let svg = "";
  shown.forEach((row, index) => {
    const top = 256 + index * 48;
    svg +=
      `<text x="${x}" y="${n(top + 26)}" font-family="${SANS}" font-size="18" font-weight="600" fill="${NIGHT_INK}">${escapeXml(truncate(row.name, 14))}</text>` +
      `<text x="1128" y="${n(top + 26)}" font-family="${MONO}" font-size="17" font-weight="700" fill="${nightLabelColor(row.pnlLabel)}" text-anchor="end">${escapeXml(truncate(row.pnlLabel, 14))}</text>`;
    if (index < shown.length - 1) svg += hairline(x, 1128, top + 40, NIGHT_LINE);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="${x}" y="${n(256 + shown.length * 48 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${NIGHT_INK_2}">` +
      `+${extra} MORE</text>`;
  }
  return svg;
}

function callerBoard(rows: BoardCardData["topCallers"]): string {
  const shown = rows.length > 4 ? rows.slice(0, 3) : rows;
  if (shown.length === 0) {
    return `<text x="72" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${NIGHT_INK_2}">nobody has money down yet</text>`;
  }
  let svg = "";
  shown.forEach((row, index) => {
    const top = 268 + index * 58;
    svg +=
      `<text x="72" y="${n(top + 22)}" font-family="${MONO}" font-size="14" fill="${NIGHT_INK_3}">${escapeXml(truncate(String(row.rank).padStart(2, "0"), 3))}</text>` +
      `<text x="116" y="${n(top + 22)}" font-family="${SANS}" font-size="20" font-weight="600" fill="${NIGHT_INK}">${escapeXml(truncate(row.name, 18))}</text>` +
      `<text x="116" y="${n(top + 42)}" font-family="${MONO}" font-size="12" fill="${NIGHT_INK_2}">${escapeXml(truncate(row.hitRateLabel, 20))}</text>` +
      `<text x="560" y="${n(top + 26)}" font-family="${MONO}" font-size="19" font-weight="700" fill="${nightLabelColor(row.pnlLabel)}" text-anchor="end">${escapeXml(truncate(row.pnlLabel, 16))}</text>`;
    if (index < shown.length - 1) svg += hairline(72, 560, top + 50, NIGHT_LINE);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="72" y="${n(268 + shown.length * 58 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${NIGHT_INK_2}">` +
      `+${extra} MORE CALLERS</text>`;
  }
  return svg;
}

function allTalkBoard(rows: BoardCardData["allTalk"]): string {
  const shown = rows.length > 4 ? rows.slice(0, 3) : rows;
  if (shown.length === 0) {
    return `<text x="636" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${NIGHT_INK_2}">no takes yet</text>`;
  }
  let svg = "";
  shown.forEach((row, index) => {
    const top = 268 + index * 58;
    svg +=
      `<text x="636" y="${n(top + 22)}" font-family="${SANS}" font-size="20" font-weight="600" fill="${NIGHT_INK}">${escapeXml(truncate(row.name, 18))}</text>` +
      `<text x="636" y="${n(top + 42)}" font-family="${MONO}" font-size="12" fill="${NIGHT_INK_2}">${escapeXml(truncate(`${row.takesCount} takes`, 20))}</text>` +
      `<text x="1128" y="${n(top + 26)}" font-family="${MONO}" font-size="17" font-weight="700" fill="${NIGHT_INK_2}" text-anchor="end">${escapeXml(truncate(row.hitRateLabel, 16))}</text>`;
    if (index < shown.length - 1) svg += hairline(636, 1128, top + 50, NIGHT_LINE);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="1128" y="${n(268 + shown.length * 58 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${NIGHT_INK_2}" text-anchor="end">` +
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

const SOURCE_LABEL: Record<TakeCardData["source"], string> = {
  imessage: "FROM IMESSAGE",
  telegram: "FROM TELEGRAM",
  web: "FROM THE WEB",
  x: "FROM X",
};

/** Where a take's conviction card tears: the call/fade row below it is the stub. */
const TAKE_TEAR = 488;

/** A public take as a conviction card: the quote, the basket it backs, what $20 does, and the call/fade stub. */
export function renderTakeCardSvg(data: TakeCardData): string {
  const right = data.scenarios.find((scenario) => scenario.label === "right");
  const wrong = data.scenarios.find((scenario) => scenario.label === "wrong");
  const expression: ChipExpression = data.legs.length === 0 ? "smirk" : "poker-face";
  const sourcePill = pillEnd(SOURCE_LABEL[data.source], 1128, 104, INK_PILL, 13, 2).svg;

  const quoteSource = data.quote.replace(/\s+/g, " ").trim();
  const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 28, 4);
  const quoteBottom = 300 + (quoteLines.length - 1) * 52 + 14;
  const author =
    `<rect x="72" y="236" width="10" height="10" fill="${CRIMSON}"/>` +
    `<text x="94" y="246" font-family="${SANS}" font-size="22" font-weight="600" fill="${INK}">${escapeXml(truncate(data.authorName, 28))}</text>`;
  const quote =
    `<rect x="72" y="272" width="4" height="${n(quoteBottom - 272)}" fill="${CRIMSON}"/>` +
    textLines(quoteLines, 100, 300, 52, `font-family="${SANS}" font-size="40" font-weight="600" fill="${INK}"`);

  let rail = `<rect x="796" y="196" width="332" height="264" rx="16" fill="${SUNK}"/>` +
    `<text x="820" y="228" font-family="${MONO}" font-size="12" letter-spacing="3" fill="${SLATE}">THE BASKET</text>`;
  if (data.legs.length === 0) {
    rail += textLines(wrapText(data.noOfferLine ?? "no basket for this one.", 30, 3), 820, 264, 24,
      `font-family="${SANS}" font-size="17" font-style="italic" fill="${INK_2}"`);
  } else {
    // Each leg wraps to two lines while there's room for every line: four fit above the hairline.
    const shown = data.legs.length > 3 ? data.legs.slice(0, 2) : data.legs;
    const wrapped = shown.map((leg) => wrapText(leg, 34, 2));
    const fits = wrapped.reduce((count, legLines) => count + legLines.length, 0) + (data.legs.length > shown.length ? 1 : 0) <= 4;
    let y = 262;
    for (const [index, leg] of shown.entries()) {
      const legLines = fits ? wrapped[index]! : [truncate(leg, 34)];
      rail += textLines(legLines, 820, y, 22, `font-family="${SANS}" font-size="16" fill="${INK}"`);
      y += (legLines.length - 1) * 22 + 30;
    }
    if (data.legs.length > shown.length) {
      rail += `<text x="820" y="${n(y)}" font-family="${MONO}" font-size="12" letter-spacing="1" fill="${SLATE}">+${data.legs.length - shown.length} MORE</text>`;
    }
    rail += hairline(820, 1104, 356, "#D9D4CB") +
      `<text x="820" y="382" font-family="${MONO}" font-size="12" letter-spacing="2.5" fill="${SLATE}">` +
      `${escapeXml(`IF ${data.previewLabel ?? "$20"} GOES IN`)}</text>`;
    const outcome = (label: string, value: string | undefined, y: number) =>
      `<text x="820" y="${y}" font-family="${SANS}" font-size="17" fill="${INK_2}">${label}</text>` +
      `<text x="1104" y="${y}" font-family="${MONO}" font-size="20" font-weight="700" fill="${labelColor(value ?? "")}" text-anchor="end">${escapeXml(value ?? "—")}</text>`;
    rail += outcome("right", right?.pnlLabel, 414) + outcome("wrong", wrong?.pnlLabel, 444);
  }

  // The stub: call and fade, each with who's on it, and the least a call takes.
  const callPill = pillEnd(`CALL · ${data.callersCount}`, 72 + measurePill(`CALL · ${data.callersCount}`, 16, 2, 18).width, 546,
    { fill: CRIMSON, stroke: CRIMSON, color: CARD }, 16, 2);
  const fadePill = pillEnd(`FADE · ${data.fadersCount}`, 72 + callPill.width + 16 + measurePill(`FADE · ${data.fadersCount}`, 16, 2, 18).width, 546,
    { fill: "none", stroke: INK, color: INK }, 16, 2);
  const stub = (data.legs.length ? callPill.svg + fadePill.svg
    : `<text x="72" y="552" font-family="${MONO}" font-size="15" letter-spacing="3" fill="${SLATE}">ALL TALK</text>`) +
    (data.minCallLabel
      ? `<text x="1128" y="540" font-family="${MONO}" font-size="18" font-weight="700" fill="${INK}" text-anchor="end">${escapeXml(data.minCallLabel)}</text>`
      : "") +
    `<text x="1128" y="${data.minCallLabel ? 566 : 552}" font-family="${MONO}" font-size="12" letter-spacing="1.5" fill="${SLATE}" text-anchor="end">` +
    `${escapeXml(`${data.onChainSignature ? "ON SOLANA" : "RECEIPT"} ${data.receiptHash ? truncate(data.receiptHash, 26) : "pending"}`)}</text>`;

  const body =
    cardHeader(expression, sourcePill) +
    `<text x="72" y="204" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${SLATE}">THE TAKE</text>` +
    author + quote + rail + stub;
  return cardShell(`Bluff take · ${data.authorName}`, body, TAKE_TEAR);
}

export function renderTakeCardPng(data: TakeCardData): Uint8Array {
  return svgToPng(renderTakeCardSvg(data));
}
