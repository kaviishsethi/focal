import { describe, expect, it } from "vitest";
import {
  renderBasketChatCardPng,
  renderChatEventCardPng,
  renderChatEventCardSvg,
  renderChatHoldingCardPng,
  renderChatHoldingCardSvg,
  renderChatPortfolioCardPng,
  renderChatPortfolioCardSvg,
} from "../../src/cards/chat-cards.ts";
import type { Basket } from "../../src/basket/index.ts";

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe("dynamic iMessage chat cards", () => {
  it("renders a live event odds card with exact lit dot count and Retina PNG bytes", () => {
    const svg62 = renderChatEventCardSvg({
      title: "Fed cuts in December",
      outcome: "yes",
      cents: 62,
      minUsd: 5,
      investUsd: 20,
      fadeUsd: 20,
    });
    expect(svg62).toContain("Fed cuts in December");
    expect(svg62).toContain("62¢");
    expect(svg62).toContain("pays $1 if it happens");
    expect(svg62).toContain("min $5 · invest 20 · fade 20");
    // Exactly 62 sage lit dots and 38 muted dots in the 10x10 matrix.
    expect(svg62.match(/fill="#8DC6A0"/g)).toHaveLength(62);
    expect(svg62.match(/fill="#2E3330"/g)).toHaveLength(38);

    // Changing live odds dynamically changes the rendered dot matrix and cents readout.
    const svg38 = renderChatEventCardSvg({
      title: "Fed cuts in December",
      outcome: "no",
      cents: 38,
      minUsd: 5,
      investUsd: 20,
    });
    expect(svg38).toContain("38¢");
    expect(svg38).toContain("NO · Live event odds");
    expect(svg38).toContain("pays $1 if it doesn&apos;t");
    expect(svg38).not.toContain("fade");
    expect(svg38.match(/fill="#8DC6A0"/g)).toHaveLength(38);
    expect(svg38.match(/fill="#2E3330"/g)).toHaveLength(62);

    const png = renderChatEventCardPng({ title: "Fed cuts in December", outcome: "yes", cents: 62, minUsd: 5, investUsd: 20, fadeUsd: 20 });
    expect([...png.slice(0, 8)]).toEqual(PNG_MAGIC);
    expect(png.byteLength).toBeGreaterThan(2_000);
  });

  it("renders a dynamic portfolio card with live weights, dot strip, skipped note and PNG bytes", () => {
    const svg = renderChatPortfolioCardSvg({
      title: "Rate-cut AI & crypto",
      rows: [
        { label: "SOL · Spot", sharePct: 33.3, kind: "spot" },
        { label: "JUP · Spot", sharePct: 33.3, kind: "spot" },
        { label: "NVDA · Long 1x", sharePct: 33.4, kind: "perp" },
      ],
      skippedTickers: ["BONK", "WIF"],
      skippedReason: "skipped memecoins.",
      minUsd: 15,
      investUsd: 100,
    });
    expect(svg).toContain("Rate-cut AI &amp; crypto");
    expect(svg).toContain("SOL · Spot");
    expect(svg).toContain("NVDA · Long 1x");
    expect(svg).toContain("BONK, WIF");
    expect(svg).toContain("min $15 · invest 100");
    // Apportioned 28 dots total across the three legs.
    expect(svg.match(/<circle /g)).toHaveLength(28);

    const png = renderChatPortfolioCardPng({
      title: "Rate-cut AI & crypto",
      rows: [
        { label: "SOL · Spot", sharePct: 33.3, kind: "spot" },
        { label: "JUP · Spot", sharePct: 33.3, kind: "spot" },
        { label: "NVDA · Long 1x", sharePct: 33.4, kind: "perp" },
      ],
      minUsd: 15,
      investUsd: 100,
    });
    expect([...png.slice(0, 8)]).toEqual(PNG_MAGIC);
    expect(png.byteLength).toBeGreaterThan(2_000);
  });

  it("renders a dynamic holding check-in card with live value, P&L tone and dot-column horizon chart", () => {
    const svg = renderChatHoldingCardSvg({
      title: "Rate-cut AI & crypto",
      valueLabel: "$103.81",
      pnlLabel: "▲ +$3.99",
      tone: "gain",
      series: [100, 100.4, 99.6, 99.1, 100.2, 101.4, 102.2, 103.4, 103.81],
    });
    expect(svg).toContain("$103.81");
    expect(svg).toContain("▲ +$3.99");
    expect(svg).toContain("reply close to exit.");
    expect(svg).toContain('fill="#8DC6A0"');

    const lossSvg = renderChatHoldingCardSvg({
      title: "NVDA · Short 3x",
      valueLabel: "$17.20",
      pnlLabel: "▼ −$2.80",
      tone: "loss",
      series: [20, 19.6, 18.8, 17.9, 17.2],
    });
    expect(lossSvg).toContain('fill="#E2977C"');

    const png = renderChatHoldingCardPng({
      title: "Rate-cut AI & crypto",
      valueLabel: "$103.81",
      pnlLabel: "▲ +$3.99",
      tone: "gain",
      series: [100, 100.4, 99.6, 101.4, 103.81],
    });
    expect([...png.slice(0, 8)]).toEqual(PNG_MAGIC);
    expect(png.byteLength).toBeGreaterThan(2_000);
  });

  it("auto-selects event vs portfolio card from a live Basket", () => {
    const eventBasket: Basket = {
      belief: {
        id: "b1", groupId: "g1", memberId: "m1", messageIds: ["msg1"], quote: "fed cuts in december",
        kind: "event", claim: "fed cuts in december", stance: "yes", topics: ["fed"], horizon: "months", confidence: "high", tell: null, at: 1,
      },
      instrument: null,
      offeredAt: 1,
      legs: [{
        kind: "event", condition: null, marketId: "FED-DEC", eventId: "FED", eventTitle: "Fed rate decision",
        title: "Fed cuts in December", strike: null, description: "fed cuts in december", outcome: "yes",
        rulesHash: "h1", deposit: 5_000_000n, averagePrice: 620_000n, estimatedContractsMicro: 8_060_000n,
        estimatedPayout: 8_060_000n, closesAt: 9_999_999_999_999, reason: "pays $1 if yes",
      }],
    };
    const png = renderBasketChatCardPng(eventBasket, { minMicros: 5_000_000n, investMicros: 20_000_000n, canFade: true });
    expect(png).not.toBeNull();
    expect([...png!.slice(0, 8)]).toEqual(PNG_MAGIC);
  });
});
