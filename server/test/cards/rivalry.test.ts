// The rivalry card says "verified on solana" only with a transaction behind it, and always prints the hash.
import { describe, expect, it } from "vitest";
import { renderRivalryCardSvg } from "../../src/cards/index.ts";
import type { RivalryCardData } from "../../src/cards/index.ts";

const card = (onChainSignature: string | null): RivalryCardData => ({
  quote: "nvda rips", subject: "NVDA", callers: [], faders: [], statusLabel: "live · dead even",
  receiptHash: "a3f9c2...81d0", onChainSignature,
});

describe("rivalry card receipt badge", () => {
  it("is local without a signature, verified with one, and shows the hash either way", () => {
    const local = renderRivalryCardSvg(card(null));
    expect(local).toContain("LOCAL RECEIPT");
    expect(local).not.toContain("VERIFIED ON SOLANA");
    expect(local).toContain("a3f9c2...81d0");
    const stamped = renderRivalryCardSvg(card("5sig"));
    expect(stamped).toContain("VERIFIED ON SOLANA");
    expect(stamped).toContain("a3f9c2...81d0");
  });
});
