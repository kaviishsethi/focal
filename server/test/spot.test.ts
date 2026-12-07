// Spot legs in the basket engine: a bullish belief on a curated Solana token Phoenix can't trade (or any, on a
// portfolio build) gets a Jupiter spot buy, sized, paid off, faded, requoted and rendered by code alone.
import { describe, expect, it } from "vitest";
import {
  combineThesis, decideOffer, fadeBasket, keepOnly, minimumOf, offerKeys, payoff, renderOffer, requote, resolveSpot, sizeBasket,
  spotLegDescription, tokensFor,
} from "../src/basket/index.ts";
import type { Basket, Catalog, EventLeg, OfferOptions, PriceBelief, SpotLeg, SpotMarket } from "../src/basket/index.ts";
import { cardLeg } from "../src/http/dashboard.ts";
import { GuardPlanError, previewGuards } from "../src/http/guard-preview.ts";
import { SPOT_TOKENS } from "../src/venues/spot.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

const PRICES: Record<string, bigint> = {
  SOL: 72_540_000n, JITOSOL: 88_100_000n, JUP: 412_300n, WBTC: 59_850_000_000n, WETH: 2_990_000_000n, BONK: 21n, WIF: 1_234_500n,
  PYTH: 98_700n, RAY: 1_870_000n, HNT: 2_410_000n,
};
const spots: SpotMarket[] = SPOT_TOKENS.map((token) => ({ ...token, priceMicros: PRICES[token.symbol]! }));
const catalog: Catalog = { ...loadCatalog("explicit"), spots };

const belief: PriceBelief = {
  kind: "price", id: "belief", groupId: "demo", memberId: "sam", messageIds: ["sam-1"], quote: "wif to the moon", subject: "dogwifhat",
  ticker: "WIF", assetClass: "crypto", direction: "up", horizon: "weeks", confidence: "high", tell: null, at: now,
};

function decide(override: Partial<PriceBelief> = {}, prices: Catalog = catalog, options: OfferOptions = {}) {
  return decideOffer({ ...belief, ...override }, [], prices, now, [], options);
}

function offer(override: Partial<PriceBelief> = {}, prices: Catalog = catalog, options: OfferOptions = {}): Basket {
  const decision = decide(override, prices, options);
  if (decision.kind !== "offer") throw new Error(`no offer: ${decision.reason}`);
  return decision.basket;
}

const nvdaCard = () => offer({ id: "nvda", quote: "nvda rips", subject: "NVIDIA", ticker: "NVDA", assetClass: "equity" });
const spotOf = (basket: Basket) => basket.legs.find((leg): leg is SpotLeg => leg.kind === "spot");
const priced = (symbol: string, priceMicros: bigint | null): Catalog => ({
  ...catalog, spots: spots.map((spot) => (spot.symbol === symbol ? { ...spot, priceMicros } : spot)),
});

describe("the spot registry", () => {
  it("holds each curated token's canonical mainnet mint and decimals, once", () => {
    expect(SPOT_TOKENS.map(({ symbol, mint, decimals }) => [symbol, mint, decimals])).toEqual([
      ["SOL", "So11111111111111111111111111111111111111112", 9],
      ["JITOSOL", "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", 9],
      ["JUP", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", 6],
      ["WBTC", "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", 8],
      ["WETH", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", 8],
      ["BONK", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", 5],
      ["WIF", "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", 6],
      ["PYTH", "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", 6],
      ["RAY", "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", 6],
      ["HNT", "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux", 8],
    ]);
    expect(new Set(SPOT_TOKENS.map(({ mint }) => mint)).size).toBe(SPOT_TOKENS.length);
    // Every alias names one token only, so a subject never resolves two ways.
    const aliases = SPOT_TOKENS.flatMap(({ aliases }) => aliases);
    expect(new Set(aliases).size).toBe(aliases.length);
    for (const token of SPOT_TOKENS) expect(token.aliases).toContain(token.symbol.toLowerCase());
  });
});

describe("resolveSpot", () => {
  const resolve = (override: Partial<PriceBelief>) => resolveSpot({ ...belief, ...override }, spots)?.symbol;

  it.each([
    ["Solana", null, "SOL"], ["Jito", null, "JITOSOL"], ["Jupiter", null, "JUP"], ["Bitcoin", null, "WBTC"], ["Ethereum", null, "WETH"],
    ["Bonk", null, "BONK"], ["dogwifhat", null, "WIF"], ["Pyth", null, "PYTH"], ["Raydium", null, "RAY"], ["Helium", null, "HNT"],
    ["$WIF", "WIF", "WIF"], ["dogwifhat", "WIF", "WIF"], ["jitosol", "JITOSOL", "JITOSOL"],
  ])("resolves %s (ticker %s) to %s", (subject, ticker, symbol) => {
    expect(resolve({ subject, ticker })).toBe(symbol);
  });

  it.each([
    ["a ticker the subject doesn't name", { subject: "the dog coin", ticker: "WIF" }],
    ["a ticker and subject that disagree", { subject: "dogwifhat", ticker: "BONK" }],
    ["a token off the list", { subject: "Fartcoin", ticker: "FARTCOIN" }],
    ["an equity", { subject: "Bonk", ticker: null, assetClass: "equity" as const }],
    ["an unknown class", { subject: "Bonk", ticker: null, assetClass: "other" as const }],
  ])("resolves nothing for %s", (_name, override) => {
    expect(resolve(override)).toBeUndefined();
  });
});

describe("decideOffer with spot", () => {
  it("offers a bullish token Phoenix doesn't list as one spot buy at $1, priced by code", () => {
    const basket = offer();
    expect(basket.instrument).toEqual({ symbol: "WIF", name: "dogwifhat", assetClass: "crypto" });
    expect(basket.legs).toEqual([{
      kind: "spot", symbol: "WIF", name: "dogwifhat", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6, side: "buy",
      usdcMicros: 1_000_000n, entryPriceMicros: 1_234_500n, estimatedTokensAtomic: 1_000_000n * 1_000_000n / 1_234_500n,
      reason: "gains if wif goes up",
    }]);
    expect(offerKeys(basket)).toEqual([{ kind: "price", symbol: "WIF", direction: "up" }]);
  });

  it("renders the spot leg on the card and in the chat line", () => {
    const text = renderOffer(offer());
    expect(text.chatLines).toEqual(["buy wif spot. card's below. call?"]);
    expect(text.card.lines).toEqual([
      "wif to the moon",
      "bullish WIF · a few weeks · high",
      "buy WIF spot (Jupiter) · $1.23",
      "min $1",
      "at $20: right +$2 · flat $0 · max loss $20",
    ]);
    expect(text.card.drop).toBeUndefined();
    expect(spotLegDescription({ symbol: "SOL" })).toBe("buy SOL spot (Jupiter)");
  });

  it("never offers a spot buy on a bearish belief", () => {
    expect(decide({ direction: "down" })).toEqual({ kind: "none", reason: "unknown_subject" });
  });

  it("keeps Phoenix's perp for a token it trades, unless the build prefers spot", () => {
    const sol = { subject: "Solana", ticker: "SOL" };
    expect(offer(sol).legs.map((leg) => leg.kind)).toEqual(expect.arrayContaining(["perp"]));
    expect(offer(sol).legs.some((leg) => leg.kind === "spot")).toBe(false);
    const preferred = offer(sol, catalog, { preferSpot: true });
    expect(preferred.legs.some((leg) => leg.kind === "perp")).toBe(false);
    expect(spotOf(preferred)).toMatchObject({ symbol: "SOL", mint: "So11111111111111111111111111111111111111112", entryPriceMicros: 72_540_000n });
    // The instrument stays Phoenix's: the same asset, so its offer key matches a perp offer's.
    expect(preferred.instrument?.symbol).toBe("SOL");
  });

  it("buys spot where Phoenix lists the asset but can't quote it (kBONK has no mark)", () => {
    const basket = offer({ subject: "Bonk", ticker: "BONK" });
    expect(basket.instrument?.symbol).toBe("kBONK");
    expect(spotOf(basket)).toMatchObject({ symbol: "BONK", entryPriceMicros: 21n, estimatedTokensAtomic: 1_000_000n * 100_000n / 21n });
  });

  it("never pairs a spot token with a different asset Phoenix resolved: jito is JTO, not JitoSOL", () => {
    const decision = decide({ subject: "Jito", ticker: null });
    expect(decision.kind === "offer" && decision.basket.legs.some((leg) => leg.kind === "spot")).toBe(false);
    expect(spotOf(offer({ subject: "JitoSOL", ticker: "JITOSOL" }))?.symbol).toBe("JITOSOL");
  });

  it("leaves an unpriced token out, and a catalog without spot venue offers what it always did", () => {
    expect(decide({}, priced("WIF", null))).toEqual({ kind: "none", reason: "no_price" });
    expect(decide({}, priced("WIF", 0n))).toEqual({ kind: "none", reason: "no_price" });
    const { spots: _spots, ...withoutSpots } = catalog;
    expect(decide({}, withoutSpots)).toEqual({ kind: "none", reason: "unknown_subject" });
  });

  it("refuses a repeat on the token the way it refuses one on a perp", () => {
    const history = [{ keys: offerKeys(offer()), offeredAt: now - 1_000, status: "called" as const }];
    expect(decideOffer(belief, history, catalog, now)).toEqual({ kind: "none", reason: "repeat" });
  });
});

describe("sizing a spot leg", () => {
  it("spends exactly its share, its tokens at the quoted price rounded down", () => {
    const basket = offer();
    expect(minimumOf(basket)).toBe(1_000_000n);
    const sized = sizeBasket(basket, 20_000_000n);
    if (sized.kind !== "sized") throw new Error("expected sized");
    expect(sized.spentMicros).toBe(20_000_000n);
    expect(spotOf(sized.basket)).toMatchObject({ usdcMicros: 20_000_000n, estimatedTokensAtomic: tokensFor(20_000_000n, 1_234_500n, 6) });
    expect(sizeBasket(basket, 999_999n)).toEqual({ kind: "below_minimum", minimumMicros: 1_000_000n });
  });

  it("never spends past the called amount, cents left over", () => {
    for (const amount of [1_000_000n, 1_009_999n, 7_777_777n, 123_456_789n]) {
      const sized = sizeBasket(offer(), amount);
      if (sized.kind !== "sized") throw new Error("expected sized");
      expect(sized.spentMicros).toBeLessThanOrEqual(amount);
      expect(sized.spentMicros % 10_000n).toBe(0n);
      expect(amount - sized.spentMicros).toBeLessThan(10_000n);
    }
  });

  it("pairs a spot buy with an event kicker the way a perp pairs: a quarter, or the event's $5 minimum", () => {
    // The $5 kicker and the $1 spot minimum.
    const event = nvdaCard().legs.find((leg): leg is EventLeg => leg.kind === "event")!;
    const basket: Basket = { ...offer(), legs: [...offer().legs, event] };
    expect(minimumOf(basket)).toBe(6_000_000n);
    const at40 = sizeBasket(basket, 40_000_000n);
    if (at40.kind !== "sized") throw new Error("expected sized");
    expect(at40.basket.legs.map((leg) => (leg.kind === "spot" ? leg.usdcMicros : leg.kind === "event" ? leg.deposit : 0n))).toEqual([30_000_000n, 10_000_000n]);
    const at8 = sizeBasket(basket, 8_000_000n);
    if (at8.kind !== "sized") throw new Error("expected sized");
    expect(spotOf(at8.basket)?.usdcMicros).toBe(3_000_000n);
    expect(renderOffer(basket).card.drop).toBe("event");
    expect(keepOnly(basket, "perp")?.legs.map((leg) => leg.kind)).toEqual(["spot"]);
    expect(keepOnly(basket, "event")?.legs.map((leg) => leg.kind)).toEqual(["event"]);
  });
});

describe("a spot leg's payoff", () => {
  it("is exactly linear in the token, and loses at most what went in", () => {
    const sized = sizeBasket(offer(), 20_000_000n);
    if (sized.kind !== "sized") throw new Error("expected sized");
    const result = payoff(sized.basket);
    expect(result.totalCostMicros).toBe(20_000_000n);
    expect(result.maxLossMicros).toBe(20_000_000n);
    expect(result.scenarios.map(({ kind, pnlMicros, returnPct, summary }) => [kind, pnlMicros, returnPct, summary])).toEqual([
      ["against", -2_000_000n, -10, "wif down 10%"],
      ["flat", 0n, 0, "wif flat"],
      ["thesis_hits", 2_000_000n, 10, "wif up 10%"],
    ]);
    if (result.curve.kind !== "moves") throw new Error("expected moves");
    for (const { movePct, pnlMicros } of result.curve.points) expect(pnlMicros).toBe(20_000_000n * BigInt(movePct) / 100n);
  });
});

describe("fading a spot leg", () => {
  it("shorts the same asset's Phoenix perp, one lot at the fresh mark", () => {
    const basket = offer({ subject: "Solana", ticker: "SOL" }, catalog, { preferSpot: true });
    const faded = fadeBasket(basket, catalog, now);
    if (faded.kind !== "basket") throw new Error(`no fade: ${faded.reason}`);
    const perp = faded.basket.legs.find((leg) => leg.kind === "perp");
    expect(perp).toMatchObject({ kind: "perp", symbol: "SOL", side: "short", mark: 72_540_000n });
    expect(faded.basket.legs.some((leg) => leg.kind === "spot")).toBe(false);
    expect(faded.basket.belief).toMatchObject({ direction: "down" });
  });

  it("has no other side for a token with no shortable perp", () => {
    expect(fadeBasket(offer(), catalog, now)).toEqual({ kind: "none", reason: "market_closed" });
    expect(fadeBasket(offer({ subject: "Bonk", ticker: "BONK" }), catalog, now)).toEqual({ kind: "none", reason: "market_closed" });
    // A thesis part left with no legs means no fade of the whole card.
    const gold = offer({ id: "gold", subject: "Gold", ticker: "GOLD", assetClass: "commodity" });
    expect(fadeBasket(gold, catalog, now).kind).toBe("basket");
    const thesis = combineThesis([gold, offer()])!;
    expect(fadeBasket(thesis, catalog, now)).toEqual({ kind: "none", reason: "market_closed" });
  });
});

describe("requoting a spot leg", () => {
  it("reprices the same mint at the fresh price", () => {
    const repriced = requote(offer(), priced("WIF", 1_300_000n), now);
    if (repriced.kind !== "basket") throw new Error(`no requote: ${repriced.reason}`);
    expect(spotOf(repriced.basket)).toMatchObject({ entryPriceMicros: 1_300_000n, usdcMicros: 1_000_000n });
  });

  it("stops when the token has no fresh price or isn't the same token", () => {
    expect(requote(offer(), priced("WIF", null), now)).toEqual({ kind: "none", reason: "market_closed" });
    const moved: Catalog = { ...catalog, spots: spots.map((spot) => (spot.symbol === "WIF" ? { ...spot, mint: "So11111111111111111111111111111111111111112" } : spot)) };
    expect(requote(offer(), moved, now)).toEqual({ kind: "none", reason: "market_closed" });
    expect(requote(offer(), { ...catalog, spots: undefined }, now)).toEqual({ kind: "none", reason: "market_closed" });
    expect(requote(offer(), { ...catalog, asOf: now - 120_000 }, now)).toEqual({ kind: "none", reason: "stale_prices" });
  });
});

describe("a thesis with a spot part", () => {
  it("joins a spot part beside a perp part, each an equal share", () => {
    const thesis = combineThesis([nvdaCard(), offer({ id: "wif" })])!;
    expect(thesis.also?.map(({ belief: b }) => b.id)).toEqual(["wif"]);
    const spot = spotOf(thesis)!;
    expect(spot.beliefId).toBe("wif");
    const sized = sizeBasket(thesis, 40_000_000n);
    if (sized.kind !== "sized") throw new Error("expected sized");
    expect(spotOf(sized.basket)?.usdcMicros).toBe(20_000_000n);
    expect(renderOffer(thesis).chatLines[0]).toMatch(/and buy wif spot\. card's below\. call\?$/);
  });

  it("keeps a second part on the same token out", () => {
    const solPerp = offer({ subject: "Solana", ticker: "SOL" });
    const solSpot = offer({ id: "sol-spot", subject: "Solana", ticker: "SOL" }, catalog, { preferSpot: true });
    expect(combineThesis([solPerp, solSpot])).toBe(solPerp);
  });
});

describe("the web's view of a spot leg", () => {
  it("shows the card's spot leg as a buy that loses at most what's in", () => {
    expect(cardLeg(offer().legs[0]!)).toEqual({
      kind: "spot", label: "buy wif", symbol: "WIF", side: "buy", reason: "gains as wif rises. bought spot, so the most it loses is what's in.",
    });
  });

  it("previews a spot call against the guards: inside the amount, only Jupiter's swap and the token account program", () => {
    const preview = previewGuards(offer(), { side: "call", amountMicros: 20_000_000n }, catalog, now);
    expect(preview).toMatchObject({ allowed: true, refusalReason: null, spendUsd: 20, remainderUsd: 0, maxLossUsd: 20 });
    expect(preview.legs).toEqual([{
      kind: "spot", venue: "jupiter_spot", label: "buy wif", symbol: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
      spendUsd: 20, priceUsd: 1.2345, estimatedTokens: Number(tokensFor(20_000_000n, 1_234_500n, 6)) / 1e6,
    }]);
    expect(preview.checks.find(({ label }) => label === "only allowed programs")).toMatchObject({ passed: true });
    expect(() => previewGuards(offer(), { side: "fade", amountMicros: 20_000_000n }, catalog, now)).toThrow(GuardPlanError);
  });
});
