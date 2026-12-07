import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  config, decideOffer, keepOnly, offerKeys, parseJupiterMarkets, renderOffer, requote, retrieveMarkets,
} from "../src/basket/index.ts";
import type {
  Ask, Catalog, EventBelief, EventMarket, MarketRelation, OfferDecision, Outcome, PastOffer,
} from "../src/basket/index.ts";
import { words } from "../src/basket/claims.ts";
import { quoteClaim } from "../src/basket/event.ts";
import { renderClaimDescription } from "../src/basket/render.ts";
import { cardLeg } from "../src/http/dashboard.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

const hour = 3_600_000;
const day = 24 * hour;
const recorded = loadCatalog("recorded");
const hashRules = (primary: string | null, secondary: string | null) =>
  createHash("sha256").update(JSON.stringify([primary, secondary])).digest("hex");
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
  kind: "event", id: "claim", groupId: "g", memberId: "sam", messageIds: ["1"],
  quote: "unemployment is not hitting 4.2% on friday", claim: "The November unemployment rate comes in at 4.2%",
  stance: "no", topics: ["unemployment", "November", "4.2%"], horizon: "week", confidence: "high", tell: null, at: now,
};
const exact = (marketId: string, relation: MarketRelation["relation"] = "yes_if_true"): MarketRelation =>
  ({ marketId, relation });

// The given relations, with every other candidate read as partial, so the reading is complete.
function decide(
  override: Partial<EventBelief> = {}, relations = [exact("POLY-6937485")], prices = catalog, history: PastOffer[] = [],
) {
  const belief = { ...claim, ...override };
  const given = new Set(relations.map(({ marketId }) => marketId));
  const rest = retrieveMarkets(belief, prices.events, now).filter(({ marketId }) => !given.has(marketId))
    .map(({ marketId }) => exact(marketId, "partial"));
  return decideOffer(belief, history, prices, now, [...relations, ...rest]);
}

// An independent re-walk of the book: the leg's contracts taken cheapest first, each level one fill whose fee is
// ceil_to_cent(0.07 x contracts x p x (1 - p)). Returns cost plus fees in micro-USD.
function costWithFees(asks: readonly Ask[], contractsMicro: bigint): bigint {
  let left = contractsMicro;
  let total = 0n;
  for (const { price, contractsMicro: available } of [...asks].sort((a, b) => Number(a.price - b.price))) {
    const whole = available / 10_000n * 10_000n;
    const take = left < whole ? left : whole;
    if (take === 0n) continue;
    total += (price * take + 999_999n) / 1_000_000n;
    total += (7n * take * price * (1_000_000n - price) + 10n ** 18n - 1n) / 10n ** 18n * 10_000n;
    left -= take;
  }
  expect(left).toBe(0n);
  return total;
}

function offered(result: OfferDecision) {
  if (result.kind !== "offer") throw new Error(`Expected an offer, got ${result.reason}`);
  return result;
}

describe("retrieval", () => {
  it("scores lowercase word overlap without punctuation, stopwords or plural s", () => {
    expect([...words("Will the Fed's rate CUTS hit 4.2%?")]).toEqual(["fed", "rate", "cut", "hit", "4.2"]);
    expect([...words("4.4% in 2026.")]).toEqual(["4.4", "2026"]);
    const ranked = retrieveMarkets(claim, recorded.events, now).map(({ marketId, title }) => `${marketId} ${title}`);
    expect(ranked[0]).toBe("POLY-6937485 4.2%");
    expect(ranked).toHaveLength(config.retrieval.candidates);
  });

  it("lets one event fill at most 4 of the 12 candidate slots", () => {
    const fed: EventBelief = {
      ...claim, claim: "The Fed cuts rates at its December 2026 meeting", stance: "yes",
      topics: ["Fed", "rate cut", "December"], horizon: "weeks",
    };
    const candidates = retrieveMarkets(fed, recorded.events, now);
    expect(candidates).toHaveLength(config.retrieval.candidates);
    expect(candidates.map(({ eventTitle }) => eventTitle)).toContain("Fed Decision in December?");
    const perEvent = new Map<string, number>();
    for (const { eventId } of candidates) perEvent.set(eventId, (perEvent.get(eventId) ?? 0) + 1);
    expect(Math.max(...perEvent.values())).toBe(config.retrieval.perEvent);
  });

  it("surfaces Fed decision no-change markets for \"holds rates\" claims and accepts named-month horizons past 45 days", () => {
    const decHold: EventMarket = {
      ...unemployment[1]!,
      marketId: "POLY-FED-DEC-HOLD",
      eventId: "fed-dec-2026",
      eventTitle: "Fed Decision in December?",
      title: "No change",
      rulesPrimary: "The FED interest rates are defined in this market by the upper bound of the target federal funds range.",
      volume: 30_000_000,
    };
    const rateCutNoise = Array.from({ length: 12 }, (_, index) => ({
      ...unemployment[1]!,
      marketId: `POLY-CUT-${index}`,
      eventId: `fed-cut-${Math.floor(index / 4)}`,
      eventTitle: `Fed rate cut by meeting ${index}?`,
      title: `Meeting ${index}`,
      rulesPrimary: "Resolves yes if the Fed cuts rates.",
      volume: 100_000 - index,
    }));
    const holdClaim: EventBelief = {
      ...claim,
      claim: "The Fed holds rates at its next meeting",
      stance: "yes",
      topics: ["Fed", "interest rates", "next meeting"],
      horizon: "unspecified",
    };
    const retrieved = retrieveMarkets(holdClaim, [...rateCutNoise, decHold], now);
    expect(retrieved.map((m) => m.marketId)).toContain("POLY-FED-DEC-HOLD");

    const janHold: EventBelief = {
      ...holdClaim,
      claim: "The Fed holds rates in January",
      quote: "fed holds rates in january",
      horizon: "weeks",
    };
    const fiftyTwoDaysLater = { ...catalog, events: [{ ...unemployment[1]!, closesAt: now + 52 * day }] };
    expect(decide(janHold, undefined, fiftyTwoDaysLater).kind).toBe("offer");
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
    expect(basket).toMatchObject({ instrument: null });
    expect(basket.legs).toMatchObject([{
      kind: "event", condition: null, strike: null, marketId: "POLY-6937485", outcome: "no", deposit: 5_000_000n,
      averagePrice: 740_000n, estimatedContractsMicro: 6_630_000n, estimatedPayout: 6_630_000n,
      description: "November Unemployment Rate — 4.2%", reason: "pays about $6.63 if no by dec 4",
    }]);
    expect(text).toEqual({
      chatLines: ["no on this one. card's below."],
      card: {
        lines: [
          claim.quote, "says it won't · this week · high", "no 74¢ · November Unemployment Rate — 4.2%", "min $5",
          // A won't-happen claim pays when nothing happens: flat is right.
          "at $20: right +$6.52 · flat +$6.52 · max loss $20",
        ],
        amountMicros: 20_000_000n,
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

  it("fails closed on an incomplete reading or an exact sibling read twice", () => {
    const read = (relations: MarketRelation[]) => decideOffer(claim, [], catalog, now, relations);
    const partials = unemployment.slice(2).map(({ marketId }) => exact(marketId, "partial"));
    expect(read([exact("POLY-6937485"), exact("POLY-6937481", "partial"), ...partials]).kind).toBe("offer");
    // An omitted sibling.
    expect(read([exact("POLY-6937485"), ...partials])).toEqual({ kind: "none", reason: "no_market" });
    // Two exact siblings, one of them also read as partial.
    expect(read([exact("POLY-6937485"), exact("POLY-6937481"), exact("POLY-6937481", "partial"), ...partials]))
      .toEqual({ kind: "none", reason: "no_market" });
    // A relation for a market that was not a candidate.
    expect(read([exact("POLY-6937485"), exact("POLY-6937481", "unrelated"), ...partials, exact("other", "unrelated")]))
      .toEqual({ kind: "none", reason: "no_market" });
  });

  it("drops every catalog row whose marketId is listed twice, logging ids only", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const row = (marketId: string, title: string) => ({
      marketId, title, status: "open", closeTime: (now + 3 * day) / 1_000,
      pricing: { buyYesPriceUsd: 280_000, sellYesPriceUsd: 270_000, buyNoPriceUsd: 740_000, sellNoPriceUsd: 720_000 },
    });
    const events = { data: [
      { eventId: "e1", category: "economics", metadata: { title: "November Unemployment Rate" },
        markets: [row("POLY-6937485", "4.2%"), row("POLY-6937481", "4.1%")] },
      { eventId: "e2", category: "economics", metadata: { title: "December Unemployment Rate" },
        markets: [row("POLY-6937485", "3.9%")] },
    ] };
    expect(parseJupiterMarkets(events, new Map()).map(({ marketId }) => marketId)).toEqual(["POLY-6937481"]);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith("jupiter market dropped: duplicate marketId", { marketId: "POLY-6937485" });
    warn.mockRestore();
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

  it("reaches multi-year markets for a months claim or one naming a later year, and keeps 190 days otherwise", () => {
    const closesIn = (ms: number) => ({ ...catalog, events: [{ ...unemployment[1]!, closesAt: now + ms }] });
    const later = closesIn(394 * day);
    const dated = { horizon: "unspecified", claim: "Anthropic announces bankruptcy by end of 2027" } as const;
    expect(decide(dated, undefined, later).kind).toBe("offer");
    expect(decide({ horizon: "unspecified" }, undefined, later)).toEqual({ kind: "none", reason: "no_market" });
    expect(decide({ horizon: "months" }, undefined, later).kind).toBe("offer");
    expect(decide({ horizon: "months" }, undefined, closesIn(config.claimLongDatedMax)).kind).toBe("offer");
    expect(decide({ horizon: "months" }, undefined, closesIn(config.claimLongDatedMax + 1)))
      .toEqual({ kind: "none", reason: "no_market" });
    // The year the belief was said in is not a later year.
    const thisYear = new Date(now).getUTCFullYear();
    expect(decide({ horizon: "unspecified", quote: `by end of ${thisYear}` }, undefined, later))
      .toEqual({ kind: "none", reason: "no_market" });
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
    // A crossed quote: selling NO would pay more than buying it costs.
    expect(withMarket({ buyNoPriceUsd: 500_000n, sellNoPriceUsd: 990_000n, noAsks: depth(500_000n) }))
      .toEqual({ kind: "none", reason: "no_market" });
    expect(withMarket({ buyNoPriceUsd: 500_000n, sellNoPriceUsd: 500_000n, noAsks: depth(500_000n) }).kind).toBe("offer");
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
  it("are one leg at Jupiter's minimum order whatever the confidence or tell, with a $5 minimum", () => {
    const { legs } = offered(decide()).basket;
    expect(legs).toMatchObject([{ kind: "event", outcome: "no", deposit: config.event.minimumDeposit }]);
    for (const read of [{ confidence: "medium" }, { confidence: "low" }, { confidence: "low", tell: "idk" }] as const) {
      const { basket, text } = offered(decide(read));
      expect(basket.legs).toEqual(legs);
      expect(text.card.lines.at(-2)).toBe("min $5");
    }
    const hedged = offered(decide({ tell: "NFA!" }));
    expect(hedged.text.chatLines).toEqual(["no on this one. card's below."]);
    expect(offered(decide({ horizon: "unspecified" })).text.card.lines[1]).toBe("says it won't · high");
  });

  it("names the claim once on the card when the market title is the event title or only restates it", () => {
    const card = (title: string, eventTitle = unemployment[1]!.eventTitle) =>
      offered(decide({}, undefined, { ...catalog, events: [{ ...unemployment[1]!, title, eventTitle }] })).text.card.lines[2];
    expect(card(" November Unemployment Rate ")).toBe("no 74¢ · November Unemployment Rate");
    expect(card("november unemployment rate?")).toBe("no 74¢ · november unemployment rate?");
    expect(card("November unemployment 4.2‰", "November unemployment 4.2%"))
      .toBe("no 74¢ · November unemployment 4.2% — November unemployment 4.2‰");
  });

  it("reads a restatement as the same words but for case, a leading will and a closing ? or .", () => {
    expect(renderClaimDescription("Will OpenAI IPO before 2027?", "OpenAI IPO before 2027")).toBe("OpenAI IPO before 2027");
    expect(renderClaimDescription("will openai ipo before 2027.", " OpenAI IPO Before 2027 ")).toBe("OpenAI IPO Before 2027");
    // Any other difference is a condition, so both titles stay.
    expect(renderClaimDescription("Will OpenAI IPO before 2027?", "OpenAI IPO before 2028"))
      .toBe("Will OpenAI IPO before 2027? — OpenAI IPO before 2028");
    expect(renderClaimDescription("Fed cuts rates in December", "25 bps decrease")).toBe("Fed cuts rates in December — 25 bps decrease");
    // The arena's and the dashboard's leg: named once in its label and its reason.
    const leg = quoteClaim({ ...unemployment[1]!, eventTitle: "Will OpenAI IPO before 2027?", title: "OpenAI IPO before 2027" }, "no");
    if (!leg) throw new Error("Expected a leg");
    expect(cardLeg(leg)).toMatchObject({ label: "no on openai ipo before 2027", reason: "pays $1 a contract unless openai ipo before 2027." });
  });

  it("apply the daily cap, stale prices and repeats keyed on member, event and leg outcome", () => {
    const past = ({ status = "ignored", offeredAt = now - 30 * day, ...key }: Partial<
      Pick<PastOffer, "status" | "offeredAt"> & { eventId: string; outcome: Outcome }
    >): PastOffer => ({ keys: [{ kind: "event", eventId: "POLY-1357780", outcome: "no", ...key }], status, offeredAt });
    for (const status of ["open", "called", "ignored"] as const) {
      expect(decide({}, undefined, catalog, [past({ status })])).toEqual({ kind: "none", reason: "repeat" });
    }
    // The other outcome on the same event is a repeat while an earlier offer is called, or open within its lifetime.
    expect(decide({}, undefined, catalog, [past({ outcome: "yes", status: "called" })]))
      .toEqual({ kind: "none", reason: "repeat" });
    expect(decide({}, undefined, catalog, [past({ outcome: "yes", status: "open", offeredAt: now - day + 1 })]))
      .toEqual({ kind: "none", reason: "repeat" });
    expect(decide({}, undefined, catalog, [past({ outcome: "yes", status: "open", offeredAt: now - day })]).kind)
      .toBe("offer");
    expect(decide({}, undefined, catalog, [past({ outcome: "yes", status: "ignored", offeredAt: now - hour })]).kind)
      .toBe("offer");
    expect(decide({}, undefined, catalog, [past({ eventId: "POLY-1", status: "called" })]).kind).toBe("offer");
    const nvda: PastOffer = { keys: [{ kind: "price", symbol: "NVDA", direction: "up" }], status: "open", offeredAt: now - hour };
    expect(decide({}, undefined, catalog, [nvda, nvda, nvda])).toEqual({ kind: "none", reason: "daily_cap" });
    expect(decide({}, undefined, { ...catalog, asOf: now - 60_001 })).toEqual({ kind: "none", reason: "stale_prices" });
  });

  it("key repeats on the position, not the stance", () => {
    const record = (result: OfferDecision, status: PastOffer["status"], offeredAt: number): PastOffer =>
      ({ keys: offerKeys(offered(result).basket), status, offeredAt });
    // "it won't be 4.2%", then "it'll be different from 4.2%": both are NO on the 4.2% market.
    const wont = decide();
    const different = { stance: "yes", claim: "The November unemployment rate comes in different from 4.2%" } as const;
    expect(offerKeys(offered(wont).basket)).toEqual([{ kind: "event", eventId: "POLY-1357780", outcome: "no" }]);
    expect(offered(decide(different, [exact("POLY-6937485", "no_if_true")])).basket.legs[0])
      .toMatchObject({ marketId: "POLY-6937485", outcome: "no" });
    for (const status of ["open", "called", "ignored"] as const) {
      expect(decide(different, [exact("POLY-6937485", "no_if_true")], catalog, [record(wont, status, now - 30 * day)]))
        .toEqual({ kind: "none", reason: "repeat" });
    }
    // Calling NO blocks a YES offer on the same event.
    expect(decide({ stance: "yes" }, undefined, catalog, [record(wont, "called", now - hour)]))
      .toEqual({ kind: "none", reason: "repeat" });
  });

  it("re-quote a NO leg on Call and refuse to drop it", () => {
    const { basket } = offered(decide());
    const moved = (changes: Partial<EventMarket>) =>
      requote(basket, { ...catalog, events: [{ ...unemployment[1]!, ...changes }] }, now + 1_000);
    const repriced = moved({ buyNoPriceUsd: 760_000n, noAsks: depth(760_000n) });
    if (repriced.kind !== "basket") throw new Error(repriced.reason);
    expect(repriced.basket.legs).toMatchObject([{ outcome: "no", averagePrice: 760_000n }]);
    expect(renderOffer(repriced.basket).chatLines).toEqual(["no on this one. card's below."]);
    expect(moved({ buyNoPriceUsd: 860_000n })).toEqual({ kind: "none", reason: "price_moved" });
    expect(moved({ noAsks: [] })).toEqual({ kind: "none", reason: "price_moved" });
    expect(moved({ status: "closed" })).toEqual({ kind: "none", reason: "market_closed" });
    // Same ids, but the market now asks a different question or closes outside the belief's window.
    expect(moved({ title: "3.9%" })).toEqual({ kind: "none", reason: "market_changed" });
    expect(moved({ eventTitle: "December Unemployment Rate" })).toEqual({ kind: "none", reason: "market_changed" });
    expect(moved({ closesAt: now + 8 * day + 1_001 })).toEqual({ kind: "none", reason: "market_changed" });
    expect(moved({ closesAt: now + 8 * day + 1_000 }).kind).toBe("basket");
    // Expired at exactly the lifetime.
    expect(requote(basket, { ...catalog, asOf: now + day - 1 }, now + day - 1).kind).toBe("basket");
    expect(requote(basket, { ...catalog, asOf: now + day }, now + day)).toEqual({ kind: "none", reason: "expired" });
    expect(keepOnly(basket, "perp")).toBeUndefined();
  });

  it("fit cost plus a rounded-up fee per fill inside the deposit, in whole 0.01 contracts", () => {
    // The reviewer's book: 0.01 NO contracts at $0.15, then the rest at $0.1501.
    const noAsks = [{ price: 150_000n, contractsMicro: 10_000n }, { price: 150_100n, contractsMicro: 100_000_000n }];
    const leg = quoteClaim({ ...unemployment[1]!, buyNoPriceUsd: 150_000n, sellNoPriceUsd: 150_000n, noAsks }, "no");
    if (!leg) throw new Error("Expected a NO leg");
    expect(leg.estimatedContractsMicro % config.event.contractIncrementMicro).toBe(0n);
    expect(leg.estimatedPayout).toBe(leg.estimatedContractsMicro);
    expect(costWithFees(noAsks, leg.estimatedContractsMicro)).toBeLessThanOrEqual(config.event.minimumDeposit);
    // One more increment would not fit.
    expect(costWithFees(noAsks, leg.estimatedContractsMicro + 10_000n)).toBeGreaterThan(config.event.minimumDeposit);
  });

  it("never estimate more contracts than the deposit buys, over seeded books and sides", () => {
    let state = 11;
    const random = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0);
    let legs = 0;
    for (let trial = 0; trial < 2_000; trial++) {
      const outcome: Outcome = random() % 2 ? "yes" : "no";
      const best = 150_000n + BigInt(random() % 700_001);
      const asks = Array.from({ length: 1 + (random() % 4) }, (_, level) => ({
        price: level === 0 ? best : best + BigInt(random() % 60_000),
        contractsMicro: BigInt(random() % 3_000) * 10_000n + (random() % 3 ? 0n : BigInt(random() % 10_000)),
      }));
      const spread = BigInt(random() % 100_001);
      const quoted = outcome === "yes"
        ? { buyYesPriceUsd: best, sellYesPriceUsd: best - spread, yesAsks: asks }
        : { buyNoPriceUsd: best, sellNoPriceUsd: best - spread, noAsks: asks };
      const leg = quoteClaim({ ...unemployment[1]!, ...quoted }, outcome);
      if (!leg) continue;
      legs += 1;
      expect(leg.outcome).toBe(outcome);
      expect(leg.estimatedContractsMicro % config.event.contractIncrementMicro).toBe(0n);
      expect(leg.estimatedPayout).toBe(leg.estimatedContractsMicro);
      expect(costWithFees(asks, leg.estimatedContractsMicro)).toBeLessThanOrEqual(config.event.minimumDeposit);
    }
    expect(legs).toBeGreaterThan(200);
  });

  it("offer the same one leg across seeded NO quotes, depth, confidences and tells", () => {
    let state = 7;
    const random = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0);
    let offers = 0;
    for (let trial = 0; trial < 600; trial++) {
      const ask = 100_000n + BigInt(random() % 800_000);
      const contractsMicro = BigInt(random() % 30_000_000);
      const confidence = (["high", "medium", "low"] as const)[random() % 3]!;
      const tell = (random() >>> 16) % 2 ? "idk" : null;
      const quoted = {
        ...unemployment[1]!, buyNoPriceUsd: ask, sellNoPriceUsd: ask - BigInt(random() % 120_000),
        noAsks: [{ price: ask, contractsMicro }, { price: ask + BigInt(random() % 80_000), contractsMicro: 50_000_000n }],
      };
      const prices = { ...catalog, events: [quoted] };
      const result = decideOffer({ ...claim, confidence, tell }, [], prices, now, [exact(quoted.marketId)]);
      // Confidence and tells never decide it: a high-confidence, untold read of the same quote gets the same answer.
      const baseline = decideOffer(claim, [], prices, now, [exact(quoted.marketId)]);
      if (result.kind === "none") {
        expect(result).toEqual({ kind: "none", reason: "no_market" });
        expect(baseline).toEqual(result);
        continue;
      }
      expect(baseline.kind === "offer" && baseline.basket.legs).toEqual(result.basket.legs);
      offers += 1;
      expect(result.basket.legs).toHaveLength(1);
      expect(result.basket.legs[0]).toMatchObject({ kind: "event", outcome: "no", deposit: config.event.minimumDeposit });
      expect(result.text.card.lines.at(-2)).toBe("min $5");
    }
    expect(offers).toBeGreaterThan(20);
  });
});

describe("round-three re-check", () => {
  it("re-quotes as market_changed when the settlement rules change under the same ids and titles", () => {
    const initial = "Resolves to the initial November unemployment rate in the BLS Employment Situation release.";
    const revised = "Resolves to the revised November unemployment rate in the BLS Employment Situation release.";
    const ruled = (rules: string | null) => ({ ...catalog, events: unemployment.map((quoted) => ({ ...quoted, rules, rulesPrimary: rules })) });
    const offeredUnder = (rules: string | null) => offered(decide({}, undefined, ruled(rules))).basket;
    const requoteUnder = (basket: ReturnType<typeof offeredUnder>, rules: string | null) =>
      requote(basket, ruled(rules), now + 1_000);
    const onInitial = offeredUnder(initial);
    expect(onInitial.legs[0]).toMatchObject({ outcome: "no", rulesHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(requoteUnder(onInitial, initial).kind).toBe("basket");
    expect(requoteUnder(onInitial, revised)).toEqual({ kind: "none", reason: "market_changed" });
    expect(requoteUnder(onInitial, null)).toEqual({ kind: "none", reason: "market_changed" });
    const unruled = offeredUnder(null);
    expect(unruled.legs[0]).toMatchObject({ rulesHash: hashRules(null, null) });
    expect(requoteUnder(unruled, null).kind).toBe("basket");
    expect(requoteUnder(unruled, initial)).toEqual({ kind: "none", reason: "market_changed" });
  });

  it("rejects re-quote when identical displayed rules move between fields", () => {
    const primary = "Use the initial unemployment release.";
    const secondary = "Ignore subsequent revisions.";
    const quoted = unemployment[1]!;
    const prices = (fields: object) => ({
      ...catalog,
      events: parseJupiterMarkets({ data: [{
        eventId: quoted.eventId, category: quoted.category, metadata: { title: quoted.eventTitle },
        markets: [{
          marketId: quoted.marketId, title: quoted.title, status: "open", closeTime: quoted.closesAt / 1_000,
          pricing: { buyYesPriceUsd: 500_000, sellYesPriceUsd: 490_000, buyNoPriceUsd: 510_000, sellNoPriceUsd: 500_000 },
          ...fields,
        }],
      }] }, new Map([[quoted.marketId, { yes_dollars: [["0.49", 100]], no_dollars: [["0.50", 100]] }]])),
    });
    const split = prices({ rulesPrimary: ` ${primary} `, rulesSecondary: ` ${secondary} ` });
    const merged = prices({ rulesPrimary: `${primary}\n${secondary}` });
    expect(split.events[0]?.rules).toBe(merged.events[0]?.rules);
    const splitOffer = offered(decide({}, undefined, split)).basket;
    expect(splitOffer.legs[0]).toMatchObject({ rulesHash: hashRules(primary, secondary) });
    expect(offered(decide({}, undefined, merged)).basket.legs[0])
      .toMatchObject({ rulesHash: hashRules(`${primary}\n${secondary}`, null) });
    expect(requote(splitOffer, merged, now)).toEqual({ kind: "none", reason: "market_changed" });
  });

  it("rejects re-quote for a legacy event leg without a rules fingerprint", () => {
    const { basket } = offered(decide());
    const leg = basket.legs[0];
    if (leg?.kind !== "event") throw new Error("Expected an event leg");
    const { rulesHash, ...legacyLeg } = leg;
    expect(rulesHash).toBe(hashRules(null, null));
    // Old stored JSON predates the required property in EventLeg.
    const legacy = { ...basket, legs: [legacyLeg] } as unknown as typeof basket;
    expect(requote(legacy, catalog, now)).toEqual({ kind: "none", reason: "market_changed" });
  });

  it("never offers a market twice, whether a price basket or an event basket offered it first", () => {
    const btcYes = withBook("POLY-7425153");
    const prices: Catalog = { ...catalog, events: [btcYes] };
    const btc = decideOffer({
      kind: "price", id: "btc", groupId: "g", memberId: "sam", messageIds: ["1"], quote: "btc over 60k by friday",
      subject: "Bitcoin", ticker: "BTC", assetClass: "crypto", direction: "up", horizon: "week", confidence: "high",
      tell: null, at: now,
    }, [], prices, now);
    const btcBasket = offered(btc).basket;
    expect(btcBasket.legs.find((leg) => leg.kind === "event")).toMatchObject({ marketId: "POLY-7425153", outcome: "yes" });
    expect(offerKeys(btcBasket)).toContainEqual({ kind: "event", eventId: btcYes.eventId, outcome: "yes" });

    const above: EventBelief = {
      ...claim, quote: "bitcoin is above 60k on december 5", claim: "Bitcoin is above $60,000 on December 5",
      stance: "yes", topics: ["Bitcoin", "60,000", "December 5"],
    };
    const yes = (history: PastOffer[]) => decide(above, [exact("POLY-7425153")], prices, history);
    expect(offered(yes([])).basket.legs[0]).toMatchObject({ marketId: "POLY-7425153", outcome: "yes" });
    expect(yes([{ keys: offerKeys(btcBasket), status: "open", offeredAt: now - hour }]))
      .toEqual({ kind: "none", reason: "repeat" });

    // The other way round: an earlier event offer on the market leaves a price basket without that leg.
    const eventFirst = { keys: offerKeys(offered(yes([])).basket), status: "ignored", offeredAt: now - 30 * day } as const;
    const perpOnly = offered(decideOffer({ ...btcBasket.belief, id: "btc-again" }, [eventFirst], prices, now));
    expect(perpOnly.basket.legs.map(({ kind }) => kind)).toEqual(["perp"]);
    expect(decideOffer({ ...btcBasket.belief, id: "btc-again" }, [eventFirst], { ...prices, perps: [] }, now))
      .toEqual({ kind: "none", reason: "repeat" });
  });

  it("allows the opposite offer and reports the earlier one expired at exactly the lifetime", () => {
    const earlier = offered(decide({}, undefined, catalog)).basket;
    const aged = { ...earlier, offeredAt: now - config.offerLifetimeMs };
    const history: PastOffer[] = [{ keys: offerKeys(aged), status: "open", offeredAt: aged.offeredAt }];
    expect(offered(decide({ stance: "yes" }, undefined, catalog, history)).basket.legs[0]).toMatchObject({ outcome: "yes" });
    expect(requote(aged, catalog, now)).toEqual({ kind: "none", reason: "expired" });
    const younger = { ...history[0]!, offeredAt: aged.offeredAt + 1 };
    expect(decide({ stance: "yes" }, undefined, catalog, [younger])).toEqual({ kind: "none", reason: "repeat" });
  });

  it("returns the fill when the deposit is used up exactly at the end of the last level", () => {
    // 9.66 contracts at 50¢ cost $4.83 plus a 17¢ fee: exactly $5.
    const level = [{ price: 500_000n, contractsMicro: 9_660_000n }];
    const quotes = { buyYesPriceUsd: 500_000n, sellYesPriceUsd: 500_000n, buyNoPriceUsd: 500_000n, sellNoPriceUsd: 500_000n };
    for (const outcome of ["yes", "no"] as const) {
      const book = (asks: Ask[]) => ({ ...unemployment[1]!, ...quotes, yesAsks: asks, noAsks: asks });
      expect(quoteClaim(book(level), outcome)).toMatchObject({
        outcome, averagePrice: 500_000n, estimatedContractsMicro: 9_660_000n, estimatedPayout: 9_660_000n,
      });
      expect(costWithFees(level, 9_660_000n)).toBe(config.event.minimumDeposit);
      // 9.65 contracts leave half a cent unspent, and the book has nothing more, so there is no leg.
      expect(quoteClaim(book([{ price: 500_000n, contractsMicro: 9_650_000n }]), outcome)).toBeNull();
    }
  });

  it("keeps decimals whole, so a 4.4% claim reaches the exact 4.4% sibling on the recorded ladder", () => {
    const ladder = recorded.events.filter(({ eventId }) => eventId === "POLY-1357780").map((quoted) =>
      quoted.marketId === "POLY-6937494"
        ? { ...quoted, buyYesPriceUsd: 450_000n, sellYesPriceUsd: 440_000n, yesAsks: depth(450_000n) }
        : quoted);
    expect(ladder).toHaveLength(9);
    const prices = { ...catalog, events: ladder };
    const fourFour: Partial<EventBelief> = {
      quote: "unemployment prints 4.4% on friday", claim: "The November unemployment rate comes in at 4.4%",
      stance: "yes", topics: ["unemployment", "November", "4.4%"],
    };
    const candidates = retrieveMarkets({ ...claim, ...fourFour }, ladder, now);
    expect(candidates[0]).toMatchObject({ marketId: "POLY-6937494", title: "4.4%" });
    expect(offered(decide(fourFour, [exact("POLY-6937494")], prices)).basket.legs[0])
      .toMatchObject({ marketId: "POLY-6937494", outcome: "yes" });
  });

  it("reads settlement rules from the flat market fields first, then from metadata", () => {
    const parse = (fields: object) => parseJupiterMarkets({ data: [{
      eventId: "e1", category: "economics", metadata: { title: "November Unemployment Rate" },
      markets: [{
        marketId: "m1", title: "4.2%", status: "open", closeTime: (now + 3 * day) / 1_000, ...fields,
        pricing: { buyYesPriceUsd: 280_000, sellYesPriceUsd: 270_000, buyNoPriceUsd: 740_000, sellNoPriceUsd: 720_000 },
      }],
    }] }, new Map())[0]?.rules;
    expect(parse({ rulesPrimary: "Flat primary.", rulesSecondary: "Flat secondary." })).toBe("Flat primary.\nFlat secondary.");
    expect(parse({ metadata: { rulesPrimary: "Nested primary.", rulesSecondary: "" } })).toBe("Nested primary.");
    expect(parse({ rulesPrimary: "Flat primary.", metadata: { rulesPrimary: "Nested.", rulesSecondary: "Nested more." } }))
      .toBe("Flat primary.\nNested more.");
    expect(parse({})).toBeNull();
  });
});
