import { describe, expect, it } from "vitest";
import {
  config, decideOffer, formatMoney, keepOnly, parseJupiterAsks, parseJupiterMarkets, parsePhoenixMarkets,
  renderOffer, renderUpdate, requote, sizeBasket,
} from "../src/basket/index.ts";
import type {
  AssetClass, Basket, Catalog, EventBelief, EventMarket, Instrument, OfferDecision, PastOffer, PriceBelief,
} from "../src/basket/index.ts";
import { BPS, MICRO_PER_USD } from "../src/basket/config.ts";
import {
  extractQuoteTargets, hasTruncatedTarget, parseEvent, priceCandidates, quoteClaim, quoteEvent, rankPriceMarkets,
} from "../src/basket/event.ts";
import { findAsset } from "../src/basket/instruments.ts";
import { divideUp } from "../src/basket/money.ts";
import { loadCatalog, now, readFixture } from "./fixtures/load.ts";

const hour = 3_600_000;
const day = 24 * hour;
const catalog = loadCatalog("explicit");
const thread: PriceBelief = {
  kind: "price",
  id: "belief",
  groupId: "demo",
  memberId: "sam",
  messageIds: ["sam-1", "maya-1"],
  quote: "lol jensen's cooking again, i'm not selling",
  subject: "NVIDIA",
  ticker: "NVDA",
  assetClass: "equity",
  direction: "up",
  horizon: "weeks",
  confidence: "medium",
  tell: null,
  at: now,
};

const curatedClasses: Record<string, AssetClass> = {
  BTC: "crypto", ETH: "crypto", SOL: "crypto", NVDA: "equity", TSLA: "equity", AAPL: "equity", GOLD: "commodity",
};

// Overriding the subject alone reads it with no ticker, in the curated asset's class ("other" when unknown).
function decide(override: Partial<PriceBelief> = {}, prices = catalog, history: PastOffer[] = []) {
  const read: Partial<PriceBelief> = override.subject === undefined ? {} : {
    ticker: null, assetClass: curatedClasses[findAsset(override.subject) ?? ""] ?? "other",
  };
  return decideOffer({ ...thread, ...read, ...override }, history, prices, now);
}

function instrument(symbol: string): Instrument {
  const found = catalog.instruments.find((candidate) => candidate.symbol === symbol);
  if (!found) throw new Error(`Missing instrument ${symbol}`);
  return found;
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

describe("catalog", () => {
  it("inherits nested Jupiter event IDs and skips markets without a close time", () => {
    const market = {
      marketId: "nested", title: "60,000", status: "open", closeTime: 1_796_490_000,
      pricing: { buyYesPriceUsd: 470_000, sellYesPriceUsd: 450_000 },
    };
    const { closeTime, ...withoutClose } = market;
    const parsed = parseJupiterMarkets({ data: [{
      eventId: "parent", metadata: { title: "Bitcoin above ___ on December 5?" },
      markets: [
        market, { ...market, marketId: "missing-sell", pricing: { buyYesPriceUsd: 470_000 } },
        { ...market, marketId: "null-sell", eventId: "parent", pricing: { ...market.pricing, sellYesPriceUsd: null } },
        { ...market, marketId: "mismatched", eventId: "other" }, { ...withoutClose, marketId: "missing-close" },
      ],
    }] }, new Map());
    expect(parsed).toMatchObject([
      { marketId: "nested", eventId: "parent", closesAt: closeTime * 1_000, sellYesPriceUsd: 450_000n, volume: 0 },
      { marketId: "missing-sell", eventId: "parent", sellYesPriceUsd: null },
      { marketId: "null-sell", eventId: "parent", sellYesPriceUsd: null },
    ]);
  });

  it("parses all 115 recorded Phoenix rows and skips only the perp specs that fail validation", () => {
    const markets = readFixture("phoenix-markets.json");
    expect(markets).toContainEqual(expect.objectContaining({ symbol: "PUMP", baseLotsDecimals: -2 }));
    const { instruments, perps } = parsePhoenixMarkets(markets, readFixture("phoenix-marks.json"));
    expect(instruments).toHaveLength(115);
    expect(instruments.filter((candidate) => !perps.some((perp) => perp.symbol === candidate.symbol))
      .map(({ symbol }) => symbol)).toEqual(["PUMP", "kBONK", "kSHIB", "kPEPE"]);
    expect(perps.filter((perp) => perp.mark !== null).map(({ symbol }) => symbol).sort())
      .toEqual(["AAPL", "BTC", "GOLD", "NVDA", "SOL", "TSLA"]);
    expect(instruments).toContainEqual({ symbol: "EURUSD", name: "Euro", assetClass: "fx" });
    expect(instruments).toContainEqual({ symbol: "SPY", name: null, assetClass: "equity" });
    expect(parsePhoenixMarkets([{ symbol: "BAD" }, ...markets as unknown[]], []).instruments).toHaveLength(115);
  });
});

describe("offer", () => {
  it("builds and renders the Character thread: one NVDA lot and its YES, named but never priced", () => {
    const { basket, text } = offered(decide());
    expect(basket.legs).toMatchObject([{
      kind: "perp", symbol: "NVDA", side: "long", numBaseLots: 1n, priceLimit: 158_290_000n,
      mark: 156_720_000n, notional: 158_290n, feeReserve: 111n, collateral: 158_401n, leverage: 1,
      reason: "gains if nvda goes up",
    }, {
      kind: "event", condition: "hit_up", marketId: "POLY-7335898", title: "↑ $176", outcome: "yes", deposit: 5_000_000n,
      averagePrice: 470_000n, estimatedContractsMicro: 10_250_000n, estimatedPayout: 10_250_000n,
      reason: "pays about $10.25 if nvda hits $176 by dec 31",
    }]);
    expect(text).toEqual({
      chatLines: ["long nvda and a yes. card's below. call?"],
      card: {
        lines: [
          thread.quote, "bullish NVDA · a few weeks · medium", "long NVDA perp · $156.72", "yes 47¢ · NVDA hits $176 by dec 31",
          // The event's $5 minimum and one NVDA lot; at $20 the event is the $5 kicker and the perp the other $15.
          "min $5.16", "at $20: right +$7.06 · flat -$5 · max loss $19.89",
        ],
        amountMicros: 20_000_000n,
        drop: "event",
      },
    });
  });

  it("pairs NVDA with YES whenever depth fills and uses only the perp with the thin book", () => {
    for (const confidence of ["high", "medium", "low"] as const) {
      expect(offered(decide({ confidence })).basket.legs.map((leg) => leg.kind)).toEqual(["perp", "event"]);
    }
    const recorded = loadCatalog("recorded");
    const thin = recorded.events.find((market) => market.marketId === "POLY-7405315");
    expect(thin?.yesAsks.slice(0, 3)).toEqual([
      { price: 440_000n, contractsMicro: 5_000_000n },
      { price: 460_000n, contractsMicro: 5_000_000n },
      { price: 890_000n, contractsMicro: 495_000_000n },
    ]);
    expect(quoteEvent({ ...recordedEvent("POLY-7405315"), sellYesPriceUsd: 340_000n }, instrument("NVDA"))).toBeNull();
    const perpOnly = offered(decide({ confidence: "high" }, recorded));
    expect(perpOnly.basket.legs).toMatchObject([{ kind: "perp" }]);
    expect(perpOnly.text.chatLines).toEqual(["long nvda. card's below. call?"]);
    expect(perpOnly.text.card.lines.slice(2)).toEqual([
      "long NVDA perp · $156.72", "min $0.16", "at $20: right +$1.97 · flat $0 · max loss $19.96",
    ]);
  });

  it("offers BTC's coarse lot and its event leg at any confidence, with the minimum the kicker split needs", () => {
    const btc = { subject: "Bitcoin", horizon: "week" } as const;
    for (const confidence of ["high", "medium", "low"] as const) {
      const { basket, text } = offered(decide({ ...btc, confidence }));
      expect(basket.legs).toMatchObject([
        { kind: "perp", numBaseLots: 1n, collateral: 6_050_033n },
        { kind: "event", condition: "above", marketId: "POLY-7425153", deposit: 5_000_000n },
      ]);
      expect(text.chatLines).toEqual(["long btc and a yes. card's below. call?"]);
      // The perp takes what the $5 kicker leaves, so one $6.06 lot needs $11.06; a quarter of that is under $5.
      expect(text.card.lines.at(-2)).toBe("min $11.06");
    }
    // A paused perp leaves the event leg alone; its mark still places the strike.
    const paused = { ...catalog, perps: catalog.perps.map((market) => market.symbol === "BTC" ? { ...market, marketStatus: "paused" } : market) };
    const eventOnly = offered(decide(btc, paused));
    expect(eventOnly.basket.legs).toMatchObject([{ kind: "event", condition: "above", marketId: "POLY-7425153" }]);
    expect(eventOnly.text.chatLines).toEqual(["yes on btc. card's below. call?"]);
    expect(eventOnly.text.card.lines.at(-2)).toBe("min $5");
    const bearish = offered(decide({ subject: "Bitcoin", horizon: "weeks", direction: "down", quote: "btc dumping" }, paused));
    expect(bearish.basket.legs).toMatchObject([{ kind: "event", condition: "hit_down", marketId: "POLY-7494887" }]);
    expect(bearish.text.chatLines).toEqual(["yes on btc dips to $55,000 by dec 31. card's below. call?"]);
    expect(offered(decide(btc, { ...catalog, events: [] })).basket.legs).toMatchObject([{ kind: "perp", symbol: "BTC" }]);
  });

  it("gives a hedged, low-confidence take the same card, and never says the tell", () => {
    const hedged = offered(decide({ confidence: "low", tell: "  NFA! 👀  " }));
    expect(hedged.basket.legs).toEqual(offered(decide()).basket.legs);
    expect(hedged.text.chatLines).toEqual(["long nvda and a yes. card's below. call?"]);
    expect(hedged.text.card.lines.slice(1)).toEqual([
      "bullish NVDA · a few weeks · low", "long NVDA perp · $156.72", "yes 47¢ · NVDA hits $176 by dec 31", "min $5.16",
      "at $20: right +$7.06 · flat -$5 · max loss $19.89",
    ]);
  });

  it("normalizes a whole cashtag, quotes a short and matches only bearish YES", () => {
    const { basket, text } = offered(decide({ direction: "down", subject: " «$NvDa!» ", confidence: "high" }, {
      ...catalog, events: catalog.events.map((market) => market.marketId === "POLY-7335902"
        ? { ...market, sellYesPriceUsd: 650_000n } : market),
    }));
    expect(basket.legs).toMatchObject([
      { kind: "perp", side: "short", priceLimit: 155_150_000n, reason: "gains if nvda goes down",
        numBaseLots: 1n, notional: 158_290n, feeReserve: 111n, collateral: 158_401n },
      { kind: "event", condition: "hit_down", marketId: "POLY-7335902", outcome: "yes" },
    ]);
    expect(text.card.lines[1]).toBe("bearish NVDA · a few weeks · high");
  });

  it.each([
    ["BTC", 60_458_000_000n, 59_260_000_000n],
    ["GOLD", 3_624_800_000n, 3_553_000_000n],
    ["NVDA", 158_290_000n, 155_150_000n],
  ] as const)("rounds both %s price limits to the Phoenix tick grid", (subject, upper, lower) => {
    const prices = { ...catalog, events: [] };
    const long = offered(decide({ subject, direction: "up", confidence: "high" }, prices)).basket.legs[0];
    const short = offered(decide({ subject, direction: "down", confidence: "high" }, prices)).basket.legs[0];
    expect(long).toMatchObject({ kind: "perp", priceLimit: upper });
    expect(short).toMatchObject({ kind: "perp", priceLimit: lower });
  });

  it("distinguishes unknown subjects, unavailable markets and stale prices", () => {
    expect(decide({ subject: "short nvidia" })).toEqual({ kind: "none", reason: "unknown_subject" });
    expect(decide({ subject: "ETH" })).toEqual({ kind: "none", reason: "no_price" });
    const inactive = { ...catalog, perps: catalog.perps.map((market) => ({ ...market, marketStatus: "paused" })) };
    expect(decide({}, { ...inactive, events: [] })).toEqual({ kind: "none", reason: "no_market" });
    // Constructed ETH catalog: Phoenix recorded the market but no mark.
    const constructedEth = { ...catalog, perps: catalog.perps.map((market) =>
      market.symbol === "ETH" ? { ...market, mark: 2_000_000_000n } : market) };
    expect(offered(decide({ subject: "Ether" }, constructedEth)).basket.legs).toMatchObject([
      { kind: "perp", symbol: "ETH" },
    ]);
    expect(decide({}, { ...catalog, asOf: now - 60_001 })).toEqual({ kind: "none", reason: "stale_prices" });
    expect(decide({}, { ...catalog, asOf: now - 60_000 }).kind).toBe("offer");
  });

  it("counts all recent offers including future timestamps against the daily cap", () => {
    const history: PastOffer[] = [
      { keys: [{ kind: "price", symbol: "BTC", direction: "up" }], status: "open", offeredAt: now - hour },
      { keys: [{ kind: "price", symbol: "SOL", direction: "down" }], status: "ignored", offeredAt: now - 2 * hour },
      { keys: [{ kind: "event", eventId: "POLY-1", outcome: "yes" }], status: "called", offeredAt: now - 3 * hour },
    ];
    expect(decide({}, catalog, history)).toEqual({ kind: "none", reason: "daily_cap" });
    const ageFirst = (hoursAgo: number) => [
      { ...history[0]!, offeredAt: now - hoursAgo * hour }, ...history.slice(1),
    ];
    expect(decide({}, catalog, ageFirst(24)).kind).toBe("offer");
    expect(decide({}, catalog, ageFirst(25)).kind).toBe("offer");
    expect(decide({}, catalog, ageFirst(-1))).toEqual({ kind: "none", reason: "daily_cap" });
  });

  it("blocks same-direction repeats regardless of status or age", () => {
    for (const status of ["open", "called", "ignored"] as const) {
      const earlier: PastOffer = {
        keys: [{ kind: "price", symbol: "NVDA", direction: "up" }], status, offeredAt: now - 25 * hour,
      };
      expect(decide({ subject: "nvda" }, catalog, [earlier])).toEqual({ kind: "none", reason: "repeat" });
    }
    const future: PastOffer = {
      keys: [{ kind: "price", symbol: "NVDA", direction: "up" }], status: "ignored", offeredAt: now + hour,
    };
    expect(decide({}, catalog, [future])).toEqual({ kind: "none", reason: "repeat" });
  });

  it.each([
    ["open", 23, "none"],
    ["open", 24, "offer"],
    ["open", 25, "offer"],
    ["called", 23, "none"],
    ["called", 25, "none"],
    ["ignored", 23, "offer"],
  ] as const)("evaluates an opposite-direction %s offer aged %s hours", (status, hoursAgo, expected) => {
    const earlier: PastOffer = {
      keys: [{ kind: "price", symbol: "NVDA", direction: "up" }], status, offeredAt: now - hoursAgo * hour,
    };
    const opposite = decide({ direction: "down" }, catalog, [earlier]);
    if (expected === "none") expect(opposite).toEqual({ kind: "none", reason: "repeat" });
    else expect(opposite.kind).toBe("offer");
  });
});

describe("event matching", () => {
  const btc = { subject: "BTC", horizon: "week" } as const;
  const weekly = recordedEvent("POLY-7425153");
  const monthly = recordedEvent("POLY-7494883");
  const eventFor = (events: EventMarket[], override: Partial<PriceBelief> = btc) =>
    offered(decide(override, { ...catalog, perps: [], events })).basket.legs[0];

  it("parses recorded thresholds and arrow strikes, and rejects unrelated venue titles", () => {
    const btcInstrument = instrument("BTC");
    expect(parseEvent(weekly, btcInstrument)).toEqual({ direction: "up", kind: "above", strike: "$60,000" });
    expect(parseEvent(monthly, btcInstrument)).toEqual({ direction: "up", kind: "hit_up", strike: "$65,000" });
    expect(parseEvent(recordedEvent("POLY-7494887"), btcInstrument)).toEqual({
      direction: "down", kind: "hit_down", strike: "$55,000",
    });
    expect(parseEvent(recordedEvent("POLY-7500987"), instrument("NVDA"))).toBeUndefined();
    expect(parseEvent({ ...weekly, eventTitle: "Bitcoin Up or Down - December 5" }, btcInstrument)).toBeUndefined();
    expect(parseEvent({ ...weekly, eventTitle: "Bitcoin price on December 5?" }, btcInstrument)).toBeUndefined();
    expect(parseEvent({ ...weekly, title: "60,000-62,000" }, btcInstrument)).toBeUndefined();
  });

  it("accepts the recorded hit title without a question mark", () => {
    expect(parseEvent({ ...monthly, eventTitle: "What price will Bitcoin hit November 30-December 6" }, instrument("BTC")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$65,000" });
    expect(parseEvent({
      ...recordedEvent("POLY-7335898"), eventTitle: "What will NVIDIA (NVDA) hit in December 2026",
    }, instrument("NVDA"))).toEqual({ direction: "up", kind: "hit_up", strike: "$176" });
  });

  const nvdaClose = recordedEvent("POLY-7405315");
  it.each([
    [weekly,
      "BTC", "up", "week", "above", "$60,000", "BTC above $60,000 on dec 5", "btc is above $60,000 on dec 5"],
    [{ ...weekly, eventTitle: "Bitcoin below ___ on December 5?" },
      "BTC", "down", "week", "below", "$60,000", "BTC below $60,000 on dec 5", "btc is below $60,000 on dec 5"],
    [nvdaClose, "NVDA", "up", "weeks", "close_above", "$170", "NVDA closes above $170 on dec 31"],
    [{ ...nvdaClose, eventTitle: "Will NVIDIA (NVDA) close below ___ end of December?" },
      "NVDA", "down", "weeks", "close_below", "$170", "NVDA closes below $170 on dec 31"],
    [recordedEvent("POLY-7335898"), "NVDA", "up", "weeks", "hit_up", "$176", "NVDA hits $176 by dec 31"],
    [recordedEvent("POLY-7335902"), "NVDA", "down", "weeks", "hit_down", "$144", "NVDA dips to $144 by dec 31"],
    [monthly, "BTC", "up", "weeks", "hit_up", "$65,000", "BTC hits $65,000 by dec 31"],
  ] as const)("describes the YES leg as %s", (
    market, subject, direction, horizon, condition, strike, description, reasonClause: string = description.toLowerCase(),
  ) => {
    const quoted = {
      ...market, buyYesPriceUsd: 470_000n, sellYesPriceUsd: 400_000n,
      yesAsks: [{ price: 470_000n, contractsMicro: 100_000_000n }],
    };
    const { basket, text } = offered(decide({ subject, direction, horizon }, {
      ...catalog, perps: [], events: [quoted],
    }));
    expect(basket.legs).toMatchObject([{
      kind: "event", condition, title: market.title, eventTitle: market.eventTitle, strike, description,
      reason: `pays about $10.25 if ${reasonClause}`,
    }]);
    expect(text.card.lines[2]).toBe(`yes 47¢ · ${description}`);
  });

  it("uses the last day of the window for a midnight New York close", () => {
    expect(monthly.closesAt).toBe(Date.parse("2027-01-01T05:00:00Z"));
    expect(quoteEvent(monthly, instrument("BTC"))?.description).toBe("BTC hits $65,000 by dec 31");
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
      // With no perps in the catalog, an instrument without an event leg has no price at all.
      expect(check(min)).toEqual({ kind: "none", reason: "no_price" });
      expect(check(min + 1).kind).toBe("offer");
      expect(check(max).kind).toBe("offer");
      expect(check(max + 1)).toEqual({ kind: "none", reason: "no_price" });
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
        kind: "none", reason: "no_price",
      });
    }
    for (const buyYesPriceUsd of [150_000n, 850_000n]) {
      expect(eventFor([{
        ...weekly, buyYesPriceUsd, sellYesPriceUsd: buyYesPriceUsd - 10_000n,
        yesAsks: [{ price: buyYesPriceUsd, contractsMicro: 100_000_000n }],
      }])).toMatchObject({ kind: "event", condition: "above", averagePrice: buyYesPriceUsd });
    }
  });

  it("accepts a 10¢ spread and rejects 10.01¢ or a missing sell quote", () => {
    expect(quoteEvent({ ...weekly, sellYesPriceUsd: 370_000n }, instrument("BTC"))).not.toBeNull();
    expect(quoteEvent({ ...weekly, sellYesPriceUsd: 369_900n }, instrument("BTC"))).toBeNull();
    expect(quoteEvent({ ...weekly, sellYesPriceUsd: null }, instrument("BTC"))).toBeNull();
  });

  it("rejects an out-of-band best ask or average even with an in-band buy quote", () => {
    for (const price of [149_999n, 900_000n]) {
      expect(quoteEvent({ ...weekly, yesAsks: [{ price, contractsMicro: 100_000_000n }] }, instrument("BTC"))).toBeNull();
    }
    expect(quoteEvent({
      ...weekly, buyYesPriceUsd: 850_000n, sellYesPriceUsd: 800_000n,
      yesAsks: [{ price: 850_000n, contractsMicro: 1_000_000n }, { price: 890_000n, contractsMicro: 100_000_000n }],
    }, instrument("BTC"))).toBeNull();
  });

  it("sorts fractional book depth and caps consumed asks five cents above the lower price", () => {
    const { yes: yesAsks, no: noAsks } = parseJupiterAsks({
      no_dollars: [["0.95", 0], ["0.50", 100], ["0.55", 5.5]],
      yes_dollars: [["0.11", 50]],
    });
    expect(noAsks).toEqual([{ price: 890_000n, contractsMicro: 50_000_000n }]);
    const leg = eventFor([{ ...weekly, buyYesPriceUsd: 450_000n, yesAsks: [...yesAsks].reverse() }]);
    expect(leg).toMatchObject({
      averagePrice: 472_960n, estimatedContractsMicro: 10_170_000n, estimatedPayout: 10_170_000n,
    });
    expect(quoteEvent({ ...weekly, buyYesPriceUsd: 449_999n, yesAsks }, instrument("BTC"))).toBeNull();
    expect(quoteEvent({ ...weekly, yesAsks: [yesAsks[0]!, { ...yesAsks[1]!, price: 500_001n }] }, instrument("BTC")))
      .toBeNull();
  });

  it.each([[250_000n, 1_320_000n], [400_000n, 1_680_000n]])(
    "reproduces Jupiter's documented fee for 100 contracts at %s micro-USD", (price, expectedFee) => {
      const { feeBps, feeRounding } = config.event;
      const fee = divideUp(
        100n * feeBps * price * (MICRO_PER_USD - price), BPS * MICRO_PER_USD * feeRounding,
      ) * feeRounding;
      expect(fee).toBe(expectedFee);
    },
  );
});

describe("strike agreement", () => {
  const solMark = 140_000_000n;
  // Each strike sits nearer 0.50 than the one the filters should pick, so ranking alone would pick wrong.
  const solHit = (title: string, marketId: string, price = 400_000n) => ({
    ...recordedEvent("POLY-7494923"), title, marketId, eventId: marketId,
    buyYesPriceUsd: price, sellYesPriceUsd: price - 20_000n, yesAsks: [{ price, contractsMicro: 100_000_000n }],
  });
  const sol = { subject: "SOL", ticker: "SOL", assetClass: "crypto", horizon: "weeks", confidence: "high" } as const;
  const withSol = (events: EventMarket[]) => ({
    ...catalog, events, perps: catalog.perps.map((perp) => perp.symbol === "SOL" ? { ...perp, mark: solMark } : perp),
  });

  it("reads explicit levels from the quote and skips years, percentages, multiples and stray digits", () => {
    expect(extractQuoteTargets("sol to 200")).toEqual([200_000_000n]);
    expect(extractQuoteTargets("btc to 100k by 2027, $150k in 2028")).toEqual([100_000_000_000n, 150_000_000_000n]);
    expect(extractQuoteTargets("nvda above 150, up 20% and 2x my bag")).toEqual([150_000_000n]);
    expect(extractQuoteTargets("btc 65,000 or $0.25")).toEqual([65_000_000_000n, 250_000n]);
    expect(extractQuoteTargets("eth to 2000 and doge to 1, 3 friends agree")).toEqual([2_000_000_000n, 1_000_000n]);
    expect(extractQuoteTargets("lol jensen's cooking again, gpt5 4pm")).toEqual([]);
  });

  it("never pairs a bullish level with a strike already under the mark or away from the quoted level", () => {
    const below = solHit("↑ 80", "sol-80", 500_000n);
    for (const quote of ["sol to 200", "sol is going up"]) {
      expect(offered(decide({ ...sol, quote }, withSol([below]))).basket.legs).toMatchObject([{ kind: "perp", symbol: "SOL" }]);
    }
    const legs = offered(decide({ ...sol, quote: "sol $200 easy" }, withSol([below, solHit("↑ 150", "sol-150", 490_000n), solHit("↑ 200", "sol-200")])))
      .basket.legs;
    expect(legs).toMatchObject([{ kind: "perp", symbol: "SOL" }, { kind: "event", marketId: "sol-200", strike: "$200" }]);
    expect(offered(decide({ ...sol, quote: "sol going up" }, withSol([below, solHit("↑ 150", "sol-150")]))).basket.legs)
      .toMatchObject([{ kind: "perp" }, { kind: "event", marketId: "sol-150" }]);
  });

  it("pairs no event leg when a quoted level lost its leading digits", () => {
    expect(hasTruncatedTarget("dip to ,500")).toBe(true);
    expect(hasTruncatedTarget("eth to $,500,000")).toBe(true);
    expect(hasTruncatedTarget("btc 65,000 or $1,500")).toBe(false);
    expect(hasTruncatedTarget("sol, 200 easy")).toBe(false);
    const dips = [solHit("↓ 120", "sol-120"), solHit("↓ 130", "sol-130")];
    const quote = "sol gonna dip to ,500";
    expect(offered(decide({ ...sol, direction: "down", quote }, withSol(dips))).basket.legs)
      .toMatchObject([{ kind: "perp", side: "short" }]);
    expect(rankPriceMarkets(dips, instrument("SOL"), "down", "weeks", now, { mark: solMark, quote })).toEqual([]);
    expect(rankPriceMarkets(dips, instrument("SOL"), "down", "weeks", now, { mark: solMark, quote: "sol dips" }))
      .not.toEqual([]);
  });

  it("never pairs a take with a strike already in the money, even one just past spot", () => {
    const spot = 100_000_000n;
    const ids = (direction: "up" | "down", quote: string, events: EventMarket[]) =>
      rankPriceMarkets(events, instrument("SOL"), direction, "weeks", now, { mark: spot, quote }).map((m) => m.marketId).sort();
    expect(ids("up", "sol pumps hard", [solHit("↑ 98", "sol-98", 500_000n), solHit("↑ 100", "sol-100"), solHit("↑ 102", "sol-102")]))
      .toEqual(["sol-100", "sol-102"]);
    expect(ids("down", "sol dumps", [solHit("↓ 102", "sol-102", 500_000n), solHit("↓ 100", "sol-100"), solHit("↓ 98", "sol-98")]))
      .toEqual(["sol-100", "sol-98"]);
    // BTC "above $60,000" with spot 2% over it already pays; at spot $59,859 it is still a bet.
    const above = (mark: bigint) => rankPriceMarkets(catalog.events, instrument("BTC"), "up", "week", now, { mark, quote: "btc rips" })
      .map((m) => m.marketId);
    expect(above(61_200_000_000n)).not.toContain("POLY-7425153");
    expect(above(61_200_000_000n)).toContain("POLY-7425155");
    expect(above(59_859_000_000n)).toContain("POLY-7425153");
  });

  it("keeps a bearish strike at or under the mark", () => {
    const legs = (events: EventMarket[]) =>
      offered(decide({ ...sol, direction: "down", quote: "sol is cooked" }, withSol(events))).basket.legs;
    expect(legs([solHit("↓ 160", "sol-160", 500_000n)])).toMatchObject([{ kind: "perp", side: "short" }]);
    expect(legs([solHit("↓ 160", "sol-160", 500_000n), solHit("↓ 120", "sol-120")]))
      .toMatchObject([{ kind: "perp" }, { kind: "event", marketId: "sol-120", condition: "hit_down" }]);
  });
});

describe("Call", () => {
  const paired = offered(decide()).basket;

  it("re-quotes the same legs, one lot and the minimum order, with the original lifetime", () => {
    const asOf = now + 1_000;
    const fresh: Catalog = {
      asOf,
      instruments: catalog.instruments,
      perps: catalog.perps.map((market) => market.symbol === "NVDA" ? { ...market, mark: 160_000_000n } : market),
      events: catalog.events.map((market) => market.marketId === "POLY-7335898"
        ? { ...market, buyYesPriceUsd: 480_000n, yesAsks: [{ price: 480_000n, contractsMicro: 100_000_000n }] }
        : market),
    };
    const result = requote(paired, fresh, asOf);
    expect(result.kind).toBe("basket");
    if (result.kind !== "basket") throw new Error(result.reason);
    expect(result.basket).toMatchObject({
      offeredAt: now,
      legs: [{ symbol: "NVDA", mark: 160_000_000n, numBaseLots: 1n }, {
        marketId: "POLY-7335898", deposit: 5_000_000n, averagePrice: 480_000n,
      }],
    });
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
    // Same ids, but a different question, template or window: never repriced.
    for (const changes of [
      { title: "↑ $180" }, { eventTitle: "What will NVIDIA (NVDA) hit in January 2027?" }, { category: "crypto" },
      { closesAt: now + 45 * day + 1 },
    ]) {
      expect(requote(paired, { ...catalog, events: events(changes) }, now)).toEqual({
        kind: "none", reason: "market_changed",
      });
    }
    expect(requote(paired, { ...catalog, events: events({ closesAt: now + 45 * day }) }, now).kind).toBe("basket");
    expect(requote(paired, { ...catalog, asOf: now - 60_001 }, now)).toEqual({ kind: "none", reason: "stale_prices" });
    // Expired once the lifetime has passed, at exactly the lifetime.
    expect(requote(paired, { ...catalog, asOf: now + day - 1 }, now + day - 1).kind).toBe("basket");
    expect(requote(paired, { ...catalog, asOf: now + day }, now + day)).toEqual({ kind: "none", reason: "expired" });
    // A dearer lot still requotes; the call's own amount is what it has to cover.
    const perps = catalog.perps.map((market) =>
      market.symbol === "NVDA" ? { ...market, mark: 10_000_000_000n } : market);
    const dearer = requote(paired, { ...catalog, perps }, now);
    if (dearer.kind !== "basket") throw new Error(dearer.reason);
    // A $10.11 lot beside the $5 kicker needs $15.11.
    expect(sizeBasket(dearer.basket, 15n * MICRO_PER_USD)).toEqual({ kind: "below_minimum", minimumMicros: 15_110_000n });
  });

  it("keeps either kind of leg, and the survivor takes the whole amount", () => {
    const perp = keepOnly(paired, "perp")!;
    expect(perp).toEqual({ ...paired, legs: [paired.legs[0]] });
    expect(requote(perp, catalog, now)).toEqual({ kind: "basket", basket: perp });
    const event = keepOnly(paired, "event")!;
    expect(event).toEqual({ ...paired, legs: [paired.legs[1]] });
    expect(renderOffer(event).chatLines).toEqual(["yes on nvda. card's below. call?"]);
    expect(renderOffer(event).card.lines.at(-2)).toBe("min $5");
    expect(sizeBasket(event, 20n * MICRO_PER_USD)).toMatchObject({ kind: "sized", spentMicros: 20_000_000n });
    expect(keepOnly(event, "event")).toBe(event);
    expect(keepOnly(event, "perp")).toBeUndefined();
  });
});

describe("event offer horizon", () => {
  const market = (closesAt: number): EventMarket => ({
    ...recordedEvent("POLY-7335898"), closesAt, buyYesPriceUsd: 470_000n, sellYesPriceUsd: 400_000n,
    yesAsks: [{ price: 470_000n, contractsMicro: 100_000_000n }],
  });
  const belief: EventBelief = {
    kind: "event", id: "claim", groupId: "g", memberId: "sam", messageIds: ["1"],
    quote: "anthropic hits a $1.75T valuation", claim: "Anthropic is valued at $1.75T or more", stance: "yes",
    topics: ["Anthropic", "valuation"], horizon: "months", confidence: "medium", tell: null, at: now,
  };
  const summary = (closesAt: number) => {
    const leg = quoteClaim(market(closesAt), "yes");
    if (!leg) throw new Error("Expected a leg");
    const basket: Basket = { belief, instrument: null, offeredAt: now, legs: [leg] };
    return renderOffer(basket).card.lines[1];
  };

  it("names the month and year of an event leg closing more than a year out", () => {
    expect(summary(Date.parse("2028-11-08T05:00:00Z"))).toBe("says it happens · by nov 2028 · medium");
    expect(summary(now + 365 * day + 1)).toMatch(/^says it happens · by [a-z]{3} \d{4} · medium$/);
    expect(summary(now + 365 * day)).toBe("says it happens · a few months · medium");
  });

  it("writes a threshold market into its event's blank, on the card and in the lead-in", () => {
    const blanked = { ...market(now + 30 * day), eventTitle: "Will Anthropic's valuation hit __ by December 31?", title: "↑$1.75T" };
    const leg = quoteClaim(blanked, "yes");
    if (!leg) throw new Error("Expected a leg");
    expect(leg.description).toBe("Will Anthropic's valuation hit $1.75T by December 31?");
    const text = renderOffer({ belief, instrument: null, offeredAt: now, legs: [leg] });
    expect(text.chatLines).toEqual(["yes on anthropic's valuation hit $1.75t by december 31. card's below. call?"]);
    expect(text.card.lines.slice(2)).toEqual([
      "yes 47¢ · Will Anthropic's valuation hit $1.75T by December 31?", "min $5", "at $20: right +$21 · flat -$20 · max loss $20",
    ]);
    expect(text.card.lines.join("\n")).not.toContain("__");
    const three = quoteClaim({ ...blanked, eventTitle: "Will BTC dip to ___ in December?", title: "↓ $80K" }, "yes");
    expect(three?.description).toBe("Will BTC dip to $80K in December?");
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

  it.each(["up", "down"] as const)(
    "quotes %s lots exactly and sizes whole lots inside the amount across seeded prices, decimals and amounts",
    (direction) => {
      let state = 42;
      const random = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0);
      const cent = 10_000n;
      for (let trial = 0; trial < 600; trial++) {
        const mark = 1n + BigInt(random() % 100_000_000) * BigInt(trial % 2 === 0 ? 1 : 10_000);
        const baseLotsDecimals = random() % 17;
        const takerFee = BigInt(random() % 5_000);
        const amount = BigInt(random() % 30_000_000);
        const tickSize = 1 + (random() >>> 16) % 100;
        const confidence = (["high", "medium", "low"] as const)[random() % 3]!;
        const tell = (random() >>> 16) % 2 ? "idk" : null;
        const prices: Catalog = {
          ...catalog,
          events: [],
          perps: [{ symbol: "NVDA", marketStatus: "active", baseLotsDecimals, tickSize,
            takerFee, isolatedOnly: false, mark }],
        };
        const result = decideOffer({ ...thread, direction, confidence, tell }, [], prices, now);
        const lotsPerBase = 10n ** BigInt(baseLotsDecimals);
        const tick = BigInt(tickSize) * lotsPerBase;
        const upperPrice = (mark * 101n + 100n * tick - 1n) / (100n * tick) * tick;
        const limit = direction === "up" ? upperPrice : mark * 99n / (100n * tick) * tick;
        const denominator = lotsPerBase * 1_000_000n;
        const numerator = upperPrice * (1_000_000n + 2n * takerFee);
        if (limit === 0n) {
          expect(result).toEqual({ kind: "none", reason: "no_market" });
          continue;
        }
        // Money never decides the offer: any confidence or tell gets the same quote.
        const [lot] = offered(result).basket.legs;
        if (lot?.kind !== "perp") throw new Error("Expected a perp leg");
        expect(lot.priceLimit).toBe(limit);
        // The fewest lots that cost a cent, at their exact cost rounded up to the micro-dollar.
        expect(lot.numBaseLots * numerator).toBeGreaterThanOrEqual(cent * denominator);
        if (lot.numBaseLots > 1n) expect((lot.numBaseLots - 1n) * numerator).toBeLessThan(cent * denominator);
        expect(lot.collateral).toBe(divideUp(lot.numBaseLots * numerator, denominator));

        const sized = sizeBasket(offered(result).basket, amount);
        const minimum = divideUp(divideUp(lot.collateral, lot.numBaseLots), cent) * cent;
        if (amount < minimum) {
          expect(sized).toEqual({ kind: "below_minimum", minimumMicros: minimum });
          continue;
        }
        if (sized.kind !== "sized") throw new Error("Expected a sized basket");
        const [perp] = sized.basket.legs;
        if (perp?.kind !== "perp") throw new Error("Expected a perp leg");
        expect(perp.priceLimit).toBe(limit);
        expect(perp.numBaseLots).toBeGreaterThanOrEqual(1n);
        expect(perp.notional * lotsPerBase).toBeGreaterThanOrEqual(perp.numBaseLots * upperPrice);
        // Collateral covers the lots' true cost, in whole cents, and never passes the amount.
        expect(perp.numBaseLots * numerator).toBeLessThanOrEqual(perp.collateral * denominator);
        expect(perp.collateral % cent).toBe(0n);
        expect(perp.collateral).toBeLessThanOrEqual(amount);
        expect(sized.spentMicros).toBe(perp.collateral);
        // Whole lots, no more than the amount buys at the true cost, and at most 0.01% (or one lot) fewer.
        const most = amount / cent * cent * denominator / numerator;
        expect(perp.numBaseLots).toBeLessThanOrEqual(most);
        expect((most - perp.numBaseLots) * 10_000n).toBeLessThanOrEqual(most + 10_000n);
      }
    },
  );
});

describe("the NO mirror", () => {
  // NVDA's mark is $156.72. Each market is quoted on both sides at 47¢ / 53¢ with depth for the minimum order.
  const quoted = (market: EventMarket): EventMarket => ({
    ...market, buyYesPriceUsd: 470_000n, sellYesPriceUsd: 450_000n, buyNoPriceUsd: 530_000n, sellNoPriceUsd: 510_000n,
    yesAsks: [{ price: 470_000n, contractsMicro: 100_000_000n }], noAsks: [{ price: 530_000n, contractsMicro: 100_000_000n }],
  });
  const hitUp = quoted(recordedEvent("POLY-7335898")); // NVDA hits $176 by dec 31
  const hitDown = quoted(recordedEvent("POLY-7335902")); // NVDA dips to $144 by dec 31
  const closeAbove = (strike: string) => quoted({ ...recordedEvent("POLY-7405315"), marketId: `close-${strike}`, title: strike });
  // NVDA's perp is paused, so the card is the event alone; its mark still places the strike.
  const paused = catalog.perps.map((market) => (market.symbol === "NVDA" ? { ...market, marketStatus: "paused" } : market));
  const bearish = (events: EventMarket[], quote = "nvda is going to crater") =>
    decide({ direction: "down", quote }, { ...catalog, perps: paused, events });

  it("backs a bearish take with NO on a level the price must reach, and says what it pays on", () => {
    const { basket, text } = offered(bearish([hitUp]));
    expect(basket.legs).toMatchObject([{
      kind: "event", condition: "hit_up", outcome: "no", marketId: "POLY-7335898", averagePrice: 530_000n,
      description: "NVDA hits $176 by dec 31", reason: expect.stringMatching(/^pays about \$[\d.]+ if nvda doesn't hit \$176 by dec 31$/),
    }]);
    expect(text.chatLines).toEqual(["no on nvda hits $176 by dec 31. card's below. call?"]);
    expect(text.card.lines[2]).toBe("no 53¢ · NVDA hits $176 by dec 31");
  });

  it("mirrors a threshold only with its strike at or under the mark, so NO pays only on a move down", () => {
    // Closing above $150 is a level NVDA is over now: NO pays only if it falls through.
    expect(offered(bearish([closeAbove("$150")])).basket.legs).toMatchObject([
      { kind: "event", condition: "close_above", outcome: "no", strike: "$150", reason: expect.stringContaining("doesn't close above $150") },
    ]);
    // Closing above $170 is out of the money already: NO would pay with nothing moving, so it says nothing about the take.
    expect(bearish([closeAbove("$170")])).toEqual({ kind: "none", reason: "no_market" });
    // With no mark to place the strike against, no threshold is mirrored; a level to reach still is.
    const unmarked = (events: EventMarket[]) => decide({ direction: "down" }, { ...catalog, perps: [], events });
    expect(unmarked([closeAbove("$150")])).toEqual({ kind: "none", reason: "no_price" });
    expect(offered(unmarked([hitUp])).basket.legs).toMatchObject([{ outcome: "no", condition: "hit_up" }]);
  });

  it("prefers YES on a market that moves the take's way, and never mirrors for a bull", () => {
    expect(offered(bearish([hitUp, hitDown])).basket.legs).toMatchObject([{ marketId: "POLY-7335902", outcome: "yes" }]);
    const nvda = instrument("NVDA");
    expect(priceCandidates([hitUp, hitDown], nvda, "down", "weeks", now, { mark: 156_720_000n })
      .map(({ market, outcome }) => [market.marketId, outcome])).toEqual([["POLY-7335902", "yes"], ["POLY-7335898", "no"]]);
    // A bull never gets NO on a downside level: only YES on the way up.
    expect(priceCandidates([hitUp, hitDown], nvda, "up", "weeks", now, { mark: 156_720_000n })
      .map(({ market, outcome }) => [market.marketId, outcome])).toEqual([["POLY-7335898", "yes"]]);
  });

  it("keeps the band, depth and named-level rules on the NO side", () => {
    // NO at 90¢ is outside 15–85¢.
    const dear = { ...hitUp, buyNoPriceUsd: 900_000n, sellNoPriceUsd: 880_000n, noAsks: [{ price: 900_000n, contractsMicro: 100_000_000n }] };
    expect(bearish([dear])).toEqual({ kind: "none", reason: "no_market" });
    // Not enough NO on the book for the minimum order.
    expect(bearish([{ ...hitUp, noAsks: [{ price: 530_000n, contractsMicro: 1_000_000n }] }])).toEqual({ kind: "none", reason: "no_market" });
    // A level named in the take must be the strike: "under $120" is not "doesn't hit $176".
    expect(bearish([hitUp], "nvda under $120 by new year")).toEqual({ kind: "none", reason: "no_market" });
    // Outside the take's horizon.
    expect(decide({ direction: "down", horizon: "today" }, { ...catalog, perps: paused, events: [hitUp] }).kind).toBe("none");
  });
});
