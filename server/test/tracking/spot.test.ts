// A paper spot holding: recorded at the card's price, valued at the token's live price, folded at the close's.
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Basket, PriceBelief, SpotLeg, SpotMarket } from "../../src/basket/index.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage, decodeBasket, encodeBasket, readBasket } from "../../src/bot/storage.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { openHoldings } from "../../src/tracking/holdings.ts";
import type { HeldSpot } from "../../src/tracking/holdings.ts";
import { createTracker } from "../../src/tracking/tracker.ts";
import type { Poster } from "../../src/tracking/tracker.ts";
import { spotValue } from "../../src/tracking/value.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));
const groupId = "group-1";
const sam = "+14155550001";
const paper = "paper mode. no real money moves.";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";

// One WIF spot buy at $2 a token: each dollar buys half a token (500_000 atomic at 6 decimals).
const spotLeg: SpotLeg = {
  kind: "spot", symbol: "WIF", name: "dogwifhat", mint: WIF, decimals: 6, side: "buy", usdcMicros: usd(1), entryPriceMicros: usd(2),
  estimatedTokensAtomic: 500_000n, reason: "gains if wif goes up",
};
const wif = (priceMicros: bigint | null): SpotMarket => ({
  symbol: "WIF", name: "dogwifhat", mint: WIF, decimals: 6, priceMicros, aliases: ["wif", "dogwifhat"],
});
const noon = Date.parse("2026-12-02T12:00:00Z");

function basket(at: number): Basket {
  const belief: PriceBelief = {
    kind: "price", id: `belief-${at}`, groupId, memberId: sam, messageIds: ["take-1"], quote: "wif sends", subject: "dogwifhat",
    ticker: "WIF", assetClass: "crypto", direction: "up", horizon: "weeks", confidence: "high", tell: null, at,
  };
  return { belief, instrument: { symbol: "WIF", name: "dogwifhat", assetClass: "crypto" }, offeredAt: at, legs: [spotLeg] };
}

function harness() {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets, new ChatIdentities(db));
  let price: bigint | null = usd(2);
  const executor = new PaperExecutor(db, { spots: () => [wif(price)] });
  storage.recordRead(groupId, "imessage", 0);
  members.setName("imessage", sam, "Sam", Date.now());
  const posts: string[] = [];
  const poster: Poster = { stopped: false, update: async (_group, _replyTo, text) => { posts.push(text); return true; } };
  const call = async (dollars: number) => {
    const offerId = "offer-1";
    const offered = basket(Date.now());
    storage.addBelief(offered.belief, Date.now());
    storage.reserveOffer(offerId, offered);
    storage.recordCard(offerId, "card-1", Date.now());
    const confirmationId = wallets.recordConfirmation({
      handle: sam, kind: "basket", ref: offerId, amountMicros: usd(dollars), eventId: `${offerId}:${sam}`, at: Date.now(),
    }).id;
    const outcome = await executor.callBasket({ groupId, offerId, handle: sam, amountMicros: usd(dollars), confirmationId, resumed: false });
    return { offerId, confirmationId, outcome };
  };
  const tracker = () => createTracker({
    db, members, posters: () => poster, logger: { warn: vi.fn() },
    quotes: { perps: () => [], spots: () => [wif(price)], market: async () => ({ kind: "unknown" as const }) },
  });
  return { db, storage, executor, wallets, posts, call, tracker, setPrice: (dollars: number | null) => { price = dollars === null ? null : usd(dollars); } };
}

const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = "UTC"; });
afterAll(() => { process.env.TZ = zone; });
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(noon);
});
afterEach(() => vi.useRealTimers());

describe("spotValue", () => {
  const held: HeldSpot = { kind: "spot", symbol: "WIF", mint: WIF, decimals: 6, tokensAtomic: 5_000_000n, entry: usd(2), usdcMicros: usd(10) };

  it("is the tokens held at the token's price, exactly linear, rounded down", () => {
    expect(spotValue(held, wif(usd(2)))).toBe(usd(10));
    expect(spotValue(held, wif(usd(2.5)))).toBe(usd(12.5));
    expect(spotValue(held, wif(usd(0.2)))).toBe(usd(1));
    expect(spotValue({ ...held, tokensAtomic: 1n }, wif(usd(0.999999)))).toBe(0n);
  });

  it("needs a positive price for that same mint at the same decimals", () => {
    expect(spotValue(held, undefined)).toBeUndefined();
    expect(spotValue(held, wif(null))).toBeUndefined();
    expect(spotValue(held, wif(0n))).toBeUndefined();
    expect(spotValue(held, { ...wif(usd(2)), mint: "So11111111111111111111111111111111111111112" })).toBeUndefined();
    expect(spotValue(held, { ...wif(usd(2)), decimals: 9 })).toBeUndefined();
  });
});

describe("a stored spot offer", () => {
  it("reads back with its amounts as bigints", () => {
    const stored = decodeBasket(encodeBasket(basket(noon)));
    expect(stored.legs[0]).toEqual(spotLeg);
  });
});

describe("a paper spot call", () => {
  it("records the leg sized for the amount at the card's price, and says what it bought", async () => {
    const h = harness();
    const { outcome } = await h.call(10);
    expect(outcome).toEqual({ kind: "done", bought: { legs: [{ name: "buy wif", spentMicros: usd(10) }], gasMicros: 0n } });
    const holdings = openHoldings(h.db, new ExecutionStorage(h.db));
    expect(holdings.map(({ mode, amountMicros, legs }) => ({ mode, amountMicros, legs }))).toEqual([{
      mode: "paper", amountMicros: usd(10),
      legs: [{ kind: "spot", symbol: "WIF", mint: WIF, decimals: 6, tokensAtomic: 5_000_000n, entry: usd(2), usdcMicros: usd(10) }],
    }]);
    expect(readBasket(h.db, "offer-1")?.legs[0]).toEqual(spotLeg);
  });

  it("folds at the close's own price for the mint, before the catalog's", async () => {
    const h = harness();
    const { offerId, confirmationId } = await h.call(10);
    const closeId = h.wallets.recordConfirmation({
      handle: sam, kind: "basket", ref: `close:${confirmationId}`, amountMicros: usd(10), eventId: "close-1", at: Date.now(),
    }).id;
    const close = { groupId, offerId, confirmationId: closeId, openConfirmationId: confirmationId, handle: sam };
    expect(await h.executor.closeBasket({ ...close, spotPrices: new Map([[WIF, usd(2.6)]]) })).toEqual({
      kind: "done", spentMicros: usd(10), proceedsMicros: usd(13), realizedPnlMicros: usd(3),
    });
    // Repeated, it says what the first close recorded.
    expect(await h.executor.closeBasket(close)).toMatchObject({ realizedPnlMicros: usd(3) });
    expect(openHoldings(h.db, new ExecutionStorage(h.db))).toEqual([]);
  });

  it("folds at the catalog's price when the close names none, and closes nothing with no price", async () => {
    const h = harness();
    const { offerId, confirmationId } = await h.call(10);
    const close = { groupId, offerId, confirmationId: 99, openConfirmationId: confirmationId, handle: sam };
    h.setPrice(null);
    expect(await h.executor.closeBasket(close)).toEqual({ kind: "failed" });
    expect(await h.executor.closeBasket({ ...close, spotPrices: new Map([["So11111111111111111111111111111111111111112", usd(80)]]) }))
      .toEqual({ kind: "failed" });
    h.setPrice(1.5);
    expect(await h.executor.closeBasket(close)).toEqual({
      kind: "done", spentMicros: usd(10), proceedsMicros: usd(7.5), realizedPnlMicros: usd(-2.5),
    });
  });
});

describe("tracking a spot holding", () => {
  it("posts the token's move and the member's P&L at its live price", async () => {
    const h = harness();
    await h.call(10);
    const tracker = h.tracker();
    h.setPrice(2.19);
    await tracker.tick();
    expect(h.posts).toEqual([]);
    h.setPrice(2.2);
    await tracker.tick();
    expect(h.posts).toEqual([`sam. wif's up 10% since you called it. you're up $1\n${paper}`]);
  });

  it("stays quiet while the token has no price", async () => {
    const h = harness();
    await h.call(10);
    const tracker = h.tracker();
    h.setPrice(null);
    await tracker.tick();
    expect(h.posts).toEqual([]);
  });
});
