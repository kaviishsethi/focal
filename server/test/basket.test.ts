import { describe, expect, it } from "vitest";
import {
  config, decideOffer, dropLeg, formatMoney, parseJupiterYesAsks, renderOffer, renderUpdate, requote,
} from "../src/basket/index.ts";
import type { Belief, Catalog, EventMarket, Member, OfferDecision, PastOffer } from "../src/basket/index.ts";
import { eventDirection } from "../src/basket/event.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

const hour = 3_600_000;
const day = 24 * hour;
const catalog = loadCatalog(true);
const member: Member = { id: "sam", name: "Sam", maxLossMicro: config.defaultMaxLossMicro };
const thread: Belief = {
  id: "belief",
  groupId: "demo",
  memberId: member.id,
  messageIds: ["sam-1", "maya-1"],
  quote: "lol jensen's cooking again, i'm not selling",
  subject: "NVIDIA",
  direction: "up",
  horizon: "weeks",
  confidence: "medium",
  tell: null,
  at: now,
};

function decide(override: Partial<Belief> = {}, prices = catalog, history: PastOffer[] = []) {
  return decideOffer({ ...thread, ...override }, member, history, prices, now);
}

function offered(result: OfferDecision) {
  if (result.kind !== "offer") throw new Error(`Expected an offer, got ${result.reason}`);
  return result;
}

function recordedEvent(marketId: string): EventMarket {
  const event = catalog.events.find((market) => market.marketId === marketId);
  if (!event) throw new Error(`Missing fixture ${marketId}`);
  return event;
}

describe("offer", () => {
  it("builds and renders the Character thread from the recorded NVDA mark", () => {
    const { basket, text } = offered(decide());
    expect(basket.legs).toMatchObject([{
      kind: "perp", symbol: "NVDA", side: "long", numBaseLots: 31n, priceLimit: 158_290_000n,
      mark: 156_720_000n, notional: 4_906_990n, fee: 3_435n, collateral: 4_920_000n, leverage: 1,
      reason: "gains if nvda goes up",
    }]);
    expect(basket.budget - basket.maxLoss).toBeLessThan(160_000n);
    expect(text).toEqual({
      chatLines: ["$4.92 long nvda. card's below. call?"],
      card: {
        lines: [thread.quote, "bullish NVDA · a few weeks · medium", "long NVDA perp · $4.92", "max loss $4.92"],
        buttonLabel: "Call",
      },
    });
  });

  it("pairs high-confidence NVDA with YES when depth fills and uses only the perp with the thin book", () => {
    const paired = offered(decide({ confidence: "high" }));
    expect(paired.basket.legs).toMatchObject([
      { kind: "perp", collateral: 4_920_000n },
      {
        kind: "event", marketId: "POLY-7335898", title: "↑ $176", outcome: "yes", deposit: 5_000_000n,
        averagePrice: 470_000n, estimatedContractsMicro: 10_319_148n, estimatedPayout: 10_319_148n,
        reason: "pays $10.31 if yes by dec 31",
      },
    ]);
    expect(paired.text.chatLines).toEqual(["$4.92 long nvda and $5 on yes. card's below. call?"]);
    expect(paired.text.card.lines.at(-2)).toBe("yes · ↑ $176 · $5");
    const recorded = loadCatalog(false);
    const thin = recorded.events.find((market) => market.marketId === "POLY-7405315");
    expect(thin?.yesAsks.slice(0, 3)).toEqual([
      { price: 440_000n, contractsMicro: 5_000_000n },
      { price: 460_000n, contractsMicro: 5_000_000n },
      { price: 890_000n, contractsMicro: 495_000_000n },
    ]);
    expect(offered(decide({ confidence: "high" }, recorded)).basket.legs).toMatchObject([{ kind: "perp" }]);
  });

  it("honors BTC lot coarseness and the fixed event minimum", () => {
    const btc = { subject: "Bitcoin", horizon: "week" } as const;
    expect(offered(decide({ ...btc, confidence: "high" })).basket.legs).toMatchObject([
      { kind: "perp", numBaseLots: 1n, collateral: 6_050_000n },
    ]);
    const eventOnly = offered(decide(btc));
    expect(eventOnly.basket.legs).toMatchObject([{ kind: "event", marketId: "POLY-7425153", deposit: 5_000_000n }]);
    expect(eventOnly.text.chatLines).toEqual(["$5 yes on btc. card's below. call?"]);
    expect(decide(btc, { ...catalog, events: [] })).toEqual({ kind: "none", reason: "too_small" });
    expect(decide({ ...btc, confidence: "low" })).toEqual({ kind: "none", reason: "too_small" });
  });

  it("defaults the cap, floors a hedged budget to cents and quotes the tell verbatim", () => {
    const belief = { ...thread, tell: "Not financial advice" };
    const defaulted = offered(decideOffer(belief, { id: member.id, name: member.name }, [], catalog, now));
    expect(defaulted.basket.budget).toBe(2_500_000n);
    const result = offered(decideOffer(belief, { ...member, maxLossMicro: 10_039_999n }, [], catalog, now));
    expect(result.basket.budget).toBe(2_500_000n);
    expect(result.text.chatLines).toEqual([
      "'Not financial advice' is a tell. half size.", "$2.38 long nvda. card's below. call?",
    ]);
  });

  it("normalizes a whole cashtag, sizes a short and matches only bearish YES", () => {
    const { basket, text } = offered(decide({ direction: "down", subject: " «$NvDa!» ", confidence: "high" }));
    expect(basket.legs).toMatchObject([
      { kind: "perp", side: "short", priceLimit: 155_150_000n, reason: "gains if nvda goes down" },
      { kind: "event", marketId: "POLY-7335902", outcome: "yes" },
    ]);
    expect(text.card.lines[1]).toBe("bearish NVDA · a few weeks · high");
  });

  it("distinguishes unknown subjects, unavailable markets and stale prices", () => {
    expect(decide({ subject: "short nvidia" })).toEqual({ kind: "none", reason: "unknown_subject" });
    expect(decide({ subject: "ETH" })).toEqual({ kind: "none", reason: "no_market" });
    // Constructed ETH catalog: Phoenix recorded the market but no mark.
    const constructedEth = { ...catalog, perps: catalog.perps.map((market) =>
      market.symbol === "ETH" ? { ...market, mark: 2_000_000_000n } : market) };
    expect(offered(decide({ subject: "Ether" }, constructedEth)).basket.legs).toMatchObject([
      { kind: "perp", symbol: "ETH" },
    ]);
    expect(decide({}, { ...catalog, asOf: now - 60_001 })).toEqual({ kind: "none", reason: "stale_prices" });
    expect(decide({}, { ...catalog, asOf: now - 60_000 }).kind).toBe("offer");
  });

  it("counts all statuses in the trailing 24 hours and keys repeats by asset and direction forever", () => {
    const history: PastOffer[] = [
      { symbol: "BTC", direction: "up", status: "open", offeredAt: now - hour },
      { symbol: "SOL", direction: "down", status: "ignored", offeredAt: now - 2 * hour },
      { symbol: "AAPL", direction: "up", status: "called", offeredAt: now - 3 * hour },
    ];
    expect(decide({}, catalog, history)).toEqual({ kind: "none", reason: "daily_cap" });
    const ageFirst = (hoursAgo: number) => [
      { ...history[0]!, offeredAt: now - hoursAgo * hour }, ...history.slice(1),
    ];
    expect(decide({}, catalog, ageFirst(24)).kind).toBe("offer");
    expect(decide({}, catalog, ageFirst(25)).kind).toBe("offer");
    for (const status of ["open", "called", "ignored"] as const) {
      const earlier: PastOffer = { symbol: "NVDA", direction: "up", status, offeredAt: now - 25 * hour };
      expect(decide({ subject: "nvda" }, catalog, [earlier])).toEqual({ kind: "none", reason: "repeat" });
      expect(decide({ direction: "down" }, catalog, [earlier]).kind).toBe("offer");
    }
  });
});

describe("event matching", () => {
  const btc = { subject: "BTC", horizon: "week" } as const;
  const weekly = recordedEvent("POLY-7425153");
  const monthly = recordedEvent("POLY-7494883");
  const eventFor = (events: EventMarket[], override: Partial<Belief> = btc) =>
    offered(decide(override, { ...catalog, perps: [], events })).basket.legs[0];

  it("parses recorded thresholds and arrow strikes, and rejects unrelated venue titles", () => {
    expect(eventDirection(weekly, "BTC")).toBe("up");
    expect(eventDirection(monthly, "BTC")).toBe("up");
    expect(eventDirection(recordedEvent("POLY-7494887"), "BTC")).toBe("down");
    expect(eventDirection(recordedEvent("POLY-7405315"), "NVDA")).toBe("up");
    expect(eventDirection(recordedEvent("POLY-7335902"), "NVDA")).toBe("down");
    expect(eventDirection(recordedEvent("POLY-7500987"), "NVDA")).toBeUndefined();
    expect(eventDirection({ ...weekly, eventTitle: "Bitcoin Up or Down - December 5" }, "BTC")).toBeUndefined();
    expect(eventDirection({ ...weekly, eventTitle: "Bitcoin price on December 5?" }, "BTC")).toBeUndefined();
    expect(eventDirection({ ...weekly, title: "60,000-62,000" }, "BTC")).toBeUndefined();
    expect(eventDirection({ ...weekly, eventTitle: "Bitcoin below ___ on December 5?" }, "BTC")).toBe("down");
  });

  it("selects the closest eligible YES price inside the requested horizon", () => {
    const events = [weekly, monthly, recordedEvent("POLY-7425151")];
    expect(eventFor(events)).toMatchObject({ marketId: weekly.marketId });
    expect(eventFor(events, { subject: "BTC", horizon: "weeks" })).toMatchObject({ marketId: monthly.marketId });
  });

  it("breaks ties by latest close, then market volume, then lexicographic market ID", () => {
    const { closesAt } = weekly;
    const candidates = [
      { ...weekly, marketId: "z", closesAt: closesAt + 1, volume: 10 },
      { ...weekly, marketId: "d", closesAt, volume: 100 },
      { ...weekly, marketId: "c", closesAt: closesAt + 1, volume: 1 },
      { ...weekly, marketId: "a", closesAt: closesAt + 1, volume: 10, buyYesPriceUsd: 530_000n },
    ];
    expect(eventFor(candidates)).toMatchObject({ marketId: "a" });
    expect(eventFor(candidates.slice(0, -1))).toMatchObject({ marketId: "z" });
  });

  it("enforces the exclusive lower and inclusive upper bounds of every horizon", () => {
    for (const horizon of ["today", "week", "weeks", "months", "unspecified"] as const) {
      const { min, max } = config.horizons[horizon];
      const check = (delta: number) => decide({ ...btc, horizon }, {
        ...catalog, perps: [], events: [{ ...weekly, closesAt: now + delta }],
      });
      expect(check(min)).toEqual({ kind: "none", reason: "no_market" });
      expect(check(min + 1).kind).toBe("offer");
      expect(check(max).kind).toBe("offer");
      expect(check(max + 1)).toEqual({ kind: "none", reason: "no_market" });
    }
  });

  it("rejects closed, elapsed, zero-priced, out-of-band, unrecognised and missing-book markets", () => {
    const zero = recordedEvent("POLY-7494885");
    const closed = recordedEvent("POLY-7335774");
    expect(zero).toMatchObject({ status: "open", buyYesPriceUsd: 0n });
    expect(closed.status).toBe("closed");
    for (const changes of [
      { status: closed.status }, { closesAt: now }, { buyYesPriceUsd: zero.buyYesPriceUsd },
      { buyYesPriceUsd: 149_999n }, { buyYesPriceUsd: 850_001n },
      { eventTitle: "Bitcoin Up or Down - December 5" }, { yesAsks: [] },
    ]) {
      expect(decide(btc, { ...catalog, perps: [], events: [{ ...weekly, ...changes }] })).toEqual({
        kind: "none", reason: "no_market",
      });
    }
    for (const buyYesPriceUsd of [150_000n, 850_000n]) {
      expect(eventFor([{ ...weekly, buyYesPriceUsd }])).toMatchObject({ kind: "event" });
    }
  });

  it("uses fractional book depth and permits a marginal fill exactly five cents above best", () => {
    const yesAsks = parseJupiterYesAsks({
      no_dollars: [["0.95", 0], ["0.50", 100], ["0.55", 5.5]],
      yes_dollars: [["0.11", 50]],
    });
    const leg = eventFor([{ ...weekly, buyYesPriceUsd: 450_000n, yesAsks }]);
    expect(leg).toMatchObject({
      averagePrice: 473_171n, estimatedContractsMicro: 10_250_000n, estimatedPayout: 10_250_000n,
    });
  });
});

describe("Call", () => {
  const paired = offered(decide({ confidence: "high" })).basket;

  it("re-quotes the same legs with the same budget split and original lifetime", () => {
    const asOf = now + 1_000;
    const fresh: Catalog = {
      asOf,
      perps: catalog.perps.map((market) => market.symbol === "NVDA" ? { ...market, mark: 160_000_000n } : market),
      events: catalog.events.map((market) => market.marketId === "POLY-7335898"
        ? { ...market, buyYesPriceUsd: 480_000n, yesAsks: [{ price: 480_000n, contractsMicro: 100_000_000n }] }
        : market),
    };
    const result = requote(paired, fresh, asOf);
    expect(result.kind).toBe("basket");
    if (result.kind !== "basket") throw new Error(result.reason);
    expect(result.basket).toMatchObject({
      budget: paired.budget, offeredAt: now,
      legs: [{ symbol: "NVDA", mark: 160_000_000n }, {
        marketId: "POLY-7335898", deposit: 5_000_000n, averagePrice: 480_000n,
      }],
    });
    expect(result.basket.maxLoss).toBeLessThanOrEqual(paired.budget);
  });

  it("returns the Call failure reasons without substituting legs", () => {
    expect(requote(paired, { ...catalog, events: [] }, now)).toEqual({ kind: "none", reason: "market_closed" });
    expect(requote(paired, { ...catalog, perps: [] }, now)).toEqual({ kind: "none", reason: "market_closed" });
    const events = (changes: Partial<EventMarket>) => catalog.events.map((market) =>
      market.marketId === "POLY-7335898" ? { ...market, ...changes } : market);
    expect(requote(paired, { ...catalog, events: events({ status: "closed" }) }, now)).toEqual({
      kind: "none", reason: "market_closed",
    });
    for (const changes of [{ buyYesPriceUsd: 860_000n }, { yesAsks: [] }]) {
      expect(requote(paired, { ...catalog, events: events(changes) }, now)).toEqual({
        kind: "none", reason: "price_moved",
      });
    }
    expect(requote(paired, { ...catalog, asOf: now - 60_001 }, now)).toEqual({ kind: "none", reason: "stale_prices" });
    expect(requote(paired, { ...catalog, asOf: now + day }, now + day).kind).toBe("basket");
    expect(requote(paired, catalog, now + day + 1)).toEqual({ kind: "none", reason: "expired" });
    const perps = catalog.perps.map((market) =>
      market.symbol === "NVDA" ? { ...market, mark: 10_000_000_000n } : market);
    expect(requote(paired, { ...catalog, perps }, now)).toEqual({ kind: "none", reason: "too_small" });
  });

  it("drops either leg and keeps the surviving leg's allocation on re-quote", () => {
    const perp = dropLeg(paired, 1);
    expect(perp).toMatchObject({ legs: [paired.legs[0]], budget: 5_000_000n, maxLoss: 4_920_000n });
    expect(requote(perp, catalog, now)).toEqual({ kind: "basket", basket: perp });
    const event = dropLeg(paired, 0);
    expect(event).toMatchObject({ legs: [paired.legs[1]], budget: 5_000_000n, maxLoss: 5_000_000n });
    expect(renderOffer(event).chatLines).toEqual(["$5 yes on nvda. card's below. call?"]);
    expect(() => dropLeg(event, 0)).toThrow("Cannot drop the last leg");
    expect(() => dropLeg(paired, 2)).toThrow("Invalid leg index");
  });
});

describe("money and text", () => {
  it("formats dollars and updates with deterministic casing, direction and rounding", () => {
    expect(formatMoney(5_000_000n)).toBe("$5");
    expect(formatMoney(4_910_000n)).toBe("$4.91");
    expect(renderUpdate("Sam!", "NVDA", 100_000_000n, 105_500_000n, 300_000n)).toBe(
      "sam. nvda's up 6% since you called it. you're up $0.30",
    );
    expect(renderUpdate("Sam", "NVDA", 100_000_000n, 92_000_000n, -399_999n)).toBe(
      "sam. nvda's down 8% since you called it. you're down $0.40",
    );
    const { text } = offered(decide({ horizon: "unspecified", tell: "could be wrong" }));
    expect(text.card.lines[1]).toBe("bullish NVDA · medium");
    for (const line of text.chatLines) {
      expect(line).toBe(line.toLowerCase());
      expect(line).not.toMatch(/[!\p{Extended_Pictographic}]/u);
    }
    expect(text.chatLines.at(-1)).toMatch(/call\?$/);
  });

  it("keeps the max-loss invariant and maximizes whole lots across seeded prices, decimals and budgets", () => {
    let state = 42;
    const random = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0);
    for (let trial = 0; trial < 600; trial++) {
      const mark = 1n + BigInt(random() % 100_000_000) * BigInt(trial % 2 === 0 ? 1 : 10_000);
      const baseLotsDecimals = random() % 17;
      const takerFee = BigInt(random() % 5_000);
      const maxLossMicro = BigInt(random() % 30_000_000);
      const direction = (random() >>> 16) % 2 ? "up" : "down";
      const confidence = (["high", "medium", "low"] as const)[random() % 3]!;
      const tell = (random() >>> 16) % 2 ? "idk" : null;
      const prices: Catalog = {
        ...catalog,
        perps: [{ symbol: "NVDA", marketStatus: "active", baseLotsDecimals, tickSize: 10,
          takerFee, isolatedOnly: false, mark }],
      };
      const belief = { ...thread, direction, confidence, tell } as const;
      const result = decideOffer(belief, { ...member, maxLossMicro }, [], prices, now);
      const factor = confidence === "high" ? 1n : confidence === "medium" ? 2n : 4n;
      const budget = maxLossMicro / (factor * (tell === null ? 1n : 2n)) / 10_000n * 10_000n;
      const limit = direction === "up"
        ? (mark * 101n + 999_999n) / 1_000_000n * 10_000n
        : mark * 99n / 1_000_000n * 10_000n;
      const denominator = 10n ** BigInt(baseLotsDecimals) * 1_000_000n;
      const numerator = limit * (1_000_000n + 2n * takerFee);
      if (result.kind === "none") {
        expect(result.reason).toBe("too_small");
        expect(limit === 0n || numerator > budget * denominator).toBe(true);
        continue;
      }
      const { basket } = result;
      expect(basket.budget).toBe(budget);
      expect(basket.budget).toBeLessThanOrEqual(maxLossMicro);
      expect(basket.maxLoss).toBeLessThanOrEqual(basket.budget);
      const perp = basket.legs.find((leg) => leg.kind === "perp");
      const deposit = basket.legs.find((leg) => leg.kind === "event")?.deposit ?? 0n;
      expect(basket.maxLoss).toBe((perp?.collateral ?? 0n) + deposit);
      if (!perp) {
        expect(limit === 0n || numerator > budget * denominator).toBe(true);
        continue;
      }
      expect(perp.priceLimit).toBe(limit);
      expect(perp.numBaseLots).toBeGreaterThanOrEqual(1n);
      expect(perp.numBaseLots * numerator).toBeLessThanOrEqual(perp.collateral * denominator);
      expect(perp.numBaseLots * numerator).toBeGreaterThan((perp.collateral - 10_000n) * denominator);
      expect((perp.numBaseLots + 1n) * numerator).toBeGreaterThan((budget - deposit) * denominator);
    }
  });
});
