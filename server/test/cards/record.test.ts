// The receipt card leads with its verdict when it has one and claims nothing it wasn't given; the board card leads
// with the record when it has standings, and older callers' cards (no verdict, no standings) still render.
import { describe, expect, it } from "vitest";
import { renderBoardCardPng, renderBoardCardSvg, renderReceiptCardPng, renderReceiptCardSvg } from "../../src/cards/index.ts";
import type { BoardCardData, CardVerdict, ReceiptCardData } from "../../src/cards/index.ts";
import { pngSize } from "../http/harness.ts";

const cutoffAt = Date.UTC(2026, 11, 31, 12);
const verdict = (status: CardVerdict["status"], extra: Partial<CardVerdict> = {}): CardVerdict => ({
  status, marketId: "jup-fed-dec", title: "fed cuts rates in december", side: "yes", cutoffAt, ruleVersion: 1, ...extra,
});
const receipt: ReceiptCardData = {
  memberName: "sam", quote: "fed cuts in december, bet", timestampLabel: "dec 2, 2026", status: "open",
  legs: [{ label: "yes on fed cuts", amountLabel: "$10.00" }], pnlLabel: null, pnlDirection: "flat",
  receiptHash: "a3f9c2...81d0", onChainSignature: null,
};
/** Just the words a card draws, in order. */
const words = (svg: string) => [...svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((match) => match[1]!.replace(/<[^>]+>/g, "")).join(" | ");

describe("the receipt card's verdict", () => {
  it("leads with right, the market, the side and how it resolved, before the quote", () => {
    const text = words(renderReceiptCardSvg({ ...receipt, verdict: verdict("right", { result: "yes", gradedAt: Date.UTC(2027, 0, 1) }) }));
    expect(text).toContain("THE VERDICT · RULE V1");
    expect(text).toContain("RIGHT");
    expect(text).toContain("sam said yes on “fed cuts rates in december”");
    expect(text).toContain("RESOLVED YES · JAN 1, 2027");
    expect(text.indexOf("RIGHT")).toBeLessThan(text.indexOf("fed cuts in december, bet"));
    expect(text).toContain("THE POSITION · OPEN");
  });

  it("says wrong, or when a pending call grades, and never verified without a signature", () => {
    const wrong = words(renderReceiptCardSvg({ ...receipt, verdict: verdict("wrong", { side: "no", result: "yes" }) }));
    expect(wrong).toContain("WRONG");
    expect(wrong).toContain("RESOLVED YES");
    const pending = words(renderReceiptCardSvg({ ...receipt, verdict: verdict("pending") }));
    expect(pending).toContain("PENDING");
    expect(pending).toContain("GRADES AFTER DEC 31, 2026");
    expect(pending).not.toContain("RESOLVED");
    for (const text of [wrong, pending]) {
      expect(text).toContain("LOCAL RECEIPT");
      expect(text).not.toContain("VERIFIED ON SOLANA");
    }
  });

  it("escapes a market title, and without a verdict keeps the quote-first card", () => {
    const svg = renderReceiptCardSvg({ ...receipt, verdict: verdict("pending", { title: `<b>"x"</b> & y` }) });
    expect(svg).not.toContain("<b>");
    expect(svg).toContain("&lt;b&gt;");
    const legacy = words(renderReceiptCardSvg(receipt));
    expect(legacy).not.toContain("VERDICT");
    expect(legacy).toContain("FROM THE CHAT · DEC 2, 2026");
    expect(legacy).toContain("OPEN");
  });
});

const board: BoardCardData = {
  groupLabel: "friends chat", dateLabel: "dec 5, 2026",
  topCallers: [{ rank: 1, name: "ava", pnlLabel: "+$12.40", hitRateLabel: "67% hit" }, { rank: 2, name: "sam", pnlLabel: "-$3.10", hitRateLabel: "50% hit" }],
  allTalk: [{ name: "lee", takesCount: 4, hitRateLabel: "25% right" }],
};

describe("the board card", () => {
  it("leads with the record: W–L, a signed streak and accuracy, with money down beside it", () => {
    const text = words(renderBoardCardSvg({
      ...board,
      standings: [
        { name: "ava", wins: 7, losses: 3, accuracyPct: 70, streak: 3 },
        { name: "sam 2", wins: 2, losses: 4, accuracyPct: 33.4, streak: -2 },
        { name: "lee", wins: 0, losses: 0, accuracyPct: null, streak: 0 },
      ],
    }));
    expect(text).toContain("THE RECORD");
    expect(text).toContain("MONEY DOWN");
    expect(text).toMatch(/01 \| ava \| 7–3 \| ▲ \+3 \| 70%/);
    expect(text).toMatch(/02 \| sam 2 \| 2–4 \| ▼ −2 \| 33%/);
    expect(text).toMatch(/03 \| lee \| 0–0 \| 0 \| —/);
    expect(text).toContain("+$12.40");
    expect(text).not.toContain("ALL TALK");
  });

  it("shows four and a count past five, says so when nothing's graded, and keeps the older layout without standings", () => {
    const many = Array.from({ length: 7 }, (_, index) => ({ name: `m${index}`, wins: 1, losses: 0, accuracyPct: 100, streak: 1 }));
    const crowded = words(renderBoardCardSvg({ ...board, standings: many }));
    expect(crowded).toContain("m3");
    expect(crowded).not.toContain("m4");
    expect(crowded).toContain("+3 MORE");
    expect(words(renderBoardCardSvg({ ...board, standings: [] }))).toContain("no graded calls yet");
    const legacy = words(renderBoardCardSvg(board));
    expect(legacy).toContain("SKIN IN THE GAME");
    expect(legacy).toContain("ALL TALK");
    expect(legacy).not.toContain("THE RECORD");
  });

  it("renders both new cards at 1200×630", () => {
    const bytes = [
      renderReceiptCardPng({ ...receipt, verdict: verdict("right", { result: "yes" }) }),
      renderBoardCardPng({ ...board, standings: [{ name: "ava", wins: 1, losses: 0, accuracyPct: 100, streak: 1 }] }),
    ];
    for (const png of bytes) expect(pngSize(png)).toEqual({ width: 1200, height: 630 });
  });
});
