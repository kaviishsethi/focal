import { Resvg } from "@resvg/resvg-js";

import type { BoardCardData, CardStanding, CardVerdict, ReceiptCardData, RivalryCardData, TakeCardData } from "./types.ts";

// focal's Night Graphite (docs/brand/REBRAND_EXPLORATION.md §04): a graphite card raised on a darker canvas, warm ink
// for words, and colour only where it means something: sage is up, clay is down, pale sage is the pupil and the one
// action. Panels sink back to the canvas behind a hairline, so resvg draws every edge the same everywhere.
const CANVAS = "#111312";
const SURFACE = "#1A1D1B";
const PANEL = CANVAS;
const INK = "#ECE9E1";
const MUTED = "#9A9C95";
const HAIRLINE = "#2C302D";
const GAIN = "#8DC6A0";
const LOSS = "#E2977C";
const ACCENT = "#CFE3BF";

const SANS = "'Inter Tight', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const MONO = "'JetBrains Mono', Menlo, Monaco, 'Courier New', monospace";

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;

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

function hairline(x1: number, x2: number, y: number, color = HAIRLINE): string {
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

/** A fact: outlined in ink. Quiet: outlined in muted ink. Sage and clay fill only for a result, pale sage for the action. */
const FACT_PILL: PillStyle = { fill: "none", stroke: INK, color: INK };
const QUIET_PILL: PillStyle = { fill: "none", stroke: MUTED, color: MUTED };
const GAIN_PILL: PillStyle = { fill: GAIN, stroke: GAIN, color: CANVAS };
const LOSS_PILL: PillStyle = { fill: LOSS, stroke: LOSS, color: CANVAS };
const ACTION_PILL: PillStyle = { fill: ACCENT, stroke: ACCENT, color: CANVAS };

const STATUS_LABEL: Record<ReceiptCardData["status"], string> = {
  open: "OPEN",
  won: "WON",
  lost: "LOST",
  closed: "CLOSED",
  all_talk: "ALL TALK",
};

function labelColor(label: string): string {
  const trimmed = label.trim();
  if (trimmed.startsWith("-") || trimmed.startsWith("−")) return LOSS;
  if (trimmed.startsWith("+")) return GAIN;
  return MUTED;
}

/**
 * focal's mark, the phyllotaxis iris, drawn from its geometry in a 100-unit box: the mid cut's 70 dots on a
 * golden-angle spiral at radius 47·√((i+½)/70), the innermost cleared for a ring around the pale sage pupil. A dot
 * grows with its distance from the centre and tapers toward the rim. It matches docs/brand/focal-mark-mid.svg.
 */
const IRIS = (() => {
  const count = 70;
  const golden = (137.508 * Math.PI) / 180;
  let dots = "";
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const radius = 47 * Math.sqrt(t);
    if (radius < 21) continue;
    const size = Math.min(1.093 + 0.0555 * radius, 8.575 * (1.129 - t));
    dots += `<circle cx="${n(50 + radius * Math.cos(i * golden))}" cy="${n(50 + radius * Math.sin(i * golden))}" r="${n(size)}" fill="${INK}"/>`;
  }
  return `${dots}<circle cx="50" cy="50" r="13" fill="${ACCENT}"/>`;
})();

function iris(x: number, y: number, size: number): string {
  return `<svg x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" viewBox="0 0 100 100">${IRIS}</svg>`;
}

/**
 * The card: a graphite card raised on the canvas. `tearY` puts the tear-ticket's notch pair on that line (only on a
 * take's conviction card and a receipt), the hairline between them plain, never dashed.
 */
function cardShell(title: string, body: string, tearY?: number): string {
  const tear = tearY === undefined ? "" :
    hairline(26, 1174, tearY) +
    `<circle cx="26" cy="${n(tearY)}" r="${NOTCH}" fill="${CANVAS}"/>` +
    `<circle cx="1174" cy="${n(tearY)}" r="${NOTCH}" fill="${CANVAS}"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" ` +
    `viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img">` +
    `<title>${escapeXml(title)}</title>` +
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${CANVAS}"/>` +
    `<rect x="26" y="26" width="1148" height="578" rx="18" fill="${SURFACE}"/>` +
    body +
    tear +
    `</svg>`
  );
}

/** The notch radius: 8px where a 1200px card is shown at about half size, as chat previews show it. */
const NOTCH = 16;

/** The iris and the lowercase wordmark, a pill on the right, and the hairline under them. */
function cardHeader(pill: string): string {
  return (
    iris(72, 66, 74) +
    `<text x="162" y="125" font-family="${SANS}" font-size="42" font-weight="500" fill="${INK}" letter-spacing="-1.5">focal</text>` +
    pill +
    hairline(72, 1128, 164)
  );
}

/** Where a receipt's tear line runs: the stamp below it is the stub you keep. */
const RECEIPT_TEAR = 516;

/**
 * The receipt's stub: the canvas below the tear line, with the hash, the signature and whether it's on Solana. A
 * stamped receipt carries a row of sage dots, the mark of a confirmed fill.
 */
function receiptFooter(receiptHash: string | null, signature: string | null, paperMode: boolean): string {
  const verified = Boolean(signature);
  const badge = pillEnd(verified ? "VERIFIED ON SOLANA" : "LOCAL RECEIPT", 1128, 560, verified ? GAIN_PILL : QUIET_PILL, 12, 2);
  const hash = receiptHash ? truncate(receiptHash, 26) : "none";
  const stub =
    `<rect x="26" y="${RECEIPT_TEAR}" width="1148" height="${604 - RECEIPT_TEAR}" rx="18" fill="${CANVAS}"/>` +
    `<rect x="26" y="${RECEIPT_TEAR}" width="1148" height="24" fill="${CANVAS}"/>`;
  const hashLine =
    `<text x="72" y="${signature ? 556 : 566}" font-family="${MONO}" font-size="13" letter-spacing="1.5">` +
    `<tspan fill="${MUTED}">RECEIPT </tspan><tspan fill="${INK}" font-weight="700">${escapeXml(hash)}</tspan></text>`;
  const signatureLine = signature
    ? `<text x="72" y="580" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${MUTED}">SOLANA · ${escapeXml(truncate(signature, 56))}</text>`
    : "";
  const paper = paperMode ? pillEnd("PAPER MODE", 1128 - badge.width - 14, 560, FACT_PILL, 11, 2) : undefined;
  const dotsRight = 1128 - badge.width - (paper ? paper.width + 14 : 0) - 24;
  const stamped = verified
    ? Array.from({ length: 5 }, (_, index) => `<circle cx="${n(dotsRight - index * 14)}" cy="560" r="3.5" fill="${GAIN}"/>`).join("")
    : "";
  return stub + hashLine + signatureLine + stamped + (paper?.svg ?? "") + badge.svg;
}

function statusStyle(status: ReceiptCardData["status"]): PillStyle {
  switch (status) {
    case "won":
      return GAIN_PILL;
    case "lost":
      return LOSS_PILL;
    case "open":
      return FACT_PILL;
    case "closed":
    case "all_talk":
      return QUIET_PILL;
  }
}

function pnlColor(direction: ReceiptCardData["pnlDirection"]): string {
  return direction === "up" ? GAIN : direction === "down" ? LOSS : MUTED;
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
    legRows += `<text x="820" y="270" font-family="${SANS}" font-size="16" font-style="italic" fill="${MUTED}">no legs · all talk</text>`;
  }
  legs.forEach((leg, index) => {
    const y = 260 + index * 36;
    const amount = truncate(leg.amountLabel, 14);
    // Keep the label clear of the right-aligned amount at the widest possible font size.
    const labelMax = Math.max(8, Math.floor((284 - amount.length * 9.3 - 12) / 8));
    legRows +=
      `<text x="820" y="${n(y)}" font-family="${SANS}" font-size="16" fill="${INK}">${escapeXml(truncate(leg.label, labelMax))}</text>` +
      `<text x="1104" y="${n(y)}" font-family="${MONO}" font-size="15" fill="${INK}" text-anchor="end">${escapeXml(amount)}</text>`;
    if (index < legs.length - 1) legRows += hairline(820, 1104, y + 13, HAIRLINE);
  });
  if (extraLegs > 0) {
    legRows +=
      `<text x="820" y="${n(260 + legs.length * 36)}" font-family="${MONO}" font-size="12" letter-spacing="1" fill="${MUTED}">` +
      `+${extraLegs} MORE</text>`;
  }
  // Scale to the panel rather than clip a number: a cut-off P&L reads as a different one.
  const pnlText = truncate(data.pnlLabel?.trim() || "—", 32);
  const pnlSize = Math.min(40, Math.max(14, Math.floor(284 / (0.62 * pnlText.length))));
  const pnlFill = data.pnlLabel ? pnlColor(data.pnlDirection) : MUTED;
  const heading = withStatus ? `THE POSITION · ${STATUS_LABEL[data.status]}` : "THE POSITION";
  return (
    `<rect x="796" y="196" width="332" height="304" rx="16" fill="${PANEL}" stroke="${HAIRLINE}" stroke-width="1.5"/>` +
    `<text x="820" y="228" font-family="${MONO}" font-size="12" letter-spacing="2.5" fill="${MUTED}">${escapeXml(heading)}</text>` +
    legRows +
    hairline(820, 1104, 390, HAIRLINE) +
    `<text x="820" y="416" font-family="${MONO}" font-size="12" letter-spacing="2.5" fill="${MUTED}">P&amp;L SINCE THE CALL</text>` +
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
      ? pillEnd(truncate(data.timestampLabel.toUpperCase(), 24), 1128, 104, QUIET_PILL, 13, 2).svg
      : "";
    const word = VERDICT_WORD[verdict.status];
    const wordFill = verdict.status === "right" ? GAIN : verdict.status === "wrong" ? LOSS : INK;
    const callLines = wrapText(`${member} said ${verdict.side} on “${verdict.title.replace(/\s+/g, " ").trim()}”`, 50, 2);
    const callBottom = 336 + (callLines.length - 1) * 30;
    const outcome = verdict.status === "pending"
      ? `GRADES AFTER ${cardDate(verdict.cutoffAt)}`
      : `${verdict.result ? `RESOLVED ${verdict.result.toUpperCase()}` : "GRADED"}${verdict.gradedAt ? ` · ${cardDate(verdict.gradedAt)}` : ""}`;
    const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 46, 2);
    const quoteTop = callBottom + 70;
    left =
      `<text x="72" y="204" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${MUTED}">THE VERDICT · RULE V${verdict.ruleVersion}</text>` +
      `<text x="68" y="290" font-family="${SANS}" font-size="88" font-weight="800" letter-spacing="-2" fill="${wordFill}">${word}</text>` +
      textLines(callLines, 72, 336, 30, `font-family="${SANS}" font-size="22" font-weight="600" fill="${INK}"`) +
      `<text x="72" y="${n(callBottom + 28)}" font-family="${MONO}" font-size="12" letter-spacing="2" fill="${MUTED}">${escapeXml(truncate(outcome, 60))}</text>` +
      `<rect x="72" y="${n(quoteTop - 22)}" width="4" height="${n((quoteLines.length - 1) * 32 + 30)}" fill="${ACCENT}"/>` +
      textLines(quoteLines, 92, quoteTop, 32, `font-family="${SANS}" font-size="24" font-weight="500" fill="${MUTED}"`);
  } else {
    pill = pillEnd(STATUS_LABEL[data.status], 1128, 104, statusStyle(data.status), 14, 2.5).svg;
    const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 30, 4);
    const quoteRuleBottom = 300 + (quoteLines.length - 1) * 54 + 14;
    const eyebrow = `FROM THE CHAT${data.timestampLabel ? ` · ${data.timestampLabel.toUpperCase()}` : ""}`;
    left =
      `<text x="72" y="204" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${MUTED}">${escapeXml(truncate(eyebrow, 62))}</text>` +
      `<circle cx="77" cy="241" r="5" fill="${ACCENT}"/>` +
      `<text x="94" y="246" font-family="${SANS}" font-size="22" font-weight="600" fill="${INK}">${escapeXml(member)}</text>` +
      `<rect x="72" y="272" width="4" height="${n(quoteRuleBottom - 272)}" fill="${ACCENT}"/>` +
      textLines(quoteLines, 100, 300, 54, `font-family="${SANS}" font-size="42" font-weight="500" fill="${INK}"`);
  }

  const body =
    cardHeader(pill) +
    left +
    positionRail(data, verdict !== undefined) +
    receiptFooter(data.receiptHash, data.onChainSignature, data.paperMode === true);
  return cardShell(`focal receipt · ${data.memberName}`, body, RECEIPT_TEAR);
}

/** You're long, he's short. The card puts both sides on the table. */
export function renderRivalryCardSvg(data: RivalryCardData): string {
  const statusLabel = truncate(data.statusLabel.toUpperCase(), 30);
  const statusPill = pillEnd(statusLabel, 1128, 104, FACT_PILL, 13, 2).svg;
  const verified = Boolean(data.onChainSignature);

  const quoteSource = data.quote.replace(/\s+/g, " ").trim();
  const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 60, 2);
  const quote = textLines(quoteLines, 72, 236, 40, `font-family="${SANS}" font-size="32" font-weight="500" fill="${INK}"`);
  const subjectY = 236 + (quoteLines.length - 1) * 40 + 36;
  const subject =
    `<circle cx="76" cy="${n(subjectY - 6)}" r="4" fill="${ACCENT}"/>` +
    `<text x="92" y="${n(subjectY)}" font-family="${MONO}" font-size="14" letter-spacing="2.5" fill="${INK}">${escapeXml(truncate(data.subject.toUpperCase(), 54))}</text>`;

  const columnsRule = hairline(72, 1128, 336);
  const headings =
    `<text x="72" y="370" font-family="${MONO}" font-size="13" letter-spacing="4" fill="${GAIN}">CALL</text>` +
    `<text x="1128" y="370" font-family="${MONO}" font-size="13" letter-spacing="4" fill="${LOSS}" text-anchor="end">FADE</text>`;

  const callers = stakesRows(data.callers, 72, 520, 384);
  const faders = stakesRows(data.faders, 680, 1128, 384);

  const centre =
    `<circle cx="600" cy="428" r="64" fill="${SURFACE}" stroke="${HAIRLINE}" stroke-width="1.5"/>` +
    iris(552, 380, 96);

  const body =
    cardHeader(statusPill) +
    `<text x="72" y="200" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${MUTED}">THE RIVALRY</text>` +
    quote +
    subject +
    columnsRule +
    headings +
    callers +
    faders +
    centre +
    hairline(72, 1128, 522) +
    `<text x="72" y="562" font-family="${MONO}" font-size="13" letter-spacing="1.5">` +
    `<tspan fill="${MUTED}">RECEIPT </tspan><tspan fill="${INK}" font-weight="700">${escapeXml(data.receiptHash ? truncate(data.receiptHash, 26) : "none")}</tspan></text>` +
    pillEnd(
      verified ? "VERIFIED ON SOLANA" : "LOCAL RECEIPT",
      1128,
      562,
      verified ? GAIN_PILL : QUIET_PILL,
      12,
      2,
    ).svg;

  return cardShell(`focal rivalry · ${data.subject}`, body);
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
    svg += `<text x="${n(x)}" y="${n(top + 18)}" font-family="${SANS}" font-size="16" font-style="italic" fill="${MUTED}">nobody yet</text>`;
  }
  shown.forEach((row, index) => {
    const y = top + index * 38;
    svg +=
      `<text x="${n(x)}" y="${n(y + 18)}" font-family="${SANS}" font-size="19" font-weight="600" fill="${INK}">${escapeXml(truncate(row.name, 18))}</text>` +
      `<text x="${n(x)}" y="${n(y + 36)}" font-family="${MONO}" font-size="12" fill="${MUTED}">${escapeXml(truncate(row.amountLabel, 24))}</text>` +
      `<text x="${n(right)}" y="${n(y + 22)}" font-family="${MONO}" font-size="17" font-weight="700" fill="${labelColor(row.pnlLabel)}" text-anchor="end">${escapeXml(truncate(row.pnlLabel, 18))}</text>`;
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="${n(x)}" y="${n(top + shown.length * 38 + 26)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${MUTED}">` +
      `+${extra} MORE</text>`;
  }
  return svg;
}

/**
 * The group's board. With standings, the record leads (right or wrong, no money) and money down sits beside it;
 * without, the two older boards: skin in the game, and all talk.
 */
export function renderBoardCardSvg(data: BoardCardData): string {
  const groupPill = pillEnd(truncate(data.groupLabel.toUpperCase(), 26), 1128, 104, FACT_PILL, 13, 2).svg;
  const recordLed = data.standings !== undefined;
  const headings = recordLed
    ? `<text x="72" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${INK}">THE RECORD</text>` +
      `<rect x="72" y="220" width="44" height="4" fill="${ACCENT}"/>` +
      `<text x="460" y="210" font-family="${MONO}" font-size="11" letter-spacing="2" fill="${MUTED}" text-anchor="end">W–L</text>` +
      `<text x="560" y="210" font-family="${MONO}" font-size="11" letter-spacing="2" fill="${MUTED}" text-anchor="end">STREAK</text>` +
      `<text x="680" y="210" font-family="${MONO}" font-size="11" letter-spacing="2" fill="${MUTED}" text-anchor="end">RIGHT</text>` +
      `<text x="768" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${INK}">MONEY DOWN</text>` +
      hairline(72, 1128, 240, HAIRLINE) +
      `<line x1="728" y1="258" x2="728" y2="500" stroke="${HAIRLINE}" stroke-width="1.5"/>`
    : `<text x="72" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${INK}">SKIN IN THE GAME</text>` +
      `<rect x="72" y="220" width="44" height="4" fill="${ACCENT}"/>` +
      `<text x="636" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${INK}">ALL TALK</text>` +
      `<text x="748" y="210" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${LOSS}">($0 DOWN)</text>` +
      `<rect x="1084" y="220" width="44" height="4" fill="${ACCENT}"/>` +
      hairline(72, 1128, 240, HAIRLINE) +
      `<line x1="598" y1="258" x2="598" y2="500" stroke="${HAIRLINE}" stroke-width="1.5"/>`;
  const columns = data.standings !== undefined
    ? recordBoard(data.standings) + moneyBoard(data.topCallers, 768)
    : callerBoard(data.topCallers) + allTalkBoard(data.allTalk);

  return cardShell(
    `focal board · ${data.groupLabel}`,
    cardHeader(groupPill) +
      headings +
      columns +
      hairline(72, 1128, 522, HAIRLINE) +
      `<text x="72" y="562" font-family="${MONO}" font-size="12" letter-spacing="1.5" fill="${MUTED}">BOARD · ${escapeXml(data.dateLabel.toUpperCase())}</text>` +
      `<text x="1128" y="562" font-family="${SANS}" font-size="15" font-style="italic" fill="${MUTED}" text-anchor="end">talk is free. positions aren&apos;t.</text>`,
  );
}

/** Up to five standings; past five, four and a count. Signs and arrows carry the streak, not colour alone. */
function recordBoard(rows: readonly CardStanding[]): string {
  if (rows.length === 0) {
    return `<text x="72" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${MUTED}">no graded calls yet</text>`;
  }
  const shown = rows.length > 5 ? rows.slice(0, 4) : rows;
  let svg = "";
  shown.forEach((row, index) => {
    const top = 256 + index * 48;
    const streak = row.streak > 0 ? `▲ +${row.streak}` : row.streak < 0 ? `▼ −${-row.streak}` : "0";
    const streakFill = row.streak > 0 ? GAIN : row.streak < 0 ? LOSS : MUTED;
    const accuracy = row.accuracyPct === null ? "—" : `${Math.round(row.accuracyPct)}%`;
    svg +=
      `<text x="72" y="${n(top + 26)}" font-family="${MONO}" font-size="14" fill="${index === 0 ? INK : MUTED}">${String(index + 1).padStart(2, "0")}</text>` +
      `<text x="116" y="${n(top + 26)}" font-family="${SANS}" font-size="20" font-weight="600" fill="${INK}">${escapeXml(truncate(row.name, 16))}</text>` +
      `<text x="460" y="${n(top + 26)}" font-family="${MONO}" font-size="17" fill="${INK}" text-anchor="end">${escapeXml(`${row.wins}–${row.losses}`)}</text>` +
      `<text x="560" y="${n(top + 26)}" font-family="${MONO}" font-size="16" font-weight="700" fill="${streakFill}" text-anchor="end">${escapeXml(streak)}</text>` +
      `<text x="680" y="${n(top + 27)}" font-family="${MONO}" font-size="22" font-weight="700" fill="${INK}" text-anchor="end">${escapeXml(accuracy)}</text>`;
    if (index < shown.length - 1) svg += hairline(72, 680, top + 40, HAIRLINE);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="72" y="${n(256 + shown.length * 48 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${MUTED}">` +
      `+${extra} MORE</text>`;
  }
  return svg;
}

/** Money down beside the record: names and P&L, at most four. */
function moneyBoard(rows: BoardCardData["topCallers"], x: number): string {
  if (rows.length === 0) {
    return `<text x="${x}" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${MUTED}">nobody has money down yet</text>`;
  }
  const shown = rows.length > 4 ? rows.slice(0, 3) : rows;
  let svg = "";
  shown.forEach((row, index) => {
    const top = 256 + index * 48;
    svg +=
      `<text x="${x}" y="${n(top + 26)}" font-family="${SANS}" font-size="18" font-weight="600" fill="${INK}">${escapeXml(truncate(row.name, 14))}</text>` +
      `<text x="1128" y="${n(top + 26)}" font-family="${MONO}" font-size="17" font-weight="700" fill="${labelColor(row.pnlLabel)}" text-anchor="end">${escapeXml(truncate(row.pnlLabel, 14))}</text>`;
    if (index < shown.length - 1) svg += hairline(x, 1128, top + 40, HAIRLINE);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="${x}" y="${n(256 + shown.length * 48 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${MUTED}">` +
      `+${extra} MORE</text>`;
  }
  return svg;
}

function callerBoard(rows: BoardCardData["topCallers"]): string {
  const shown = rows.length > 4 ? rows.slice(0, 3) : rows;
  if (shown.length === 0) {
    return `<text x="72" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${MUTED}">nobody has money down yet</text>`;
  }
  let svg = "";
  shown.forEach((row, index) => {
    const top = 268 + index * 58;
    svg +=
      `<text x="72" y="${n(top + 22)}" font-family="${MONO}" font-size="14" fill="${MUTED}">${escapeXml(truncate(String(row.rank).padStart(2, "0"), 3))}</text>` +
      `<text x="116" y="${n(top + 22)}" font-family="${SANS}" font-size="20" font-weight="600" fill="${INK}">${escapeXml(truncate(row.name, 18))}</text>` +
      `<text x="116" y="${n(top + 42)}" font-family="${MONO}" font-size="12" fill="${MUTED}">${escapeXml(truncate(row.hitRateLabel, 20))}</text>` +
      `<text x="560" y="${n(top + 26)}" font-family="${MONO}" font-size="19" font-weight="700" fill="${labelColor(row.pnlLabel)}" text-anchor="end">${escapeXml(truncate(row.pnlLabel, 16))}</text>`;
    if (index < shown.length - 1) svg += hairline(72, 560, top + 50, HAIRLINE);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="72" y="${n(268 + shown.length * 58 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${MUTED}">` +
      `+${extra} MORE CALLERS</text>`;
  }
  return svg;
}

function allTalkBoard(rows: BoardCardData["allTalk"]): string {
  const shown = rows.length > 4 ? rows.slice(0, 3) : rows;
  if (shown.length === 0) {
    return `<text x="636" y="300" font-family="${SANS}" font-size="16" font-style="italic" fill="${MUTED}">no takes yet</text>`;
  }
  let svg = "";
  shown.forEach((row, index) => {
    const top = 268 + index * 58;
    svg +=
      `<text x="636" y="${n(top + 22)}" font-family="${SANS}" font-size="20" font-weight="600" fill="${INK}">${escapeXml(truncate(row.name, 18))}</text>` +
      `<text x="636" y="${n(top + 42)}" font-family="${MONO}" font-size="12" fill="${MUTED}">${escapeXml(truncate(`${row.takesCount} takes`, 20))}</text>` +
      `<text x="1128" y="${n(top + 26)}" font-family="${MONO}" font-size="17" font-weight="700" fill="${MUTED}" text-anchor="end">${escapeXml(truncate(row.hitRateLabel, 16))}</text>`;
    if (index < shown.length - 1) svg += hairline(636, 1128, top + 50, HAIRLINE);
  });
  const extra = rows.length - shown.length;
  if (extra > 0) {
    svg +=
      `<text x="1128" y="${n(268 + shown.length * 58 + 18)}" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${MUTED}" text-anchor="end">` +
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
  const sourcePill = pillEnd(SOURCE_LABEL[data.source], 1128, 104, FACT_PILL, 13, 2).svg;

  const quoteSource = data.quote.replace(/\s+/g, " ").trim();
  const quoteLines = wrapText(quoteSource ? `“${quoteSource}”` : "…", 28, 4);
  const quoteBottom = 300 + (quoteLines.length - 1) * 52 + 14;
  const author =
    `<circle cx="77" cy="241" r="5" fill="${ACCENT}"/>` +
    `<text x="94" y="246" font-family="${SANS}" font-size="22" font-weight="600" fill="${INK}">${escapeXml(truncate(data.authorName, 28))}</text>`;
  const quote =
    `<rect x="72" y="272" width="4" height="${n(quoteBottom - 272)}" fill="${ACCENT}"/>` +
    textLines(quoteLines, 100, 300, 52, `font-family="${SANS}" font-size="40" font-weight="600" fill="${INK}"`);

  let rail = `<rect x="796" y="196" width="332" height="264" rx="16" fill="${PANEL}" stroke="${HAIRLINE}" stroke-width="1.5"/>` +
    `<text x="820" y="228" font-family="${MONO}" font-size="12" letter-spacing="3" fill="${MUTED}">THE BASKET</text>`;
  if (data.legs.length === 0) {
    rail += textLines(wrapText(data.noOfferLine ?? "no basket for this one.", 30, 3), 820, 264, 24,
      `font-family="${SANS}" font-size="17" font-style="italic" fill="${MUTED}"`);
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
      rail += `<text x="820" y="${n(y)}" font-family="${MONO}" font-size="12" letter-spacing="1" fill="${MUTED}">+${data.legs.length - shown.length} MORE</text>`;
    }
    rail += hairline(820, 1104, 356) +
      `<text x="820" y="382" font-family="${MONO}" font-size="12" letter-spacing="2.5" fill="${MUTED}">` +
      `${escapeXml(`IF ${data.previewLabel ?? "$20"} GOES IN`)}</text>`;
    const outcome = (label: string, value: string | undefined, y: number) =>
      `<text x="820" y="${y}" font-family="${SANS}" font-size="17" fill="${MUTED}">${label}</text>` +
      `<text x="1104" y="${y}" font-family="${MONO}" font-size="20" font-weight="700" fill="${labelColor(value ?? "")}" text-anchor="end">${escapeXml(value ?? "—")}</text>`;
    rail += outcome("right", right?.pnlLabel, 414) + outcome("wrong", wrong?.pnlLabel, 444);
  }

  // The stub: call and fade, each with who's on it, and the least a call takes.
  const callPill = pillEnd(`CALL · ${data.callersCount}`, 72 + measurePill(`CALL · ${data.callersCount}`, 16, 2, 18).width, 546,
    ACTION_PILL, 16, 2);
  const fadePill = pillEnd(`FADE · ${data.fadersCount}`, 72 + callPill.width + 16 + measurePill(`FADE · ${data.fadersCount}`, 16, 2, 18).width, 546,
    FACT_PILL, 16, 2);
  const stub = (data.legs.length ? callPill.svg + fadePill.svg
    : `<text x="72" y="552" font-family="${MONO}" font-size="15" letter-spacing="3" fill="${MUTED}">ALL TALK</text>`) +
    (data.minCallLabel
      ? `<text x="1128" y="540" font-family="${MONO}" font-size="18" font-weight="700" fill="${INK}" text-anchor="end">${escapeXml(data.minCallLabel)}</text>`
      : "") +
    `<text x="1128" y="${data.minCallLabel ? 566 : 552}" font-family="${MONO}" font-size="12" letter-spacing="1.5" fill="${MUTED}" text-anchor="end">` +
    `${escapeXml(`${data.onChainSignature ? "ON SOLANA" : "RECEIPT"} ${data.receiptHash ? truncate(data.receiptHash, 26) : "pending"}`)}</text>`;

  const body =
    cardHeader(sourcePill) +
    `<text x="72" y="204" font-family="${MONO}" font-size="13" letter-spacing="3" fill="${MUTED}">THE TAKE</text>` +
    author + quote + rail + stub;
  return cardShell(`focal take · ${data.authorName}`, body, TAKE_TEAR);
}

export function renderTakeCardPng(data: TakeCardData): Uint8Array {
  return svgToPng(renderTakeCardSvg(data));
}
