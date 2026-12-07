import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Basket, Belief, EventLeg, PerpLeg, PerpMarket } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import type { ChatTransport } from "../../src/bot/transport.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { openHoldings } from "../../src/tracking/holdings.ts";
import { createTracker, isQuiet } from "../../src/tracking/tracker.ts";
import type { Poster } from "../../src/tracking/tracker.ts";
import { eventValue, parseMarketState, perpValue } from "../../src/tracking/value.ts";
import type { MarketState } from "../../src/tracking/value.ts";
import { basketSubject, resolutionPhrase } from "../../src/tracking/voice.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { readFixture } from "../fixtures/load.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));
/** An open market from each side's [bid, ask] in dollars; null for a side without both. */
const book = (yes: [number, number] | null, no: [number, number] | null = null): MarketState => ({
  kind: "open",
  yes: yes && { bid: usd(yes[0]), ask: usd(yes[1]) },
  no: no && { bid: usd(no[0]), ask: usd(no[1]) },
});
const hour = 3_600_000;
const day = 24 * hour;
const paper = "paper mode. no real money moves.";
const groupId = "group-1";
const sam = "+14155550001";
const maya = "+14155550002";

// A perp of 50 lots at 3 lot decimals: 0.05 NVDA at $100 is $5 in, so each $10 on the mark is $0.50.
const perpLeg: PerpLeg = {
  kind: "perp", symbol: "NVDA", side: "long", numBaseLots: 50n, priceLimit: usd(101), mark: usd(100), notional: usd(5),
  feeReserve: 0n, collateral: usd(5), leverage: 1, reason: "gains if nvda goes up",
};
const nvda = (mark: bigint): PerpMarket => ({
  symbol: "NVDA", marketStatus: "active", baseLotsDecimals: 3, tickSize: 1, takerFee: 0n, isolatedOnly: true, mark,
});
// Ten contracts at the card's 50¢ ask.
const eventLeg: EventLeg = {
  kind: "event", condition: null, marketId: "POLY-1", eventId: "EV-1", eventTitle: "Fed decision in December?",
  title: "25 bps decrease", strike: null, description: "Fed decision in December? — 25 bps decrease", outcome: "yes",
  rulesHash: null, deposit: usd(5), averagePrice: usd(0.5), estimatedContractsMicro: 10_000_000n, estimatedPayout: usd(10),
  closesAt: Date.parse("2026-12-20T00:00:00Z"), reason: "pays about $10",
};

const base = {
  groupId, memberId: sam, messageIds: ["take-1"], quote: "jensen's cooking", horizon: "weeks" as const, confidence: "high" as const, tell: null,
};
function basket(kind: "price" | "event", at: number): Basket {
  const belief: Belief = kind === "price"
    ? { ...base, kind, id: `belief-${at}`, at, subject: "NVIDIA", ticker: null, assetClass: "equity", direction: "up" }
    : { ...base, kind, id: `belief-${at}`, at, claim: "the fed cuts", stance: "yes", topics: ["fed"] };
  return kind === "price"
    ? { belief, instrument: { symbol: "NVDA", name: "NVIDIA", assetClass: "equity" }, offeredAt: at, legs: [perpLeg] }
    : { belief, instrument: null, offeredAt: at, legs: [eventLeg] };
}

function harness() {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets, new ChatIdentities(db));
  const executor = new PaperExecutor(db);
  storage.recordRead(groupId, "imessage", 0);
  const posts: { groupId: string; replyTo: string; text: string }[] = [];
  let sendOk = true;
  const poster: Poster = {
    stopped: false,
    update: async (group, replyTo, text) => {
      posts.push({ groupId: group, replyTo, text });
      return sendOk;
    },
  };
  let mark = usd(100);
  // The card's 50¢ ask is the mid here, so a basket starts at what went in.
  const markets = new Map<string, MarketState>([["POLY-1", book([0.49, 0.51], [0.49, 0.51])]]);
  const market = vi.fn(async (id: string) => markets.get(id) ?? { kind: "unknown" as const });
  const boot = (posterFor = poster) => createTracker({
    db, members, quotes: { perps: () => [nvda(mark)], market }, posters: () => posterFor, logger: { warn: vi.fn() },
  });
  let cards = 0;
  /** A posted card, and calls on it (each member's amount). */
  const card = async (kind: "price" | "event", calls: [handle: string, dollars: number][]) => {
    const offerId = `offer-${++cards}`;
    const offered = basket(kind, Date.now());
    storage.addBelief(offered.belief, Date.now());
    storage.reserveOffer(offerId, offered);
    storage.recordCard(offerId, `card-${cards}`, Date.now());
    for (const [handle, dollars] of calls) {
      const confirmationId = wallets.recordConfirmation({ handle, kind: "basket", ref: offerId, amountMicros: usd(dollars), eventId: `${offerId}:${handle}`, at: Date.now() }).id;
      await executor.callBasket({ groupId, offerId, handle, amountMicros: usd(dollars), confirmationId, resumed: false });
    }
    return { offerId, cardId: `card-${cards}` };
  };
  members.setName("imessage", sam, "Sam", Date.now());
  members.setName("imessage", maya, "maya", Date.now());
  return {
    db, storage, wallets, members, posts, market, boot, card,
    setMark: (dollars: number) => { mark = usd(dollars); },
    setMarket: (id: string, state: MarketState) => markets.set(id, state),
    failSends: () => { sendOk = false; },
  };
}

// 2 Dec 2026, noon on the Mac's clock. Each test pins the time zone so quiet hours are known.
const noon = Date.parse("2026-12-02T12:00:00Z");
const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = "UTC"; });
afterAll(() => { process.env.TZ = zone; });
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(noon);
});
afterEach(() => {
  process.env.TZ = "UTC";
  vi.useRealTimers();
});

describe("valuation", () => {
  const held = { kind: "perp" as const, symbol: "NVDA", numBaseLots: 50n, entry: usd(100), collateral: usd(5) };

  it("values a 1x long and short as collateral plus size × the mark's move, with the side's sign", () => {
    expect(perpValue({ ...held, side: "long" }, nvda(usd(112)))).toBe(usd(5.6));
    expect(perpValue({ ...held, side: "short" }, nvda(usd(112)))).toBe(usd(4.4));
    expect(perpValue({ ...held, side: "short" }, nvda(usd(90)))).toBe(usd(5.5));
  });

  it("floors a perp at zero and needs a mark", () => {
    expect(perpValue({ ...held, side: "long" }, nvda(usd(1)))).toBe(usd(0.05));
    expect(perpValue({ ...held, side: "short" }, nvda(usd(250)))).toBe(0n);
    expect(perpValue({ ...held, side: "long" }, undefined)).toBeUndefined();
    expect(perpValue({ ...held, side: "long" }, { ...nvda(0n), mark: null })).toBeUndefined();
  });

  it("rounds down in integer micro-USD, a loss included", () => {
    // 3 lots × a 5-micro move over 10 lots a unit: +1.5 rounds to +1, −1.5 to −2.
    const tiny = { kind: "perp" as const, symbol: "X", numBaseLots: 3n, entry: 10n, collateral: 100n };
    expect(perpValue({ ...tiny, side: "long" }, { mark: 15n, baseLotsDecimals: 1 })).toBe(101n);
    expect(perpValue({ ...tiny, side: "short" }, { mark: 15n, baseLotsDecimals: 1 })).toBe(98n);
    // 0.333333 contracts at 50¢: 166,666.5 micro-USD rounds down.
    expect(eventValue({ kind: "event", marketId: "m", outcome: "yes", contractsMicro: 333_333n, deposit: 0n },
      book([0.5, 0.5]))).toBe(166_666n);
  });

  it("values an open event leg at the mid of its side's best bid and best ask", () => {
    const market = {
      marketId: "POLY-1", status: "open", result: null, closeTime: noon / 1_000 + 3_600,
      pricing: { buyYesPriceUsd: 520_000, sellYesPriceUsd: 400_000, buyNoPriceUsd: 600_000, sellNoPriceUsd: 480_000 },
    };
    const state = parseMarketState(market, "POLY-1", noon);
    const leg = { kind: "event" as const, marketId: "POLY-1", contractsMicro: 10_000_000n, deposit: usd(5) };
    expect(eventValue({ ...leg, outcome: "yes" }, state)).toBe(usd(4.6));
    expect(eventValue({ ...leg, outcome: "no" }, state)).toBe(usd(5.4));
    // A side with no bid ($0) or no ask ($1, the mirror of no bid on the other side) can't value a leg.
    const oneSided = parseMarketState({ ...market, pricing: { ...market.pricing, sellYesPriceUsd: 0, buyNoPriceUsd: 1_000_000 } }, "POLY-1", noon);
    expect(oneSided).toEqual({ kind: "open", yes: null, no: null });
    expect(eventValue({ ...leg, outcome: "yes" }, oneSided)).toBeUndefined();
  });

  it("can't value another market's reply, or no reply", () => {
    expect(parseMarketState({ marketId: "POLY-2", status: "closed", result: "yes" }, "POLY-1", noon)).toEqual({ kind: "unknown" });
    expect(parseMarketState(undefined, "POLY-1", noon)).toEqual({ kind: "unknown" });
  });
});

// Recorded from Jupiter on 2 Dec 2026 at 19:12 UTC (fixtures/README.md).
describe("Jupiter's recorded markets", () => {
  const recorded = readFixture("jupiter-resolved-markets.json") as Record<string, unknown>;
  const recordedAt = Date.parse("2026-12-02T19:12:00Z");
  const state = (id: string) => parseMarketState(recorded[id], id, recordedAt);
  const leg = (marketId: string, outcome: "yes" | "no") =>
    ({ kind: "event" as const, marketId, outcome, contractsMicro: 10_000_000n, deposit: usd(5) });

  it("reads a market resolved yes: the yes side won $1 a contract, the no side lost", () => {
    expect(state("POLY-3380923")).toEqual({ kind: "resolved", result: "yes" });
    expect(eventValue(leg("POLY-3380923", "yes"), state("POLY-3380923"))).toBe(usd(10));
    expect(eventValue(leg("POLY-3380923", "no"), state("POLY-3380923"))).toBe(0n);
  });

  it("reads a market resolved no, before its close time: the no side won, the yes side lost", () => {
    expect(state("POLY-7484430")).toEqual({ kind: "resolved", result: "no" });
    expect(eventValue(leg("POLY-7484430", "no"), state("POLY-7484430"))).toBe(usd(10));
    expect(eventValue(leg("POLY-7484430", "yes"), state("POLY-7484430"))).toBe(0n);
  });

  it("can't value a market past its close time that hasn't resolved, though it still reads open with prices", () => {
    expect(state("POLY-3380921")).toEqual({ kind: "unknown" });
    expect(eventValue(leg("POLY-3380921", "no"), state("POLY-3380921"))).toBeUndefined();
  });

  it("reads an open market with one-sided books as open, with neither side able to value a leg", () => {
    expect(state("POLY-3215006")).toEqual({ kind: "open", yes: null, no: null });
  });
});

describe("paper holdings", () => {
  it("are recorded at call time: the card's legs sized for the called amount, at the card's prices", async () => {
    const h = harness();
    await h.card("price", [[sam, 10]]);
    await h.card("event", [[maya, 7.5]]);
    const holdings = openHoldings(h.db, new ExecutionStorage(h.db));
    expect(holdings.map(({ mode, handle, amountMicros, legs }) => ({ mode, handle, amountMicros, legs }))).toEqual([
      { mode: "paper", handle: sam, amountMicros: usd(10), legs: [
        { kind: "perp", symbol: "NVDA", side: "long", numBaseLots: 100n, entry: usd(100), collateral: usd(10) },
      ] },
      { mode: "paper", handle: maya, amountMicros: usd(7.5), legs: [
        { kind: "event", marketId: "POLY-1", outcome: "yes", contractsMicro: 15_000_000n, deposit: usd(7.5) },
      ] },
    ]);
  });
});

describe("triggers", () => {
  it("posts at exactly 10% of what went in, and not at 9.99%", async () => {
    const h = harness();
    const { cardId } = await h.card("price", [[sam, 5]]);
    const tracker = h.boot();
    h.setMark(109.99);
    await tracker.tick();
    expect(h.posts).toEqual([]);
    h.setMark(110);
    await tracker.tick();
    expect(h.posts).toEqual([{ groupId, replyTo: cardId, text: `sam. nvda's up 10% since you called it. you're up $0.50\n${paper}` }]);
  });

  it("never posts in a member's DM with Bluff, beside a group's update on the same tick", async () => {
    const h = harness();
    const { cardId } = await h.card("price", [[sam, 5]]);
    // The same kind of basket, held from sam's DM.
    const dm = "dm:imessage:+14155550001";
    const offered = basket("price", Date.now() + 1);
    const inDm = { ...offered, belief: { ...offered.belief, groupId: dm, id: "belief-dm" } };
    h.storage.recordRead(dm, "imessage", 0);
    h.storage.addBelief(inDm.belief, Date.now());
    h.storage.reserveOffer("offer-dm", inDm);
    h.storage.recordCard("offer-dm", "card-dm", Date.now());
    const confirmationId = h.wallets.recordConfirmation({
      handle: sam, kind: "basket", ref: "offer-dm", amountMicros: usd(5), eventId: "offer-dm:sam", at: Date.now(),
    }).id;
    await new PaperExecutor(h.db).callBasket({ groupId: dm, offerId: "offer-dm", handle: sam, amountMicros: usd(5), confirmationId, resumed: false });
    const tracker = h.boot();
    h.setMark(120);
    await tracker.tick();
    expect(h.posts.map((post) => [post.groupId, post.replyTo])).toEqual([[groupId, cardId]]);
  });

  it("posts once a day per basket, and measures from the last update", async () => {
    const h = harness();
    await h.card("price", [[sam, 5]]);
    const tracker = h.boot();
    h.setMark(110);
    await tracker.tick();
    h.setMark(122);
    vi.setSystemTime(noon + day - 60_000);
    await tracker.tick();
    expect(h.posts).toHaveLength(1);
    // A day on, $6.10 is $0.60 off the $5.50 reference.
    vi.setSystemTime(noon + day);
    await tracker.tick();
    expect(h.posts.at(-1)?.text).toBe(`sam. nvda's up 22% since you called it. you're up $1.10\n${paper}`);
  });

  it("resets the reference after an update", async () => {
    const h = harness();
    await h.card("price", [[sam, 5]]);
    const tracker = h.boot();
    h.setMark(110);
    await tracker.tick();
    // 2 days on at $101: $0.45 off the $5.50 reference, short of the $0.50 a move needs.
    vi.setSystemTime(noon + 2 * day);
    h.setMark(101);
    await tracker.tick();
    expect(h.posts).toHaveLength(1);
    h.setMark(99.99);
    await tracker.tick();
    expect(h.posts.at(-1)?.text).toBe(`sam. nvda's flat since you called it. you're down $0.01\n${paper}`);
  });

  it("posts a resolution right away, within the day of a move, and says it once", async () => {
    const h = harness();
    await h.card("event", [[sam, 5]]);
    const tracker = h.boot();
    await tracker.tick();
    vi.setSystemTime(noon + 60_000);
    h.setMarket("POLY-1", book([0.44, 0.46]));
    await tracker.tick();
    expect(h.posts.at(-1)?.text).toBe(`sam. your "25 bps decrease" bet is down 10% since you called it. you're down $0.50\n${paper}`);
    vi.setSystemTime(noon + hour);
    h.setMarket("POLY-1", { kind: "resolved", result: "yes" });
    await tracker.tick();
    expect(h.posts.at(-1)?.text).toBe(`25 bps decrease. sam, you called it. you're up $5\n${paper}`);
    h.market.mockClear();
    vi.setSystemTime(noon + 3 * day);
    await tracker.tick();
    expect(h.posts).toHaveLength(2);
    // A resolved basket's market isn't read again.
    expect(h.market).not.toHaveBeenCalled();
  });

  it("doesn't count the spread paid to get in as a move, and posts a true 10% move of the mid", async () => {
    const h = harness();
    // Ten contracts bought at the 50¢ ask, with a 10¢ spread: the mid is 45¢, already 10% under.
    h.setMarket("POLY-1", book([0.4, 0.5]));
    await h.card("event", [[sam, 5]]);
    const tracker = h.boot();
    await tracker.tick();
    vi.setSystemTime(noon + 5 * 60_000);
    await tracker.tick();
    expect(h.posts).toEqual([]);
    vi.setSystemTime(noon + 10 * 60_000);
    h.setMarket("POLY-1", book([0.35, 0.45]));
    await tracker.tick();
    expect(h.posts.map(({ text }) => text)).toEqual([`sam. your "25 bps decrease" bet is down 20% since you called it. you're down $1\n${paper}`]);
  });

  it("skips a basket while its side is missing a bid or an ask", async () => {
    const h = harness();
    await h.card("event", [[sam, 5]]);
    const tracker = h.boot();
    await tracker.tick();
    // Valued at nothing, this would be down 100%.
    h.setMarket("POLY-1", book(null, [0.49, 0.51]));
    vi.setSystemTime(noon + 60_000);
    await tracker.tick();
    expect(h.posts).toEqual([]);
    h.setMarket("POLY-1", book([0.44, 0.46]));
    vi.setSystemTime(noon + 2 * 60_000);
    await tracker.tick();
    expect(h.posts).toHaveLength(1);
  });

  it("holds everything from 11pm to 9am on the Mac's own time zone", async () => {
    // 10:59pm and 8:30am in Los Angeles are 6:59am and 4:30pm in UTC: the Mac's zone decides.
    const [beforeEleven, halfEight] = [Date.parse("2026-12-03T06:59:59Z"), Date.parse("2026-12-03T16:30:00Z")];
    expect([isQuiet(beforeEleven), isQuiet(halfEight)]).toEqual([true, false]);
    process.env.TZ = "America/Los_Angeles";
    expect([isQuiet(beforeEleven), isQuiet(halfEight)]).toEqual([false, true]);
    const lateEvening = Date.parse("2026-12-03T07:30:00Z");
    const h = harness();
    await h.card("event", [[sam, 5]]);
    const tracker = h.boot();
    vi.setSystemTime(lateEvening);
    h.setMarket("POLY-1", { kind: "resolved", result: "no" });
    await tracker.tick();
    vi.setSystemTime(Date.parse("2026-12-03T16:59:00Z"));
    await tracker.tick();
    expect(h.posts).toEqual([]);
    expect(h.market).not.toHaveBeenCalled();
    // 9am in Los Angeles.
    vi.setSystemTime(Date.parse("2026-12-03T17:00:00Z"));
    await tracker.tick();
    expect(h.posts.map(({ text }) => text)).toEqual([`it resolved no. sam, you're down $5\n${paper}`]);
  });

  it("never posts an update twice across a restart, and never retries a failed send", async () => {
    const h = harness();
    await h.card("price", [[sam, 5]]);
    await h.card("event", [[sam, 5]]);
    h.failSends();
    h.setMark(110);
    h.setMarket("POLY-1", { kind: "resolved", result: "yes" });
    const first = h.boot();
    await first.tick();
    expect(h.posts).toHaveLength(2);
    await first.stop();
    const second = h.boot();
    await second.tick();
    vi.setSystemTime(noon + hour);
    await second.tick();
    expect(h.posts).toHaveLength(2);
  });
});

describe("messages", () => {
  it("puts a card's tailers in one message, the percent on their baskets together", async () => {
    const h = harness();
    const { cardId } = await h.card("price", [[sam, 5], [maya, 10]]);
    h.setMark(112);
    await h.boot().tick();
    expect(h.posts).toEqual([{ groupId, replyTo: cardId, text: `nvda's up 12% since the call. sam +$0.60, maya +$1.20\n${paper}` }]);
  });

  it("names an all-event basket by its outcome in quotes, for several members too", async () => {
    const h = harness();
    await h.card("event", [[sam, 5], [maya, 10]]);
    const tracker = h.boot();
    await tracker.tick();
    vi.setSystemTime(noon + 60_000);
    h.setMarket("POLY-1", book([0.55, 0.57]));
    await tracker.tick();
    expect(h.posts.map(({ text }) => text)).toEqual([`your "25 bps decrease" bets are up 12% since the call. sam +$0.60, maya +$1.20\n${paper}`]);
  });

  it("cuts a bet's name at 40 characters on a word, and keeps the ticker for a basket with a perp", () => {
    const event = (leg: Partial<EventLeg>): Basket => ({ ...basket("event", noon), legs: [{ ...eventLeg, ...leg }] });
    const question = "Will Predict.fun launch a token by November 30, 2026?";
    expect(basketSubject(event({ title: question, eventTitle: question }))).toEqual({ bet: "will predict.fun launch a token" });
    expect(basketSubject(event({ title: "x".repeat(45) }))).toEqual({ bet: "x".repeat(40) });
    // A price market's title is its strike: the card's condition names the bet.
    expect(basketSubject(event({ condition: "above", title: "$200", description: "NVDA above $200 on Dec 20" })))
      .toEqual({ bet: "nvda above $200 on dec 20" });
    expect(basketSubject({ ...basket("price", noon), legs: [perpLeg, eventLeg] })).toEqual({ ticker: "nvda" });
  });

  it("says one member's move down, rounding the loss up to the cent", async () => {
    const h = harness();
    await h.card("price", [[sam, 5]]);
    h.setMark(88.9999);
    await h.boot().tick();
    expect(h.posts[0]?.text).toBe(`sam. nvda's down 11% since you called it. you're down $0.56\n${paper}`);
  });

  it("lists each member's result when a resolution has tailers", async () => {
    const h = harness();
    await h.card("event", [[sam, 5], [maya, 7.5]]);
    h.setMarket("POLY-1", { kind: "resolved", result: "no" });
    await h.boot().tick();
    expect(h.posts.map(({ text }) => text)).toEqual([`it resolved no. sam -$5, maya -$7.50\n${paper}`]);
  });

  it("names the outcome the market names, else says how it resolved", () => {
    expect(resolutionPhrase(eventLeg, "yes")).toBe("25 bps decrease");
    expect(resolutionPhrase(eventLeg, "no")).toBe("it resolved no");
    expect(resolutionPhrase({ ...eventLeg, title: eventLeg.eventTitle }, "yes")).toBe("it resolved yes");
    // A price template's title is its strike, not an outcome.
    expect(resolutionPhrase({ ...eventLeg, condition: "above", title: "$200" }, "yes")).toBe("it resolved yes");
  });

  it("carries the event's subject when the market title is only a threshold", () => {
    const anthropic = { ...eventLeg, eventTitle: "Will Anthropic's valuation hit __ by December 31?", title: "↑$1.75T" };
    expect(resolutionPhrase(anthropic, "yes")).toBe("anthropic's valuation hit $1.75t by december 31");
    expect(resolutionPhrase(anthropic, "no")).toBe("it resolved no");
    const subject = basketSubject({ ...basket("event", noon), legs: [anthropic] });
    expect(subject).toEqual({ bet: "anthropic's valuation hit $1.75t" });
    expect("bet" in subject && subject.bet.endsWith(" by")).toBe(false);
    const rate = { ...eventLeg, eventTitle: "November Unemployment Rate", title: "4.2%" };
    expect(resolutionPhrase(rate, "yes")).toBe("november unemployment rate 4.2%");
  });

  it("uses Bluff's member record for names, and a live basket has no paper label", async () => {
    const h = harness();
    const { offerId, cardId } = await h.card("price", []);
    const execution = new ExecutionStorage(h.db);
    const confirmationId = h.wallets.recordConfirmation({ handle: maya, kind: "basket", ref: offerId, amountMicros: usd(5), eventId: "live", at: noon }).id;
    execution.claimRun(confirmationId, "test", noon);
    // The plan sized the perp at a $100 mark; the open filled 50 lots for $5.
    execution.savePlan(confirmationId, { kind: "plan", steps: [], legs: [perpLeg], gasMicros: 0n, needLamports: 0n }, noon);
    execution.addStep({ reservationId: 1, confirmationId, kind: "phoenix_open", legIndex: 0, at: noon, detail: {
      position: { handle: maya, venue: "phoenix", market: "NVDA", side: "long", childIndex: 1, size: "50", spentMicros: "5000000" },
    } });
    execution.updateStep(1, { signature: "sig-1", landing: "landed" }, noon);
    execution.openPosition(1, "sig-1", "open", noon);
    h.members.setName("imessage", maya, "Maya", noon);
    h.setMark(90);
    await h.boot().tick();
    expect(h.posts).toEqual([{ groupId, replyTo: cardId, text: "maya. nvda's down 10% since you called it. you're down $0.50" }]);
  });

  it("replies to the card through the chat loop's pacing", async () => {
    const h = harness();
    const { cardId } = await h.card("price", [[sam, 5]]);
    const sent: { text: string; replyTo?: string }[] = [];
    const transport: ChatTransport = {
      app: "imessage", cardFormat: "text", limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
      send: async (_group, text, { replyTo }) => { sent.push({ text, replyTo }); return `bluff-${sent.length}`; },
      react: async () => {}, typing: async () => {},
    };
    const loop = createChatLoop({
      transport, storage: h.storage, members: h.members, identities: new ChatIdentities(h.db), wallets: h.wallets,
      executor: new PaperExecutor(h.db), catalog: recordedCatalog(), readBeliefs: async () => [], readMarkets: async () => [],
      logger: { warn: vi.fn(), info: vi.fn() }, random: () => 0,
    });
    h.setMark(112);
    await h.boot(loop).tick();
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([{ text: `sam. nvda's up 12% since you called it. you're up $0.60\n${paper}`, replyTo: cardId }]);
    await loop.stop();
  });
});
