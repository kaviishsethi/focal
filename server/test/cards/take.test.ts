// focal's cards, in Night Graphite: a take's conviction card and a receipt are torn tickets with notches the colour of
// the canvas they sit on, carry the iris and the lowercase wordmark, escape what people typed, and render to 1200×630
// PNGs for link previews.
import { describe, expect, it } from "vitest";
import {
  renderReceiptCardPng, renderReceiptCardSvg, renderTakeCardPng, renderTakeCardSvg,
} from "../../src/cards/index.ts";
import type { ReceiptCardData, TakeCardData } from "../../src/cards/index.ts";
import { pngSize } from "../http/harness.ts";

const take: TakeCardData = {
  quote: `btc <script>alert("x")</script> & 100k`, authorName: "@sats & co", source: "x",
  legs: ["long btc", "yes on bitcoin hits $100k in december"], minCallLabel: "min $5.15", previewLabel: "$20",
  scenarios: [{ label: "wrong", pnlLabel: "-$12.40" }, { label: "right", pnlLabel: "+$18.10" }],
  noOfferLine: null, callersCount: 3, fadersCount: 1, receiptHash: "a3f9c2...81d0", onChainSignature: null,
};
const receipt: ReceiptCardData = {
  memberName: "sam", quote: "lol jensen's cooking again", timestampLabel: "dec 2, 2026", status: "won",
  legs: [{ label: "long nvda", amountLabel: "$12.00" }], pnlLabel: "+$4.20 (+21%)", pnlDirection: "up",
  receiptHash: "a3f9c2...81d0", onChainSignature: null, paperMode: true,
};
const notches = (svg: string, page = "#111312") =>
  (svg.match(new RegExp(`<circle cx="(?:26|1174)" cy="\\d+(?:\\.\\d+)?" r="16" fill="${page}"/>`, "g")) ?? []).length;

describe("the take card", () => {
  it("is a torn ticket that escapes the quote and shows the call and fade counts", () => {
    const svg = renderTakeCardSvg(take);
    expect(notches(svg)).toBe(2);
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("@sats &amp; co");
    expect(svg).toMatch(/CALL\s*·\s*3/);
    expect(svg).toMatch(/FADE\s*·\s*1/);
    expect(svg).toContain("IF $20 GOES IN");
    expect(svg).toContain(">focal</text>");
    expect(svg).toContain(`<circle cx="50" cy="50" r="13" fill="#CFE3BF"/>`);
    expect(svg).toMatch(/fill="#CFE3BF"[^>]*\/><text[^>]*>CALL · 3/);
    expect(svg).not.toMatch(/#D7263D|bluff/i);
  });

  it("says why there's no basket when there's none", () => {
    const svg = renderTakeCardSvg({ ...take, legs: [], minCallLabel: null, previewLabel: null, scenarios: [], noOfferLine: "no market for that one yet." });
    expect(svg).toContain("no market for that one yet.");
    expect(svg).not.toContain("IF $20 GOES IN");
  });
});

describe("the receipt card", () => {
  it("tears above its stub, on the graphite canvas", () => {
    const svg = renderReceiptCardSvg(receipt);
    expect(notches(svg)).toBe(2);
    expect(svg).toContain("<title>focal receipt · sam</title>");
    expect(svg).toContain("PAPER MODE");
    expect(svg).toContain("LOCAL RECEIPT");
    expect(svg).not.toContain(`r="3.5" fill="#8DC6A0"`);
  });

  it("marks a receipt stamped on solana with a row of sage dots", () => {
    const svg = renderReceiptCardSvg({ ...receipt, onChainSignature: "5h3kQ9xY2pLmN8vR4tWcZ7bF1dJ6sA0eG" });
    expect(svg).toContain("VERIFIED ON SOLANA");
    expect(svg.match(/r="3\.5" fill="#8DC6A0"/g)).toHaveLength(5);
  });
});

describe("card PNGs", () => {
  it("are 1200×630", () => {
    for (const bytes of [renderTakeCardPng(take), renderReceiptCardPng(receipt)]) {
      expect(pngSize(bytes)).toEqual({ width: 1200, height: 630 });
    }
  });
});
