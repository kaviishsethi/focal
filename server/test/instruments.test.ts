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
    expect(resolve("Palantir stock", "$pltr", "equity")).toBe("PLTR");
    expect(resolve("Euro", null, "fx")).toBe("EURUSD");
    expect(resolve("Silver", "XAG", "commodity")).toBe("SILVER");
    expect(resolve("Palantir Technologies", null, "equity")).toBeUndefined();
    expect(resolve("pltr stock", null, "equity")).toBeUndefined();
  });

  it("never substitutes the ticker's asset for a subject that names something else", () => {
    expect(resolve("Palantir Technologies", "NVDA", "equity")).toBeUndefined();
    expect(resolve("whatever", "$pltr", "equity")).toBeUndefined();
    expect(resolve("jensen's company", "NVDA", "equity")).toBeUndefined();
    expect(resolve("NVDA calls", "NVDA", "equity")).toBe("NVDA");
    expect(resolve("NVIDIA Corporation", "NVDA", "equity")).toBe("NVDA");
  });

  it("keeps the curated nicknames", () => {
    expect(resolve("nvidia", "NVDA", "equity")).toBe("NVDA");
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

  it("gives no instrument when the ticker, name or alias path alone is ambiguous, without falling back", () => {
    const listed = (...extra: { symbol: string; name: string | null }[]) => (read: Parameters<typeof belief>) =>
      resolveInstrument(belief(...read), [
        ...catalog.instruments, ...extra.map((instrument) => ({ ...instrument, assetClass: read[2] as "crypto" })),
      ])?.symbol;
    // Constructed: a plain BONK listed beside Phoenix's kBONK, so the ticker hits both, though the name hits only kBONK.
    expect(listed({ symbol: "BONK", name: null })(["Bonk", "BONK", "crypto"])).toBeUndefined();
    // Constructed: a second equity named NVIDIA, so the name path hits two even though the ticker hits one.
    const nvidia = listed({ symbol: "NVDAX", name: "NVIDIA" });
    expect(nvidia(["NVIDIA", "NVDA", "equity"])).toBeUndefined();
    expect(nvidia(["NVIDIA", null, "equity"])).toBeUndefined();
    expect(nvidia(["NVDA calls", "NVDA", "equity"])).toBe("NVDA");
  });

  it("says no_price for a resolved instrument without a recorded mark", () => {
    const reads: Parameters<typeof belief>[] = [["Palantir", "PLTR", "equity"], ["Bonk", "BONK", "crypto"]];
    for (const read of reads) {
      expect(decideOffer(belief(...read), [], catalog, now))
        .toEqual({ kind: "none", reason: "no_price" });
    }
    expect(decideOffer(belief("BP", "BP", "equity"), [], catalog, now))
      .toEqual({ kind: "none", reason: "unknown_subject" });
  });
});

describe("generalised price templates", () => {
  const instrument = (symbol: string) => {
    const found = catalog.instruments.find((candidate) => candidate.symbol === symbol);
    if (!found) throw new Error(`Missing instrument ${symbol}`);
    return found;
  };
  const spyMarket = catalog.events.find(({ marketId }) => marketId === "POLY-7500987");
  const tslaMarket = catalog.events.find(({ eventId }) => eventId === "POLY-1456668");
  const nvdaMarket = catalog.events.find(({ marketId }) => marketId === "POLY-7335898");
  const btcMarket = catalog.events.find(({ marketId }) => marketId === "POLY-7425153");
  if (!spyMarket || !tslaMarket || !nvdaMarket || !btcMarket) throw new Error("Template fixtures are missing");
  // Constructed: the recorded SPY ladder retitled for Palantir, a non-curated instrument with a Phoenix name.
  const pltrMarket = { ...spyMarket, eventTitle: "Palantir Technologies Inc. (PLTR) closes above ___ on December 2?" };

  it("read a non-curated Phoenix instrument by its name, with the (SYMBOL) and corporate suffixes stripped", () => {
    expect(parseEvent({ ...pltrMarket, eventTitle: "Palantir (PLTR) closes above ___ on December 2?" }, instrument("PLTR")))
      .toEqual({ direction: "up", kind: "close_above", strike: "$740" });
    expect(parseEvent({ ...pltrMarket, eventTitle: "Palantir, Inc. closes above ___ on December 2?" }, instrument("PLTR")))
      .toEqual({ direction: "up", kind: "close_above", strike: "$740" });
    // "Technologies" is not a corporate suffix, so the asset part is not Phoenix's "Palantir".
    expect(parseEvent(pltrMarket, instrument("PLTR"))).toBeUndefined();
    expect(parseEvent({ ...pltrMarket, eventTitle: "Palantir (PLTX) closes above ___ on December 2?" }, instrument("PLTR")))
      .toBeUndefined();
  });

  it("never accept a (SYMBOL) alone, another asset's name or the wrong category", () => {
    // Curated RWA aliases (S&P 500 -> SPY) DO match even when Phoenix omits metadata.name.
    expect(spyMarket.eventTitle).toBe("S&P 500 (SPY) closes above ___ on December 2?");
    expect(instrument("SPY").name).toBeNull();
    expect(parseEvent(spyMarket, instrument("SPY"))).toEqual({ direction: "up", kind: "close_above", strike: "$740" });
    // An uncurated instrument with no name never matches by (SYMBOL) alone.
    const uncurated = { symbol: "FAKE", name: null, assetClass: "equity" as const };
    expect(parseEvent({ ...spyMarket, eventTitle: "Some Index (FAKE) closes above ___ on December 2?" }, uncurated)).toBeUndefined();
    const bp = { ...nvdaMarket, eventTitle: "What will BP plc (BP) hit in December 2026?" };
    expect(instrument("BP")).toMatchObject({ name: "Backpack", assetClass: "crypto" });
    expect(parseEvent(bp, instrument("BP"))).toBeUndefined();
    expect(parseEvent({ ...bp, category: "crypto" }, instrument("BP"))).toBeUndefined();
    expect(parseEvent({ ...nvdaMarket, category: "crypto" }, instrument("NVDA"))).toBeUndefined();
    expect(parseEvent({ ...nvdaMarket, category: null }, instrument("NVDA"))).toBeUndefined();
    // The category is trimmed and lowercased first; an empty or unknown one never matches.
    expect(parseEvent({ ...nvdaMarket, category: " crypto" }, instrument("NVDA"))).toBeUndefined();
    expect(parseEvent({ ...btcMarket, category: " Crypto " }, instrument("BTC"))).toMatchObject({ kind: "above" });
    for (const category of ["", " ", "weather"]) {
      expect(parseEvent({ ...nvdaMarket, category }, instrument("NVDA"))).toBeUndefined();
    }
    expect(parseEvent({ ...nvdaMarket, category: " Finance " }, instrument("NVDA"))).toBeDefined();
    expect(parseEvent({ ...btcMarket, category: "economics" }, instrument("BTC"))).toBeUndefined();
    expect(parseEvent(btcMarket, instrument("BTC"))).toMatchObject({ kind: "above" });
  });

  it("still match Tesla, Inc. (TSLA), NVIDIA (NVDA) and Nvidia (NVDA)", () => {
    expect(tslaMarket.eventTitle).toBe("What will Tesla, Inc. (TSLA) hit in December 2026?");
    expect(parseEvent(tslaMarket, instrument("TSLA"))).toBeDefined();
    expect(nvdaMarket.eventTitle).toBe("What will NVIDIA (NVDA) hit in December 2026?");
    expect(parseEvent(nvdaMarket, instrument("NVDA"))).toEqual({ direction: "up", kind: "hit_up", strike: "$176" });
    expect(parseEvent({ ...nvdaMarket, eventTitle: "What will Nvidia (NVDA) hit in December 2026?" }, instrument("NVDA")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$176" });
    // Corporate suffixes are stripped from the Phoenix name too.
    const tesla = { ...instrument("TSLA"), name: "Tesla, Inc." };
    expect(parseEvent({ ...tslaMarket, eventTitle: "What will Tesla (TSLA) hit in December 2026?" }, tesla)).toBeDefined();
    expect(parseEvent(tslaMarket, tesla)).toBeDefined();
  });

  it("offer an unpriced non-curated instrument as a YES-only event basket", () => {
    const book = {
      ...pltrMarket, eventTitle: "Palantir (PLTR) closes above ___ on December 2?",
      yesAsks: [{ price: 480_000n, contractsMicro: 100_000_000n }],
    };
    const decision = decideOffer(
      { ...belief("Palantir", "PLTR", "equity"), horizon: "today" }, [],
      { ...catalog, events: [book] }, now,
    );
    if (decision.kind !== "offer") throw new Error(decision.reason);
    expect(decision.basket.legs).toMatchObject([{
      kind: "event", outcome: "yes", marketId: "POLY-7500987", condition: "close_above",
      description: "PLTR closes above $740 on dec 2",
    }]);
    expect(decision.text.chatLines).toEqual(["yes on pltr. card's below."]);
    expect(decision.text.card.lines.slice(1)).toEqual([
      "bullish PLTR · today · high", "yes 48¢ · PLTR closes above $740 on dec 2", "min $5",
      "at $20: right +$20.16 · flat -$20 · max loss $20",
    ]);
  });
});
