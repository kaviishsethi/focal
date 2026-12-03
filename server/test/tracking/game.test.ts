// The tracker's social game: due roasts, said once as replies to the take, and locked wagers decided
// from the marks, said, and billed as a split whose readback is the outcome line.
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Basket, Belief, EventLeg, PerpLeg, PerpMarket } from "../../src/basket/index.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage, variantId } from "../../src/bot/storage.ts";
import { LoserPaysStorage } from "../../src/loser-pays/index.ts";
import { horizonDeadline, SocialStorage } from "../../src/social/index.ts";
import { SplitStorage } from "../../src/split/index.ts";
import { createTracker } from "../../src/tracking/tracker.ts";
import type { Poster } from "../../src/tracking/tracker.ts";
import type { MarketState } from "../../src/tracking/value.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));
const groupId = "group-1";
const sam = "+14155550001";
const maya = "+14155550002";
const noon = Date.parse("2026-12-02T12:00:00Z");
const nvda = (mark: bigint): PerpMarket => ({
  symbol: "NVDA", marketStatus: "active", baseLotsDecimals: 3, tickSize: 1, takerFee: 0n, isolatedOnly: true, mark,
});

function harness() {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets);
  const social = new SocialStorage(db);
  const loserPays = new LoserPaysStorage(db);
  const splits = new SplitStorage(db);
  storage.recordRead(groupId, "imessage", 0);
  members.setName(sam, "Sam", noon);
  members.setName(maya, "maya", noon);
  const said: { text: string; replyTo?: string; id: string }[] = [];
  const updates: { text: string; replyTo: string }[] = [];
  const poster: Poster = {
    stopped: false,
    update: async (_group, replyTo, text) => {
      updates.push({ text, replyTo });
      return true;
    },
    announce: async (_group, text, replyTo) => {
      const id = `bluff-${said.length + 1}`;
      said.push({ text, replyTo, id });
      return id;
    },
  };
  let mark = usd(100);
  let market: MarketState = { kind: "unknown" };
  // When Phoenix observed the mark; by default, as it's read.
  let markAsOf: number | undefined;
  const tracker = createTracker({
    db, members, quotes: { perps: () => [nvda(mark)], marksAsOf: (now) => markAsOf ?? now, market: async () => market },
    posters: () => poster,
    logger: { warn: vi.fn() }, social, loserPays, splits,
  });
  const executor = new PaperExecutor(db);
  let cards = 0;
  /** A posted card with one perp leg on `side`, and each member's paper call on it ("fade" calls its other side). */
  const card = async (
    side: "long" | "short", beliefId: string, calls: [handle: string, dollars: number, fade?: "fade"][], legs: readonly EventLeg[] = [],
  ) => {
    const offerId = `offer-${++cards}`;
    const cardId = `card-${cards}`;
    const perp = perpBasket(side, beliefId);
    const extra = legs.reduce((sum, leg) => sum + leg.deposit, 0n);
    const offered: Basket = { ...perp, legs: [...perp.legs, ...legs], budget: perp.budget + extra, maxLoss: perp.maxLoss + extra };
    storage.addBelief(offered.belief, noon);
    storage.reserveOffer(offerId, offered);
    storage.recordCard(offerId, cardId, noon);
    for (const [handle, dollars, fade] of calls) {
      const ref = fade ? variantId("fade", `${offerId}-${handle}`) : offerId;
      if (fade) storage.reserveVariant(ref, { offerId, offeredAt: noon, messageId: cardId }, handle, perpBasket(side === "long" ? "short" : "long", beliefId));
      const confirmationId = wallets.recordConfirmation({ handle, kind: "basket", ref, amountMicros: usd(dollars), eventId: `${ref}:${handle}`, at: noon }).id;
      await executor.callBasket({ groupId, offerId: ref, handle, amountMicros: usd(dollars), confirmationId, resumed: false });
    }
    return { offerId, cardId };
  };
  return {
    db, storage, social, loserPays, splits, said, updates, tracker, card, setMark: (dollars: number, asOf?: number) => {
      mark = usd(dollars);
      markAsOf = asOf;
    },
    setMarket: (state: MarketState) => { market = state; },
  };
}

// 50 lots at 3 lot decimals: 0.05 NVDA at $100 is $5 in, so each $10 on the mark is $0.50.
function perpBasket(side: "long" | "short", beliefId: string): Basket {
  const leg: PerpLeg = {
    kind: "perp", symbol: "NVDA", side, numBaseLots: 50n, priceLimit: usd(side === "long" ? 101 : 99), mark: usd(100), notional: usd(5),
    feeReserve: 0n, collateral: usd(5), leverage: 1, reason: side === "long" ? "gains if nvda goes up" : "gains if nvda goes down",
  };
  const belief: Belief = {
    kind: "price", id: beliefId, groupId, memberId: sam, messageIds: [`take-${beliefId}`], quote: "nvda", subject: "NVIDIA", ticker: null,
    assetClass: "equity", direction: side === "long" ? "up" : "down", horizon: "weeks", confidence: "medium", tell: null, at: noon,
  };
  return { belief, instrument: { symbol: "NVDA", name: "NVIDIA", assetClass: "equity" }, offeredAt: noon, legs: [leg], budget: usd(5), maxLoss: usd(5) };
}

// Ten contracts at a 50¢ ask: $5 in.
const fedLeg: EventLeg = {
  kind: "event", condition: null, marketId: "POLY-1", eventId: "EV-1", eventTitle: "Fed decision in December?",
  title: "25 bps decrease", strike: null, description: "Fed decision in December? — 25 bps decrease", outcome: "yes",
  rulesHash: null, deposit: usd(5), averagePrice: usd(0.5), estimatedContractsMicro: 10_000_000n, estimatedPayout: usd(10),
  closesAt: Date.parse("2026-12-20T00:00:00Z"), reason: "pays about $10",
};
const openFed: MarketState = { kind: "open", yes: { bid: usd(0.49), ask: usd(0.51) }, no: { bid: usd(0.49), ask: usd(0.51) } };

const paper = "paper mode. no real money moves.";

const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = "UTC"; });
afterAll(() => { process.env.TZ = zone; });
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(noon);
});
afterEach(() => vi.useRealTimers());

describe("roasts", () => {
  it("roasts a belief that moved 10% against it, once, as a reply to the take", async () => {
    const h = harness();
    h.storage.addBelief({
      kind: "price", id: "b-1", groupId, memberId: sam, messageIds: ["take-1"], quote: "nvda rips", subject: "NVIDIA", ticker: null,
      assetClass: "equity", direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: noon,
    }, noon);
    h.social.recordSnapshot({
      beliefId: "b-1", groupId, memberId: sam, kind: "price", quote: "nvda rips", symbol: "NVDA", direction: "up", claim: null, stance: null,
      marketId: null, entryMarkMicros: usd(100), horizon: "weeks", at: noon, deadlineAt: horizonDeadline(noon, "weeks"), called: false,
    });
    h.setMark(89);
    await h.tracker.tick();
    await h.tracker.tick();
    expect(h.said).toEqual([{
      text: "sam. you said nvda rips. it's down 11%. good thing you didn't put a dollar on it.", replyTo: "take-1", id: "bluff-1",
    }]);
    expect(h.social.hasRoast("b-1")).toBe(true);
  });

  it("gives a mixed basket's price take the move and the basket so far while its event leg is open, never a verdict", async () => {
    const snapshot = (beliefId: string) => ({
      beliefId, groupId, memberId: sam, kind: "price" as const, quote: "nvda", symbol: "NVDA", direction: "up" as const, claim: null,
      stance: null, marketId: null, entryMarkMicros: usd(100), horizon: "weeks" as const, at: noon,
      deadlineAt: horizonDeadline(noon, "weeks"), called: true,
    });
    // $5 of perp and $5 of a fed bet still trading: nvda +14% is +$0.70 on the perp, 7% of what went in, so no update.
    const open = harness();
    await open.card("long", "b-mixed", [[sam, 10]], [fedLeg]);
    open.social.recordSnapshot(snapshot("b-mixed"));
    open.setMarket(openFed);
    open.setMark(114);
    await open.tracker.tick();
    expect(open.updates).toEqual([]);
    expect(open.said.map(({ text, replyTo }) => ({ text, replyTo }))).toEqual([
      { text: `sam. nvda's up 14%. event leg's still open, so the basket's up $0.70 so far.\n${paper}`, replyTo: "take-b-mixed" },
    ]);

    // Once the event leg resolves, the same basket's take gets its verdict. The resolution line said the
    // money that tick, so the roast is recorded, not posted.
    const settled = harness();
    await settled.card("long", "b-settled", [[sam, 10]], [fedLeg]);
    settled.social.recordSnapshot(snapshot("b-settled"));
    settled.setMarket({ kind: "resolved", result: "no" });
    settled.setMark(114);
    await settled.tracker.tick();
    expect(settled.updates).toHaveLength(1);
    expect(settled.db.prepare("SELECT text FROM social_roasts WHERE belief_id = ?").get("b-settled"))
      .toEqual({ text: expect.stringMatching(/^sam\. fine\. you called it\. nvda's up 14%, you're down \$4\.30\./) });
  });

  it("says nothing on a small move before the horizon", async () => {
    const h = harness();
    h.social.recordSnapshot({
      beliefId: "b-2", groupId, memberId: sam, kind: "price", quote: "nvda rips", symbol: "NVDA", direction: "up", claim: null, stance: null,
      marketId: null, entryMarkMicros: usd(100), horizon: "weeks", at: noon, deadlineAt: horizonDeadline(noon, "weeks"), called: false,
    });
    h.setMark(97);
    await h.tracker.tick();
    expect(h.said).toEqual([]);
  });
});

describe("wagers", () => {
  it("decides a locked wager at its deadline, says it, and binds the bill's readback to that line", async () => {
    const h = harness();
    const scope = { app: "imessage", groupId };
    const wager = h.loserPays.create({
      condition: { kind: "price_target", symbol: "NVDA", test: "above", target: usd(105) }, deadline: noon + 3_600_000, amount: usd(40),
      description: "dinner", opponentHandle: maya, ifTrueLoserHandle: maya, ifFalseLoserHandle: sam,
    }, { id: "w-1", app: "imessage", groupId, proposerHandle: sam, sourceMessageId: "m-1" }, noon);
    h.loserPays.setReadback(wager.id, "readback-1", noon);
    for (const memberId of [sam, maya]) {
      h.loserPays.confirm(scope, { kind: "tapback", memberId, messageId: "readback-1", reaction: "like" }, noon);
    }
    expect(h.loserPays.get(wager.id)?.status).toBe("active");

    await h.tracker.tick();
    expect(h.said).toEqual([]);
    vi.setSystemTime(noon + 3_600_000 + 60_000);
    h.setMark(110);
    await h.tracker.tick();
    expect(h.said).toHaveLength(1);
    expect(h.said[0]).toMatchObject({ replyTo: "m-1" });
    expect(h.said[0]!.text).toMatch(/^nvda's at \$110(\.00)?\. maya, you're buying dinner\. \$40 to sam\. sam, 👍 to send the bill\.$/);
    expect(h.loserPays.get(wager.id)).toMatchObject({ status: "settled", winnerHandle: sam, loserHandle: maya });
    expect(h.splits.readbackSplit(scope, "bluff-1")?.split).toMatchObject({ payerId: sam, memberIds: [maya], total: usd(40) });
    await h.tracker.tick();
    expect(h.said).toHaveLength(1);
  });

  it("waits past the deadline for a mark observed at or after it, never a cached one from before", async () => {
    const h = harness();
    const scope = { app: "imessage", groupId };
    const deadline = noon + 3_600_000;
    const wager = h.loserPays.create({
      condition: { kind: "price_target", symbol: "NVDA", test: "above", target: usd(105) }, deadline, amount: usd(40),
      description: "dinner", opponentHandle: maya, ifTrueLoserHandle: maya, ifFalseLoserHandle: sam,
    }, { id: "w-1", app: "imessage", groupId, proposerHandle: sam, sourceMessageId: "m-1" }, noon);
    h.loserPays.setReadback(wager.id, "readback-1", noon);
    for (const memberId of [sam, maya]) {
      h.loserPays.confirm(scope, { kind: "tapback", memberId, messageId: "readback-1", reaction: "like" }, noon);
    }
    // 10 s past the deadline, the catalog still holds a $110 mark Phoenix observed 30 s before it.
    vi.setSystemTime(deadline + 10_000);
    h.setMark(110, deadline - 30_000);
    await h.tracker.tick();
    expect(h.said).toEqual([]);
    expect(h.loserPays.get(wager.id)?.status).toBe("active");
    // The first mark observed at the deadline decides it: $100, not above $105.
    vi.setSystemTime(deadline + 20_000);
    h.setMark(100, deadline);
    await h.tracker.tick();
    expect(h.loserPays.get(wager.id)).toMatchObject({ status: "settled", winnerHandle: maya, loserHandle: sam });
  });
});

describe("updates", () => {
  it("says a winning short's ticker fell, not that it rose by the gain", async () => {
    const h = harness();
    const { cardId } = await h.card("short", "b-short", [[sam, 5]]);
    h.setMark(88);
    await h.tracker.tick();
    expect(h.updates).toEqual([{ replyTo: cardId, text: `sam. nvda's down 12% since you called it. you're up $0.60\n${paper}` }]);
  });

  it("puts a card's callers and faders in one update, the percent the ticker's own move", async () => {
    const h = harness();
    const { cardId } = await h.card("long", "b-pair", [[sam, 5], [maya, 5, "fade"]]);
    h.setMark(116);
    await h.tracker.tick();
    expect(h.updates).toEqual([{ replyTo: cardId, text: `nvda's up 16% since the call. sam +$0.80, maya -$0.80\n${paper}` }]);
  });

  it("never roasts a traded take the same tick its update went out, and still roasts all talk", async () => {
    const h = harness();
    const { cardId } = await h.card("long", "b-1", [[sam, 5]]);
    const deadlineAt = horizonDeadline(noon, "weeks");
    h.social.recordSnapshot({
      beliefId: "b-1", groupId, memberId: sam, kind: "price", quote: "nvda", symbol: "NVDA", direction: "up", claim: null, stance: null,
      marketId: null, entryMarkMicros: usd(100), horizon: "weeks", at: noon, deadlineAt, called: true,
    });
    h.storage.addBelief({
      kind: "price", id: "b-2", groupId, memberId: maya, messageIds: ["take-2"], quote: "nvda dumps", subject: "NVIDIA", ticker: null,
      assetClass: "equity", direction: "down", horizon: "weeks", confidence: "medium", tell: null, at: noon,
    }, noon);
    h.social.recordSnapshot({
      beliefId: "b-2", groupId, memberId: maya, kind: "price", quote: "nvda dumps", symbol: "NVDA", direction: "down", claim: null,
      stance: null, marketId: null, entryMarkMicros: usd(100), horizon: "weeks", at: noon, deadlineAt, called: false,
    });
    h.setMark(112);
    await h.tracker.tick();
    await h.tracker.tick();
    expect(h.updates).toEqual([{ replyTo: cardId, text: `sam. nvda's up 12% since you called it. you're up $0.60\n${paper}` }]);
    expect(h.said.map(({ text, replyTo }) => ({ text, replyTo }))).toEqual([
      { text: "maya. you said nvda dumps. it's up 12%. good thing you didn't put a dollar on it.", replyTo: "take-2" },
    ]);
    // Judged once: it never comes back a tick later.
    expect(h.social.hasRoast("b-1")).toBe(true);
  });
});
