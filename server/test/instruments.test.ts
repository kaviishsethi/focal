import { describe, expect, it } from "vitest";
import { decideOffer, resolveInstrument } from "../src/basket/index.ts";
import type { PriceBelief } from "../src/basket/index.ts";
import { parseEvent } from "../src/basket/event.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

const catalog = loadCatalog("explicit");
const belief = (subject: string, ticker: string | null, assetClass: PriceBelief["assetClass"]): PriceBelief => ({
  kind: "price", id: "b", groupId: "g", memberId: "m", messageIds: ["1"], quote: "q", subject, ticker, assetClass,
  direction: "up", horizon: "weeks", confidence: "high", tell: null, at: now,
});
const resolve = (...read: Parameters<typeof belief>) => resolveInstrument(belief(...read), catalog.instruments)?.symbol;

describe("instrument resolution", () => {
  it("matches a ticker to a symbol or a subject to a name, case-insensitively and on the whole string", () => {
    expect(resolve("Palantir", "PLTR", "equity")).toBe("PLTR");
    expect(resolve("palantir", null, "equity")).toBe("PLTR");
    expect(resolve("whatever", "$pltr", "equity")).toBe("PLTR");
    expect(resolve("Euro", null, "fx")).toBe("EURUSD");
    expect(resolve("Silver", "XAG", "commodity")).toBe("SILVER");
    expect(resolve("Palantir Technologies", null, "equity")).toBeUndefined();
    expect(resolve("pltr stock", null, "equity")).toBeUndefined();
  });

  it("keeps the curated nicknames", () => {
    expect(resolve("jensen's company", "NVDA", "equity")).toBe("NVDA");
    expect(resolve("Ether", null, "crypto")).toBe("ETH");
    expect(resolve("xau", null, "commodity")).toBe("GOLD");
  });

  it("resolves Phoenix's thousand-unit tokens from the plain ticker", () => {
    expect(resolve("BONK", "BONK", "crypto")).toBe("kBONK");
    expect(resolve("shib", null, "crypto")).toBe("kSHIB");
    expect(resolve("Pepe", "PEPE", "crypto")).toBe("kPEPE");
  });

  it("gives no instrument on an asset-class mismatch, an untradable class or two hits", () => {
    expect(resolve("Backpack", "BP", "crypto")).toBe("BP");
    expect(resolve("BP", "BP", "equity")).toBeUndefined();
    expect(resolve("Solana", "SOL", "equity")).toBeUndefined();
    expect(resolve("Rent", null, "other")).toBeUndefined();
    expect(resolve("Solana", "ETH", "crypto")).toBeUndefined();
    expect(resolve("Apple", "MSFT", "equity")).toBeUndefined();
  });

  it("says no_price for a resolved instrument without a recorded mark", () => {
    const reads: Parameters<typeof belief>[] = [["Palantir", "PLTR", "equity"], ["Bonk", "BONK", "crypto"]];
    for (const read of reads) {
      expect(decideOffer(belief(...read), { id: "m", name: "m" }, [], catalog, now))
        .toEqual({ kind: "none", reason: "no_price" });
    }
    expect(decideOffer(belief("BP", "BP", "equity"), { id: "m", name: "m" }, [], catalog, now))
      .toEqual({ kind: "none", reason: "unknown_subject" });
  });
});

describe("generalised price templates", () => {
  const spy = catalog.instruments.find(({ symbol }) => symbol === "SPY");
  const market = catalog.events.find(({ marketId }) => marketId === "POLY-7500987");
  if (!spy || !market) throw new Error("SPY fixtures are missing");

  it("read a non-curated Phoenix instrument from its (SYMBOL) in the venue title", () => {
    expect(spy.name).toBeNull();
    expect(market.eventTitle).toBe("S&P 500 (SPY) closes above ___ on December 2?");
    expect(parseEvent(market, spy)).toEqual({ direction: "up", kind: "close_above", strike: "$740" });
    expect(parseEvent({ ...market, eventTitle: "S&P 500 (SPX) closes above ___ on December 2?" }, spy)).toBeUndefined();
  });

  it("offer an unpriced non-curated instrument as a YES-only event basket", () => {
    const book = { ...market, yesAsks: [{ price: 480_000n, contractsMicro: 100_000_000n }] };
    const decision = decideOffer(
      { ...belief("S&P 500", "SPY", "equity"), horizon: "today" }, { id: "m", name: "m" }, [],
      { ...catalog, events: [book] }, now,
    );
    if (decision.kind !== "offer") throw new Error(decision.reason);
    expect(decision.basket.legs).toMatchObject([{
      kind: "event", outcome: "yes", marketId: "POLY-7500987", condition: "close_above",
      description: "SPY closes above $740 on dec 2",
    }]);
    expect(decision.text.chatLines).toEqual(["$5 yes on spy. card's below. call?"]);
    expect(decision.text.card.lines.slice(1, 3)).toEqual(["bullish SPY · today · high", "yes · SPY closes above $740 on dec 2 · $5"]);
  });
});
