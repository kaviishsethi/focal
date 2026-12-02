import { describe, expect, it } from "vitest";
import { config, decideOffer, dropLeg, renderOffer, requote, retrieveMarkets } from "../src/basket/index.ts";
import type {
  Ask, Catalog, EventBelief, EventMarket, MarketRelation, Member, OfferDecision, PastOffer,
} from "../src/basket/index.ts";
import { words } from "../src/basket/claims.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

const hour = 3_600_000;
const day = 24 * hour;
const recorded = loadCatalog("recorded");
const member: Member = { id: "sam", name: "Sam" };
const depth = (price: bigint): Ask[] => [{ price, contractsMicro: 100_000_000n }];

function market(marketId: string): EventMarket {
  const found = recorded.events.find((candidate) => candidate.marketId === marketId);
  if (!found) throw new Error(`Missing fixture ${marketId}`);
  return found;
}

// Recorded November unemployment quotes, with explicit depth at the quoted prices on both sides.
const withBook = (marketId: string): EventMarket => {
  const quoted = market(marketId);
  return { ...quoted, yesAsks: depth(quoted.buyYesPriceUsd ?? 0n), noAsks: depth(quoted.buyNoPriceUsd ?? 0n) };
};
const unemployment = ["POLY-6937481", "POLY-6937485", "POLY-6937478", "POLY-6937474"].map(withBook);
const catalog: Catalog = { ...recorded, events: unemployment };
const claim: EventBelief = {
  kind: "event", id: "claim", groupId: "g", memberId: member.id, messageIds: ["1"],
  quote: "unemployment is not hitting 4.2% on friday", claim: "The November unemployment rate comes in at 4.2%",
  stance: "no", topics: ["unemployment", "November", "4.2%"], horizon: "week", confidence: "high", tell: null, at: now,
};
const exact = (marketId: string, relation: MarketRelation["relation"] = "yes_if_true"): MarketRelation =>
  ({ marketId, relation });

function decide(
  override: Partial<EventBelief> = {}, relations = [exact("POLY-6937485")], prices = catalog, history: PastOffer[] = [],
) {
  return decideOffer({ ...claim, ...override }, member, history, prices, now, relations);
}

function offered(result: OfferDecision) {
  if (result.kind !== "offer") throw new Error(`Expected an offer, got ${result.reason}`);
  return result;
}

describe("retrieval", () => {
  it("scores lowercase word overlap without punctuation, stopwords or plural s", () => {
    expect([...words("Will the Fed's rate CUTS hit 4.2%?")]).toEqual(["fed", "rate", "cut", "hit", "4", "2"]);
    const ranked = retrieveMarkets(claim, recorded.events, now).map(({ marketId, title }) => `${marketId} ${title}`);
    expect(ranked[0]).toBe("POLY-6937485 4.2%");
    expect(ranked).toHaveLength(config.retrieval.candidates);
  });

  it("returns open markets only, and nothing when no word overlaps", () => {
    const closed = { ...unemployment[1]!, status: "closed" };
    expect(retrieveMarkets(claim, [closed], now)).toEqual([]);
    expect(retrieveMarkets(claim, [{ ...closed, status: "open", closesAt: now }], now)).toEqual([]);
    expect(retrieveMarkets({ ...claim, claim: "The Chiefs win the Super Bowl", topics: ["Chiefs"] }, recorded.events, now))
      .toEqual([]);
    expect(decide({ claim: "The Chiefs win the Super Bowl", topics: ["Chiefs"] }))
      .toEqual({ kind: "none", reason: "no_market" });
  });
});

describe("deciding an event leg", () => {
  it("buys NO for a won't-happen stance on a YES-if-true market, priced and filled from NO asks", () => {
    const { basket, text } = offered(decide());
    expect(basket).toMatchObject({ instrument: null, budget: 10_000_000n, maxLoss: 5_000_000n });
    expect(basket.legs).toMatchObject([{
      kind: "event", condition: null, strike: null, marketId: "POLY-6937485", outcome: "no", deposit: 5_000_000n,
      averagePrice: 740_000n, estimatedContractsMicro: 6_622_709n, estimatedPayout: 6_622_709n,
      description: "November Unemployment Rate — 4.2%", reason: "pays about $6.62 if no by dec 4",
    }]);
    expect(text).toEqual({
      chatLines: ["$5 on no. card's below. call?"],
      card: {
        lines: [claim.quote, "says it won't · this week · high", "no · November Unemployment Rate — 4.2% · $5", "max loss $5"],
        buttonLabel: "Call",
      },
    });
    expect(offered(decide({ stance: "yes" })).basket.legs[0]).toMatchObject({ outcome: "yes", averagePrice: 280_000n });
    expect(offered(decide({ stance: "yes" }, [exact("POLY-6937485", "no_if_true")])).basket.legs[0])
      .toMatchObject({ outcome: "no" });
    expect(offered(decide({}, [exact("POLY-6937485", "no_if_true")])).basket.legs[0]).toMatchObject({ outcome: "yes" });
  });

  it("uses only exact relations on candidates, read once", () => {
    for (const relation of ["partial", "unrelated"] as const) {
      expect(decide({}, [exact("POLY-6937485", relation)])).toEqual({ kind: "none", reason: "no_market" });
    }
    const outsider = { ...unemployment[1]!, marketId: "elsewhere", eventTitle: "Chiefs win", title: "Yes" };
    expect(decide({}, [exact("elsewhere")], { ...catalog, events: [...unemployment, outsider] }))
      .toEqual({ kind: "none", reason: "no_market" });
    expect(decide({}, [exact("POLY-6937485"), exact("POLY-6937485", "partial")]))
      .toEqual({ kind: "none", reason: "no_market" });
    // Two exact readings in one event are mutually exclusive outcomes, so neither is trusted.
    expect(decide({}, [exact("POLY-6937485"), exact("POLY-6937481")])).toEqual({ kind: "none", reason: "no_market" });
  });

  it("keeps markets closing inside the horizon window, with unspecified reaching 190 days", () => {
    const closesIn = (ms: number) => ({ ...catalog, events: [{ ...unemployment[1]!, closesAt: now + ms }] });
    expect(decide({ horizon: "weeks" })).toEqual({ kind: "none", reason: "no_market" });
    expect(decide({}, undefined, closesIn(8 * day)).kind).toBe("offer");
    expect(decide({}, undefined, closesIn(8 * day + 1))).toEqual({ kind: "none", reason: "no_market" });
    const { min, max } = config.claimUnspecified;
    expect(decide({ horizon: "unspecified" }, undefined, closesIn(min))).toEqual({ kind: "none", reason: "no_market" });
    expect(decide({ horizon: "unspecified" }, undefined, closesIn(min + 1)).kind).toBe("offer");
    expect(decide({ horizon: "unspecified" }, undefined, closesIn(max)).kind).toBe("offer");
    expect(decide({ horizon: "unspecified" }, undefined, closesIn(max + 1))).toEqual({ kind: "none", reason: "no_market" });
  });

  it("applies the band, spread and fill checks to the NO side", () => {
    const base = unemployment[1]!;
    const withMarket = (changes: Partial<EventMarket>) => decide({}, undefined, { ...catalog, events: [{ ...base, ...changes }] });
    for (const changes of [
      { buyNoPriceUsd: 850_001n, noAsks: depth(850_001n) }, { buyNoPriceUsd: 149_999n, noAsks: depth(149_999n) },
      { sellNoPriceUsd: 639_999n }, { sellNoPriceUsd: null }, { noAsks: [] }, { noAsks: depth(900_000n) },
      { noAsks: [{ price: 740_000n, contractsMicro: 1_000_000n }, { price: 790_001n, contractsMicro: 100_000_000n }] },
    ]) {
      expect(withMarket(changes)).toEqual({ kind: "none", reason: "no_market" });
    }
    expect(withMarket({ sellNoPriceUsd: 640_000n }).kind).toBe("offer");
    // A YES-side problem does not touch a NO leg.
    expect(withMarket({ buyYesPriceUsd: 0n, yesAsks: [] }).kind).toBe("offer");
  });

  it("picks the side price closest to 0.50, then the later close, then volume, then marketId", () => {
    const leg = (events: EventMarket[], relations: MarketRelation[]) =>
      offered(decide({ stance: "yes" }, relations, { ...catalog, events })).basket.legs[0];
    const twin = (marketId: string, eventId: string, changes: Partial<EventMarket> = {}) =>
      ({ ...unemployment[0]!, marketId, eventId, ...changes });
    const near = twin("near", "e1", { buyYesPriceUsd: 460_000n, sellYesPriceUsd: 450_000n, yesAsks: depth(460_000n) });
    const far = twin("far", "e2");
    expect(leg([far, near], [exact("far"), exact("near")])).toMatchObject({ marketId: "near" });
    const later = twin("later", "e3", { closesAt: far.closesAt + 1 });
    expect(leg([far, later], [exact("far"), exact("later")])).toMatchObject({ marketId: "later" });
    const busy = twin("busy", "e4", { volume: 10 });
    expect(leg([far, busy], [exact("far"), exact("busy")])).toMatchObject({ marketId: "busy" });
    expect(leg([twin("b", "e5"), twin("a", "e6")], [exact("b"), exact("a")])).toMatchObject({ marketId: "a" });
  });
});

describe("event baskets", () => {
  it("are one $5 leg when the budget allows it, and too_small otherwise", () => {
    expect(offered(decide({ confidence: "medium" })).basket).toMatchObject({ budget: 5_000_000n, maxLoss: 5_000_000n });
    expect(decide({ confidence: "low" })).toEqual({ kind: "none", reason: "too_small" });
    expect(decide({ confidence: "medium", tell: "idk" })).toEqual({ kind: "none", reason: "too_small" });
    const hedged = offered(decide({ tell: "NFA!" }));
    expect(hedged.basket.budget).toBe(5_000_000n);
    expect(hedged.text.chatLines).toEqual(["'nfa' is a tell. half size.", "$5 on no. card's below. call?"]);
    expect(offered(decide({ horizon: "unspecified" })).text.card.lines[1]).toBe("says it won't · high");
  });

  it("drops the market title from the card when it repeats the event title", () => {
    const single = { ...unemployment[1]!, title: "november unemployment rate?" };
    expect(offered(decide({}, undefined, { ...catalog, events: [single] })).text.card.lines[2])
      .toBe("no · November Unemployment Rate · $5");
  });

  it("apply the daily cap, stale prices and repeats keyed on member, event and stance", () => {
    const past = (changes: Partial<PastOffer>): PastOffer => ({
      kind: "event", eventId: "POLY-1357780", stance: "no", status: "ignored", offeredAt: now - 30 * day, ...changes,
    } as PastOffer);
    for (const status of ["open", "called", "ignored"] as const) {
      expect(decide({}, undefined, catalog, [past({ status })])).toEqual({ kind: "none", reason: "repeat" });
    }
    expect(decide({}, undefined, catalog, [past({ stance: "yes", status: "called" })]).kind).toBe("offer");
    expect(decide({}, undefined, catalog, [past({ eventId: "POLY-1" })]).kind).toBe("offer");
    const nvda: PastOffer = { kind: "price", symbol: "NVDA", direction: "up", status: "open", offeredAt: now - hour };
    expect(decide({}, undefined, catalog, [nvda, nvda, nvda])).toEqual({ kind: "none", reason: "daily_cap" });
    expect(decide({}, undefined, { ...catalog, asOf: now - 60_001 })).toEqual({ kind: "none", reason: "stale_prices" });
  });

  it("re-quote a NO leg on Call and refuse to drop it", () => {
    const { basket } = offered(decide());
    const moved = (changes: Partial<EventMarket>) =>
      requote(basket, { ...catalog, events: [{ ...unemployment[1]!, ...changes }] }, now + 1_000);
    const repriced = moved({ buyNoPriceUsd: 760_000n, noAsks: depth(760_000n) });
    if (repriced.kind !== "basket") throw new Error(repriced.reason);
    expect(repriced.basket.legs).toMatchObject([{ outcome: "no", averagePrice: 760_000n }]);
    expect(repriced.basket.maxLoss).toBeLessThanOrEqual(repriced.basket.budget);
    expect(renderOffer(repriced.basket).chatLines).toEqual(["$5 on no. card's below. call?"]);
    expect(moved({ buyNoPriceUsd: 860_000n })).toEqual({ kind: "none", reason: "price_moved" });
    expect(moved({ noAsks: [] })).toEqual({ kind: "none", reason: "price_moved" });
    expect(moved({ status: "closed" })).toEqual({ kind: "none", reason: "market_closed" });
    expect(requote(basket, catalog, now + day + 1)).toEqual({ kind: "none", reason: "expired" });
    expect(() => dropLeg(basket, 0)).toThrow("Cannot drop the last leg");
  });

  it("keep the max-loss invariant across seeded NO quotes, depth and budgets", () => {
    let state = 7;
    const random = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0);
    let offers = 0;
    for (let trial = 0; trial < 600; trial++) {
      const ask = 100_000n + BigInt(random() % 800_000);
      const contractsMicro = BigInt(random() % 30_000_000);
      const maxLossMicro = BigInt(random() % 30_000_000);
      const confidence = (["high", "medium", "low"] as const)[random() % 3]!;
      const tell = (random() >>> 16) % 2 ? "idk" : null;
      const quoted = {
        ...unemployment[1]!, buyNoPriceUsd: ask, sellNoPriceUsd: ask - BigInt(random() % 120_000),
        noAsks: [{ price: ask, contractsMicro }, { price: ask + BigInt(random() % 80_000), contractsMicro: 50_000_000n }],
      };
      const result = decideOffer(
        { ...claim, confidence, tell }, { ...member, maxLossMicro }, [], { ...catalog, events: [quoted] }, now,
        [exact(quoted.marketId)],
      );
      const factor = confidence === "high" ? 1n : confidence === "medium" ? 2n : 4n;
      const budget = maxLossMicro / (factor * (tell === null ? 1n : 2n)) / 10_000n * 10_000n;
      if (result.kind === "none") {
        expect(result.reason === "too_small" ? budget < config.event.deposit : result.reason === "no_market").toBe(true);
        continue;
      }
      offers += 1;
      const { basket } = result;
      expect(basket.budget).toBe(budget);
      expect(basket.budget).toBeLessThanOrEqual(maxLossMicro);
      expect(basket.legs).toHaveLength(1);
      expect(basket.legs[0]).toMatchObject({ kind: "event", outcome: "no", deposit: config.event.deposit });
      expect(basket.maxLoss).toBe(config.event.deposit);
      expect(basket.maxLoss).toBeLessThanOrEqual(basket.budget);
    }
    expect(offers).toBeGreaterThan(20);
  });
});
