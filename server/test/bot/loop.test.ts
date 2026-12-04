import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sizeBasket } from "../../src/basket/index.ts";
import type { Belief, EventBelief, EventMarket, MarketRelation } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { isThumbsUp, parseAmount, parseCall, parseCallMe } from "../../src/bot/commands.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import type { Executor, ExecutorOutcome } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import type { BillContext, BillHandler } from "../../src/bot/bills.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { ChatSendError, handleFallback } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage, InboundReaction } from "../../src/bot/transport.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { decodeLegs, spendOf } from "../../src/tracking/holdings.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const groupId = "group-1";
const sam = "+14155550001";
const maya = "+14155550002";
const dev = "+14155550003";
const quote = "lol jensen's cooking again, i'm not selling";
const day = 24 * 3_600_000;
const paper = "paper mode. no real money moves.";
/** The least a call on the harness's NVDA card (a perp and an event) takes: two shares of Jupiter's $5 minimum order. */
const minimum = "min $10";
/** A reply about a call: the line, then the paper label. */
const labelled = (line: string) => `${line}\n${paper}`;
/** What a paper "call 10" and "call 20" buy on the harness's card: an equal share a leg, the perp in whole lots. */
const bought10 = labelled("in. long nvda $4.92, yes on nvda hits $176 by dec 31 $5. $0.08 stays in your wallet.");
const bought20 = labelled("in. long nvda $9.98, yes on nvda hits $176 by dec 31 $10. $0.02 stays in your wallet.");

/** A belief for every message that is the quote, so each member's take can make its own card. */
function beliefs(window: ChatWindow): Belief[] {
  return window.messages.filter((message) => message.text === quote).map((source) => ({
    kind: "price", id: `belief-${source.messageId}`, groupId: window.groupId, memberId: source.memberId,
    messageIds: [source.messageId], quote: source.text, subject: "NVIDIA", ticker: null, assetClass: "equity",
    direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: source.at,
  }) satisfies Belief);
}

type Posted = { kind: "send"; text: string; replyTo?: string; link?: boolean; id: string }
  | { kind: "react"; messageId: string; emoji: string };

function harness(options: {
  executor?: (db: DatabaseSync) => Executor; bills?: BillHandler; app?: "imessage" | "telegram"; setupUrl?: string;
} = {}) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const readBeliefs = vi.fn<(window: ChatWindow, now: number) => Promise<Belief[]>>()
    .mockImplementation(async (window) => beliefs(window));
  const readMarkets = vi.fn<(belief: EventBelief, candidates: readonly EventMarket[], now: number) =>
    Promise<MarketRelation[]>>().mockResolvedValue([]);
  const posted: Posted[] = [];
  /** Private messages: a 1:1 iMessage, or a Telegram user's own chat with the bot. */
  const directs: { handle: string; text: string }[] = [];
  const typing: number[] = [];
  let nextId = 1;
  let failSend: { error: ChatSendError; when: (text: string) => boolean } | undefined;
  const transport: ChatTransport = {
    app: options.app ?? "imessage",
    cardFormat: "text",
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: vi.fn(async (_group, text, { replyTo, link }) => {
      if (failSend?.when(text)) throw failSend.error;
      const id = `bluff-${nextId++}`;
      posted.push({ kind: "send", text, replyTo, link, id });
      return id;
    }),
    react: async (_group, messageId, emoji) => { posted.push({ kind: "react", messageId, emoji }); },
    typing: async () => { typing.push(Date.now() - start); },
    direct: async (handle, text) => { directs.push({ handle, text }); },
    ...options.app === "telegram" && { startLink: (token: string) => `https://t.me/BluffBot?start=${token}` },
  };
  const boot = (executor: Executor) => createChatLoop({
    transport, storage, members, identities, wallets, executor, bills: options.bills, catalog: recordedCatalog(),
    readBeliefs, readMarkets, setupUrl: "setupUrl" in options ? options.setupUrl : "https://bluff.example/setup", logger,
    random: () => 0,
  });
  let loop = boot(options.executor?.(db) ?? new PaperExecutor(db));
  let event = 0;

  const message = async (handle: string, text: string, extra: Partial<InboundMessage> = {}) => {
    const id = extra.messageId ?? `msg-${++event}`;
    const inbound: InboundMessage = {
      kind: "message", eventId: `event-${id}`, groupId, messageId: id, handle, fallbackName: handleFallback(handle),
      text, media: [], original: true, at: Date.now(), directed: false, directedText: text, ...extra,
    };
    await loop.receive(inbound);
    return inbound;
  };
  const react = async (handle: string, messageId: string, emoji = "👍", extra: Partial<InboundReaction> = {}) => {
    const inbound: InboundReaction = {
      kind: "reaction", eventId: `event-reaction-${++event}`, groupId, messageId, handle,
      fallbackName: handleFallback(handle), emoji, added: true, at: Date.now(), ...extra,
    };
    await loop.receive(inbound);
    return inbound;
  };
  const fund = (handle: string, name: string | null = null) => {
    wallets.saveMember({ handle, privyUserId: `p${handle}`, walletId: `w${handle}`, address: "addr" }, start);
    wallets.setSigner(handle, "active", start);
    if (name) wallets.setDisplayName(handle, name, start);
  };
  /** Posts the take, lets Bluff read it, and returns the card. */
  const offer = async (handle = sam) => {
    const take = await message(handle, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    const row = db.prepare("SELECT id, messageId, postedAt FROM offers WHERE memberId = ?").get(handle)!;
    return { offerId: String(row.id), cardId: String(row.messageId), postedAt: Number(row.postedAt), takeId: take.messageId };
  };
  const confirmations = () => db.prepare("SELECT handle, kind, ref, amount_micros, event_id FROM money_confirmations ORDER BY id").all();
  const sends = () => posted.filter((item) => item.kind === "send").map((item) => item.kind === "send" ? item.text : "");
  return {
    db, wallets, storage, identities, logger, readBeliefs, transport, posted, directs, typing, message, react, fund, offer,
    confirmations, sends,
    get loop() {
      return loop;
    },
    /** The process stops and starts again on the same database. */
    async restart(executor: Executor = new PaperExecutor(db)) {
      await loop.stop();
      loop = boot(executor);
    },
    failSends: (error: ChatSendError, when: (text: string) => boolean) => { failSend = { error, when }; },
  };
}

let h: ReturnType<typeof harness> | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
});

afterEach(async () => {
  await h?.loop.stop();
  h?.db.close();
  h = undefined;
  vi.useRealTimers();
});

describe("what counts as a call", () => {
  it.each([
    ["call", { kind: "plain" }],
    ["Call", { kind: "plain" }],
    ["  CALL ", { kind: "plain" }],
    ["call 20", { kind: "amount", amountMicros: 20_000_000n }],
    ["call $20", { kind: "amount", amountMicros: 20_000_000n }],
    ["call 7.50", { kind: "amount", amountMicros: 7_500_000n }],
    ["call 7.5", { kind: "amount", amountMicros: 7_500_000n }],
    ["call 10000", { kind: "amount", amountMicros: 10_000_000_000n }],
    ["call 10000.01", { kind: "too_big" }],
    ["call\t20", { kind: "amount", amountMicros: 20_000_000n }],
    ["call\u00a020", { kind: "amount", amountMicros: 20_000_000n }],
    ["call 25000", { kind: "too_big" }],
  ])("%s is a call", (text, call) => {
    expect(parseCall(text)).toEqual(call);
  });

  it.each(["call me sam", "call it", "call 20%", "call -5", "call 1e3", "call 0", "call 7.505", "call!", "call 20 now",
    "i'd call that", "calls", "call $", "call 20$", "call 1,000", "call\n20", "call\r\n20", "call 20\n", "\ncall",
    "call\u2028"])("%j isn't", (text) => {
    expect(parseCall(text)).toBeUndefined();
  });

  it("reads exactly \"call me <name>\" with a name the setup page would take", () => {
    expect(parseCallMe("call me sam")).toBe("sam");
    expect(parseCallMe("Call me Mary-Jo")).toBe("mary-jo");
    expect(parseCallMe("call me 123")).toBeUndefined();
    expect(parseCallMe("you can call me sam")).toBeUndefined();
    expect(parseCallMe("call me")).toBeUndefined();
    expect(parseCallMe("call me sam\n")).toBeUndefined();
  });

  it("takes 👍 in any skin tone and nothing else", () => {
    expect(["👍", "👍🏽"].every(isThumbsUp)).toBe(true);
    expect(["👎", "❤️", "👍👍", "+1"].some(isThumbsUp)).toBe(false);
  });
});

describe("bare amounts", () => {
  it.each([
    ["200", { kind: "amount", amountMicros: 200_000_000n }],
    ["$200", { kind: "amount", amountMicros: 200_000_000n }],
    ["200$", { kind: "amount", amountMicros: 200_000_000n }],
    ["7.50", { kind: "amount", amountMicros: 7_500_000n }],
    ["$7.50", { kind: "amount", amountMicros: 7_500_000n }],
    ["7.50$", { kind: "amount", amountMicros: 7_500_000n }],
    ["7.5", { kind: "amount", amountMicros: 7_500_000n }],
    [" 20 ", { kind: "amount", amountMicros: 20_000_000n }],
    ["10000.01", { kind: "too_big" }],
  ])("%j is an amount", (text, call) => {
    expect(parseAmount(text)).toEqual(call);
  });

  it.each(["200 dollars", "20%", "-5", "1e3", "200\n", "\n200", "$200$", "$ 200", "200 $", "0", "0.00", "7.505", "1,000",
    "call", "call 20", "200 now", "$", "1234567890123"])("%j isn't", (text) => {
    expect(parseAmount(text)).toBeUndefined();
  });

  /** Bluff's last line, and its ID. */
  const last = (posted: Posted[]) => {
    const line = posted.filter((item) => item.kind === "send").at(-1);
    if (line?.kind !== "send") throw new Error("Bluff said nothing");
    return line;
  };

  it("takes an amount in reply to a card as a call on it, from whoever sent it", async () => {
    h = harness();
    const { offerId, cardId } = await h.offer();
    h.fund(maya);
    const tail = await h.message(maya, "20$", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toEqual([
      { handle: maya, kind: "basket", ref: offerId, amount_micros: 20_000_000, event_id: tail.eventId },
    ]);
    expect(h.posted).toContainEqual({ kind: "react", messageId: tail.messageId, emoji: "👀" });
    // Every check a call has still holds: the same member's second amount is refused.
    await h.message(maya, "$30", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(last(h.posted).text).toBe(labelled("you're already in."));
    expect(h.confirmations()).toHaveLength(1);
  });

  it("takes an amount in reply to a how-much line as the call it asked about, for the card or one leg", async () => {
    h = harness();
    const { offerId, cardId } = await h.offer();
    h.fund(sam);
    h.fund(dev);
    await h.message(sam, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    const askSam = last(h.posted);
    expect(askSam.text).toBe(labelled(`how much? say call 20. ${minimum}.`));
    await h.message(dev, "call perp", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    const askDev = last(h.posted);
    expect(askDev.text).toBe(labelled("how much? say call 20 perp. min $0.16."));
    expect(h.db.prepare("SELECT messageId, offerId, verb, keep FROM asks ORDER BY rowid").all()).toEqual([
      { messageId: askSam.id, offerId, verb: "call", keep: null }, { messageId: askDev.id, offerId, verb: "call", keep: "perp" },
    ]);

    const samAmount = await h.message(sam, "20", { replyTo: askSam.id, directed: true });
    const devAmount = await h.message(dev, "$5", { replyTo: askDev.id, directed: true });
    await vi.advanceTimersByTimeAsync(5_000);
    const [samCall, devCall] = h.confirmations() as { ref: string }[];
    expect(h.confirmations()).toEqual([
      { handle: sam, kind: "basket", ref: offerId, amount_micros: 20_000_000, event_id: samAmount.eventId },
      { handle: dev, kind: "basket", ref: expect.stringMatching(/^leg:/), amount_micros: 5_000_000, event_id: devAmount.eventId },
    ]);
    expect(samCall!.ref).toBe(offerId);
    expect(h.storage.basket(devCall!.ref)!.legs.map(({ kind }) => kind)).toEqual(["perp"]);
  });

  it("takes \"call 20\" in reply to a how-much line on its card too", async () => {
    h = harness();
    const { offerId } = await h.offer();
    h.fund(maya);
    await h.message(maya, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    await h.message(maya, "call 20", { replyTo: last(h.posted).id, directed: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toEqual([expect.objectContaining({ handle: maya, ref: offerId, amount_micros: 20_000_000 })]);
  });

  it("hints at a loose amount right after a card, and buys, reserves and confirms nothing", async () => {
    h = harness();
    const { postedAt } = await h.offer();
    h.fund(maya);
    const offers = () => h!.db.prepare("SELECT count(*) AS count FROM offers").get();
    const before = offers();
    await h.message(maya, "fuck it sure");
    const loose = await h.message(maya, "200$");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(last(h.posted)).toMatchObject({ text: labelled("say call 200 to back it."), replyTo: loose.messageId });
    // A reply to one of Bluff's other lines ("card's below. call?") is loose too.
    const chatLine = h.posted.find((item) => item.kind === "send" && item.text.endsWith("card's below. call?"));
    const threaded = await h.message(maya, "7.50", { replyTo: chatLine?.kind === "send" ? chatLine.id : "", directed: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(last(h.posted)).toMatchObject({ text: labelled("say call 7.50 to back it."), replyTo: threaded.messageId });
    expect(h.confirmations()).toEqual([]);
    expect(offers()).toEqual(before);
    expect(h.db.prepare("SELECT count(*) AS count FROM chat_calls").get()).toEqual({ count: 0 });
    expect(h.posted.some((item) => item.kind === "react")).toBe(false);

    // Exactly fifteen minutes after the card still gets it; a moment later doesn't.
    vi.setSystemTime(postedAt + 15 * 60_000);
    await h.message(maya, "50");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(last(h.posted).text).toBe(labelled("say call 50 to back it."));
    const said = h.posted.length;
    vi.setSystemTime(postedAt + 15 * 60_000 + 1);
    await h.message(maya, "50");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posted.length).toBe(said);
  });

  it("says nothing to an amount with no card, too big, after the member's in, or in reply to a member", async () => {
    h = harness();
    await h.message(maya, "200");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posted).toEqual([]);

    const { takeId, cardId } = await h.offer();
    const said = h.posted.length;
    h.fund(maya);
    await h.message(maya, "20000");
    await h.message(dev, "200", { replyTo: takeId });
    await h.message(maya, "10", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posted.slice(said).flatMap((item) => (item.kind === "send" ? [item.text] : []))).toEqual([bought10]);
    await h.message(maya, "50");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posted.slice(said).filter((item) => item.kind === "send")).toHaveLength(1);
    expect(h.confirmations()).toHaveLength(1);

    // The group moved on to a take that got no card (sam again, a repeat): an unthreaded call wouldn't land, so no hint.
    await h.message(sam, quote);
    const before = h.posted.length;
    await h.message(dev, "50");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posted.length).toBe(before);
    expect(h.db.prepare("SELECT count(*) AS count FROM beliefs").get()).toEqual({ count: 2 });
  });

  it("falls back to the loose rule for a how-much line whose send was ambiguous", async () => {
    h = harness();
    await h.offer();
    h.fund(maya);
    h.failSends(new ChatSendError(true), (text) => text.startsWith("how much"));
    await h.message(maya, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.db.prepare("SELECT count(*) AS count FROM asks").get()).toEqual({ count: 0 });
    // It may have posted, under an ID Bluff never learned.
    const reply = await h.message(maya, "20", { replyTo: "unknown", directed: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(last(h.posted)).toMatchObject({ text: labelled("say call 20 to back it."), replyTo: reply.messageId });
    expect(h.confirmations()).toEqual([]);
  });

  it("keeps an amount on a card or near one out of the reader, and reads one that's chat", async () => {
    h = harness();
    await h.message(sam, "nvda to");
    await h.message(sam, "200");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs.mock.calls.at(-1)![0].messages.map(({ text }) => text)).toEqual(["nvda to", "200"]);

    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    const { cardId } = await h.offer();
    // Alone, it sets off no read.
    const reads = h.readBeliefs.mock.calls.length;
    await h.message(maya, "$7.50");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs.mock.calls.length).toBe(reads);
    await h.message(maya, "20", { replyTo: cardId });
    await h.message(maya, "$7.50");
    await h.message(maya, "ok");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs.mock.calls.at(-1)![0].messages.map(({ text }) => text)).toEqual([quote, "ok"]);
  });
});

describe("offers", () => {
  it("posts the dare, the chat line, then a plain-text card threaded on the take, ending call?", async () => {
    h = harness();
    // Set up, so no setup nudge follows the card.
    h.fund(sam);
    await h.offer();
    const take = "msg-1";
    const card = h.posted.at(-1)!;
    expect(h.sends().slice(0, 2)).toEqual([expect.any(String), "long nvda and a yes. card's below. call?"]);
    expect(card).toMatchObject({ kind: "send", replyTo: take });
    // The card names its instruments and the least a call takes, never an amount.
    expect(card.kind === "send" && card.text.split("\n")).toEqual([
      quote, "bullish NVDA · a few weeks · medium", "long NVDA perp", "yes · NVDA hits $176 by dec 31", minimum, "test prices from dec 2",
      "paper mode. no real money moves.", "call?",
    ]);
    // Typing first, after the delay, and a short pause between lines.
    expect(h.typing).toEqual([47_000, 55_000, 56_000]);
  });

  it("keeps an offer whose card send was ambiguous, and never retries it", async () => {
    h = harness();
    const isCard = (text: string) => text.endsWith("\ncall?");
    h.failSends(new ChatSendError(true), isCard);
    await h.message(sam, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(vi.mocked(h.transport.send).mock.calls.filter(([, text]) => isCard(text))).toHaveLength(1);
    expect(h.db.prepare("SELECT count(*) AS count FROM offers").get()).toEqual({ count: 1 });
    expect(h.logger.warn).toHaveBeenCalledExactlyOnceWith("offer send failed", { groupId, offerId: expect.any(String) });
  });

  it("releases an offer whose card was refused", async () => {
    h = harness();
    h.failSends(new ChatSendError(false), (text) => text.endsWith("\ncall?"));
    await h.message(sam, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.db.prepare("SELECT count(*) AS count FROM offers").get()).toEqual({ count: 0 });
  });
});

describe("calls", () => {
  it("takes a call without a reply on the newest open card, for the amount called", async () => {
    h = harness();
    const { offerId, cardId } = await h.offer();
    h.fund(sam, "sam");
    const call = await h.message(sam, "call 20");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toEqual([
      { handle: sam, kind: "basket", ref: offerId, amount_micros: 20_000_000, event_id: call.eventId },
    ]);
    expect(h.posted.slice(-2)).toEqual([
      { kind: "react", messageId: call.messageId, emoji: "👀" },
      { kind: "send", text: bought20, replyTo: call.messageId, link: undefined, id: expect.any(String) },
    ]);
    expect(h.db.prepare("SELECT status FROM offers").get()).toEqual({ status: "called" });
    expect(h.db.prepare("SELECT kind, ref, handle FROM paper_executions").all()).toEqual([{ kind: "basket", ref: offerId, handle: sam }]);
    expect(cardId).toMatch(/^bluff-/);
  });

  it("lets another member tail by reply with their own amount", async () => {
    h = harness();
    const { offerId, cardId } = await h.offer();
    h.fund(maya);
    const tail = await h.message(maya, "call $10", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toEqual([
      { handle: maya, kind: "basket", ref: offerId, amount_micros: 10_000_000, event_id: tail.eventId },
    ]);
    expect(h.posted).toContainEqual({ kind: "react", messageId: tail.messageId, emoji: "👀" });
  });

  it("asks how much on a plain call or a 👍 on a card, and buys nothing until an amount comes", async () => {
    h = harness();
    const { offerId, cardId } = await h.offer();
    h.fund(sam);
    h.fund(maya);
    h.fund(dev);
    const plain = await h.message(sam, "call");
    const thumbs = await h.react(maya, cardId);
    const perp = await h.message(dev, "call perp", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.posted.slice(-3)).toEqual([
      expect.objectContaining({ kind: "send", text: labelled(`how much? say call 20. ${minimum}.`), replyTo: plain.messageId }),
      expect.objectContaining({ kind: "send", text: labelled(`how much? say call 20. ${minimum}.`), replyTo: cardId }),
      // The perp alone needs only one lot.
      expect.objectContaining({ kind: "send", text: labelled("how much? say call 20 perp. min $0.16."), replyTo: perp.messageId }),
    ]);
    expect(h.posted.some((p) => p.kind === "react" && p.emoji === "👀")).toBe(false);
    expect(h.confirmations()).toEqual([]);
    expect(h.db.prepare("SELECT count(*) AS count FROM paper_executions").get()).toEqual({ count: 0 });
    expect(h.db.prepare("SELECT status FROM offers").get()).toEqual({ status: "open" });
    expect(h.db.prepare("SELECT handle, outcome FROM chat_calls ORDER BY rowid").all()).toEqual([
      { handle: sam, outcome: "no_amount" }, { handle: maya, outcome: "no_amount" }, { handle: dev, outcome: "no_amount" },
    ]);
    // Asked, not refused: the same member's amount goes in.
    const amount = await h.message(maya, "call 20", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toEqual([
      { handle: maya, kind: "basket", ref: offerId, amount_micros: 20_000_000, event_id: amount.eventId },
    ]);
  });

  it("takes a reply on the take as a call only when the take has one card, posted before the call", async () => {
    h = harness();
    const { offerId, takeId, postedAt } = await h.offer();
    h.fund(maya);
    h.fund(dev);
    // Sent before the card was posted: the member can't have meant it.
    await h.message(dev, "call 10", { replyTo: takeId, at: postedAt - 1 });
    expect(h.confirmations()).toEqual([]);
    await h.message(maya, "call 10", { replyTo: takeId });
    expect(h.confirmations()).toEqual([expect.objectContaining({ handle: maya, ref: offerId })]);

    // A second card from the same take: a reply to the take no longer says which.
    h.db.prepare(`
      INSERT INTO offers (id, beliefId, groupId, memberId, offeredAt, status, basket, messageId, postedAt)
        SELECT 'second', beliefId, groupId, memberId, offeredAt, status, basket, 'bluff-second', postedAt FROM offers
    `).run();
    await h.message(dev, "call 10", { replyTo: takeId });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toHaveLength(1);
    await h.message(dev, "call 10", { replyTo: "bluff-second" });
    expect(h.confirmations().at(-1)).toMatchObject({ handle: dev, ref: "second" });
  });

  it("takes an unthreaded call on the newest card posted before it was sent, and none before the first", async () => {
    h = harness();
    const first = await h.offer(sam);
    const second = await h.offer(maya);
    expect(second.postedAt).toBeGreaterThan(first.postedAt);
    h.fund(dev);
    h.fund(sam);
    h.fund(maya, "maya");
    const secondTake = Number(h.db.prepare("SELECT at FROM beliefs WHERE memberId = ?").get(maya)!.at);
    expect(secondTake).toBeGreaterThan(first.postedAt + 1);
    const early = await h.message(dev, "call 10", { at: first.postedAt });
    const between = await h.message(sam, "call 10", { at: first.postedAt + 1 });
    // Sent after maya's take but before its card, delivered after it: the group had moved on.
    const raced = await h.message(dev, "call 10", { at: second.postedAt - 1 });
    const late = await h.message(maya, "call 11");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.confirmations()).toEqual([
      expect.objectContaining({ handle: sam, ref: first.offerId, event_id: between.eventId }),
      expect.objectContaining({ handle: maya, ref: second.offerId, event_id: late.eventId }),
    ]);
    expect(h.db.prepare("SELECT count(*) AS count FROM chat_calls WHERE event_id = ?").get(early.eventId)).toEqual({ count: 0 });
    expect(h.db.prepare("SELECT offer_id, outcome FROM chat_calls WHERE event_id = ?").get(raced.eventId))
      .toEqual({ offer_id: first.offerId, outcome: "expired" });

    // Posted at the same moment, the one stored last wins.
    h.db.prepare("UPDATE offers SET postedAt = ?").run(first.postedAt);
    await h.message(dev, "call 12");
    expect(h.confirmations().at(-1)).toMatchObject({ handle: dev, ref: second.offerId });
  });

  it("ignores a 👍 or a call reply on anything that isn't a card, and a removed 👍", async () => {
    h = harness();
    const { cardId } = await h.offer();
    h.fund(maya);
    await h.message(dev, "something else", { messageId: "other" });
    await h.message(maya, "call 10", { replyTo: "other" });
    await h.react(maya, "other");
    await h.react(maya, cardId, "👍", { added: false });
    await h.react(maya, cardId, "❤️");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.confirmations()).toEqual([]);
    expect(h.sends().some((text) => text.startsWith("how much"))).toBe(false);
  });

  it("says a replied card is gone once it expires, and ignores an unreplied call when no card is open", async () => {
    h = harness();
    const { cardId } = await h.offer();
    h.fund(maya);
    vi.setSystemTime(Date.now() + day);
    const before = h.posted.length;
    await h.message(maya, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posted.length).toBe(before);
    await h.react(maya, cardId);
    await h.message(maya, "call 10", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().slice(-2)).toEqual([labelled("that one's gone."), labelled("that one's gone.")]);
    expect(h.confirmations()).toEqual([]);
  });

  it("sends a member without a wallet or signer the setup line, then the link as its own message", async () => {
    h = harness();
    await h.offer();
    h.wallets.saveMember({ handle: dev, privyUserId: "p", walletId: "w", address: "a" }, start);
    const first = await h.message(maya, "call");
    await h.message(dev, "call");
    await vi.advanceTimersByTimeAsync(10_000);
    // An iMessage phone handle is its own member, so its link carries no token.
    expect(h.posted.slice(-4)).toEqual([
      expect.objectContaining({ text: labelled("one link, once. then it's all in here."), replyTo: first.messageId }),
      expect.objectContaining({ text: "https://bluff.example/setup", link: true, replyTo: undefined }),
      expect.objectContaining({ text: labelled("one link, once. then it's all in here.") }),
      expect.objectContaining({ text: "https://bluff.example/setup", link: true }),
    ]);
    expect(h.confirmations()).toEqual([]);
  });

  it("sends an iMessage email its tokened link only in a 1:1 message, then confirms under the member's phone", async () => {
    h = harness();
    // The take's author is set up, so no setup link of theirs follows the card.
    h.fund(sam);
    const { offerId } = await h.offer();
    const email = "maya.lee@example.com";
    const first = await h.message(email, "call 10");
    await vi.advanceTimersByTimeAsync(5_000);
    // The group hears that the link went privately, and never sees it.
    expect(h.posted.at(-1)).toMatchObject({ kind: "send", text: labelled("sent you the link."), replyTo: first.messageId });
    expect(h.sends().some((text) => text.includes("bluff.example"))).toBe(false);
    expect(h.directs).toEqual([{ handle: email, text: expect.stringMatching(/^https:\/\/bluff\.example\/setup\?t=[\w-]{22}$/) }]);
    // The setup page sends the token once the member signs in with their phone and confirms.
    const token = new URL(h.directs[0]!.text).searchParams.get("t")!;
    expect(h.identities.link(token, maya, Date.now())).toBe(true);
    h.fund(maya);
    const second = await h.message(email, "call 10");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toEqual([
      { handle: maya, kind: "basket", ref: offerId, amount_micros: 10_000_000, event_id: second.eventId },
    ]);
    expect(h.db.prepare("SELECT handle FROM paper_executions").all()).toEqual([{ handle: maya }]);
  });

  it("never issues a token for an iMessage phone handle", async () => {
    h = harness();
    await h.offer();
    await h.message(maya, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().at(-1)).toBe("https://bluff.example/setup");
    expect(h.directs).toEqual([]);
    expect(h.db.prepare("SELECT count(*) AS count FROM chat_link_tokens").get()).toEqual({ count: 0 });
    expect(() => h!.identities.issue("imessage", maya, Date.now(), "web")).toThrow("needs no token");
  });

  it("gives a Telegram user a deep link in the group, and the web link only on their own /start", async () => {
    h = harness({ app: "telegram" });
    const { cardId } = await h.offer();
    await h.message("7", "call", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    const deep = h.sends().at(-1)!;
    expect(deep).toMatch(/^https:\/\/t\.me\/BluffBot\?start=[\w-]{22}$/);
    expect(h.sends().some((text) => text.includes("bluff.example"))).toBe(false);
    const startToken = new URL(deep).searchParams.get("start")!;
    // It can't be used on the web, and someone else opening it gets nothing.
    expect(h.identities.link(startToken, sam, Date.now())).toBe(false);
    await h.loop.receive({ kind: "start", eventId: "start-1", handle: "8", token: startToken, at: Date.now() });
    expect(h.directs).toEqual([]);

    await h.loop.receive({ kind: "start", eventId: "start-2", handle: "7", token: startToken, at: Date.now() });
    expect(h.directs).toEqual([{ handle: "7", text: expect.stringMatching(/^https:\/\/bluff\.example\/setup\?t=[\w-]{22}$/) }]);
    const webToken = new URL(h.directs[0]!.text).searchParams.get("t")!;
    expect(h.identities.describe(webToken, Date.now())).toEqual({ app: "telegram", handle: "7" });
    // Spent: a second /start gets nothing.
    await h.loop.receive({ kind: "start", eventId: "start-3", handle: "7", token: startToken, at: Date.now() });
    expect(h.directs).toHaveLength(1);
    expect(h.identities.link(webToken, sam, Date.now())).toBe(true);
    expect(h.identities.member("telegram", "7")).toBe(sam);
  });

  it("treats a call with media, or forwarded, as chatter for the reader", async () => {
    h = harness();
    // Set up, so no setup nudge follows the card.
    h.fund(sam);
    await h.offer();
    h.fund(maya);
    await h.message(maya, "call", { original: false, media: [{ url: "https://cdn.example/p.jpg", mimeType: "image/jpeg" }] });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toEqual([]);
    expect(h.sends().at(-1)).toMatch(/call\?$/);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs.mock.calls.at(-1)![0].messages.map(({ text }) => text)).toEqual([quote, "call"]);
  });

  it("puts the paper label on every reply about a call, and the setup link alone", async () => {
    const outcome: { current: ExecutorOutcome } = { current: { kind: "failed" } };
    h = harness({ executor: (db) => {
      const paperExecutor = new PaperExecutor(db);
      return { label: paperExecutor.label, payShare: vi.fn(), callBasket: async (call) =>
        outcome.current.kind === "done" ? paperExecutor.callBasket(call) : outcome.current };
    } });
    const { cardId } = await h.offer();
    h.fund(maya);
    h.fund(dev);
    await h.message(sam, "call");
    await h.message(maya, "call 99999");
    await h.message(maya, "call 0.01");
    await h.message(maya, "call");
    await h.message(maya, "call 10");
    outcome.current = { kind: "done" };
    await h.message(maya, "call 10");
    await h.message(maya, "call 10");
    h.wallets.setPaused(dev, true, start);
    await h.message(dev, "call");
    vi.setSystemTime(Date.now() + day);
    await h.message(dev, "call", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(30_000);
    const replies = h.posted.flatMap((item) => item.kind === "send" && item.replyTo?.startsWith("msg-") && item.replyTo !== "msg-1" ? [item] : []);
    expect(replies.map(({ text }) => text.split("\n")[0])).toEqual([
      "one link, once. then it's all in here.", "say it again with the amount.", expect.stringMatching(/under the minimum/),
      `how much? say call 20. ${minimum}.`, "didn't go through. nothing moved.", bought10.split("\n")[0], "you're already in.",
      "you paused me. /access to turn me back on.",
      "that one's gone.",
    ]);
    expect(replies.every(({ text }) => text.endsWith(paper))).toBe(true);
    expect(h.posted).toContainEqual(expect.objectContaining({ text: "https://bluff.example/setup", link: true }));
  });

  it("says a card is gone before saying the member is already in", async () => {
    h = harness();
    const { cardId } = await h.offer();
    h.fund(maya);
    await h.message(maya, "call 10", { replyTo: cardId });
    vi.setSystemTime(Date.now() + day);
    const late = await h.message(maya, "call 10", { replyTo: cardId });
    await h.loop.receive(late);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().slice(-2)).toEqual([bought10, labelled("that one's gone.")]);
  });

  it("tells a paused member how to turn Bluff back on", async () => {
    h = harness();
    await h.offer();
    h.fund(maya);
    h.wallets.setPaused(maya, true, start);
    await h.message(maya, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().at(-1)).toBe(labelled("you paused me. /access to turn me back on."));
    expect(h.confirmations()).toEqual([]);
  });

  it("refuses an amount under the basket's minimum with the minimum in whole dollars, and a typo-sized one", async () => {
    h = harness();
    const { offerId } = await h.offer();
    h.fund(maya);
    const sized = sizeBasket(h.storage.basket(offerId)!, 10_000n);
    if (sized.kind !== "below_minimum") throw new Error("expected a minimum");
    await h.message(maya, "call 0.01");
    await h.message(maya, "call 20000");
    await vi.advanceTimersByTimeAsync(10_000);
    const dollars = (sized.minimumMicros + 999_999n) / 1_000_000n;
    expect(h.sends().slice(-2)).toEqual([
      labelled(`$0.01 is under the minimum for this one. call ${dollars} or more.`),
      labelled("say it again with the amount."),
    ]);
    expect(h.confirmations()).toEqual([]);
    await h.message(maya, "call 20");
    expect(h.confirmations()).toEqual([expect.objectContaining({ handle: maya, amount_micros: 20_000_000 })]);
  });

  it("makes one confirmation per event, and one basket per member per card", async () => {
    h = harness();
    const { offerId } = await h.offer();
    h.fund(maya);
    const call = await h.message(maya, "call 10");
    await h.loop.receive(call);
    await h.loop.receive(call);
    expect(h.confirmations()).toHaveLength(1);
    expect(h.db.prepare("SELECT count(*) AS count FROM paper_executions").get()).toEqual({ count: 1 });
    await h.message(maya, "call 20");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().filter((text) => text === labelled("you're already in."))).toHaveLength(1);
    expect(h.confirmations()).toEqual([expect.objectContaining({ amount_micros: 10_000_000, ref: offerId })]);
  });

  it.each<[string, ExecutorOutcome, boolean]>([
    ["that's more than you've got. add money or call less.", { kind: "insufficient_funds" }, true],
    ["didn't go through. nothing moved.", { kind: "failed" }, true],
    ["$13 is under the minimum for this one. call 15 or more.", { kind: "below_minimum", minimumMicros: 14_200_000n }, true],
    ["not sure that went through. checking.", { kind: "ambiguous" }, false],
  ])("answers %j, and lets the member go again only when nothing moved", async (line, outcome, again) => {
    const callBasket = vi.fn(async (): Promise<ExecutorOutcome> => outcome);
    h = harness({ executor: () => ({ label: paper, callBasket, payShare: vi.fn() }) });
    await h.offer();
    h.fund(maya);
    await h.message(maya, "call 13");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().at(-1)).toBe(labelled(line));
    await h.message(maya, "call 13");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(callBasket).toHaveBeenCalledTimes(again ? 2 : 1);
    if (!again) expect(h.sends().at(-1)).toBe(labelled("you're already in."));
  });

  it("frees the member to call again when a call fails before its confirmation is recorded", async () => {
    h = harness();
    const { offerId } = await h.offer();
    h.fund(maya);
    const stored = String(h.db.prepare("SELECT basket FROM offers").get()!.basket);
    h.db.prepare("UPDATE offers SET basket = json_set(basket, '$.legs', json('[]'))").run();
    await expect(h.message(maya, "call 10")).rejects.toThrow();
    expect(h.db.prepare("SELECT count(*) AS count FROM chat_calls").get()).toEqual({ count: 0 });
    h.db.prepare("UPDATE offers SET basket = ?").run(stored);
    await h.message(maya, "call 10");
    expect(h.confirmations()).toEqual([expect.objectContaining({ handle: maya, ref: offerId })]);
  });

  describe("a crash, then the event again", () => {
    const hang = () => new Promise<never>(() => {});
    it.each<[string, boolean | undefined, (h: ReturnType<typeof harness>) => Executor | undefined]>([
      ["before the claim and confirmation commit", false, (h) => {
        vi.spyOn(h.wallets, "recordConfirmation").mockImplementationOnce(() => { throw new Error("crash"); });
        return undefined;
      }],
      ["after the claim, before the executor ran", true, () => ({ label: paper, payShare: vi.fn(), callBasket: hang })],
      ["after the executor ran, before its outcome was recorded", true, (h) => {
        const paperExecutor = new PaperExecutor(h.db);
        return { label: paper, payShare: vi.fn(), callBasket: async (call) => { await paperExecutor.callBasket(call); return hang(); } };
      }],
      ["after the outcome was recorded", undefined, () => undefined],
    ])("%s gives one confirmation and one outcome", async (_boundary, resumes, crash) => {
      h = harness();
      const { offerId } = await h.offer();
      h.fund(maya);
      const crashing = crash(h);
      if (crashing) await h.restart(crashing);
      const call: InboundMessage = {
        kind: "message", eventId: "event-the-call", groupId, messageId: "the-call", handle: maya, fallbackName: "…0002",
        text: "call 10", media: [], original: true, at: Date.now(), directed: false, directedText: "call 10",
      };
      // The first delivery fails or never finishes: the process dies with it.
      void h.loop.receive(call).catch(() => {});
      await vi.advanceTimersByTimeAsync(5_000);
      const paperExecutor = new PaperExecutor(h.db);
      const resumed = vi.fn((basket: Parameters<Executor["callBasket"]>[0]) => paperExecutor.callBasket(basket));
      await h.restart({ label: paper, payShare: vi.fn(), callBasket: resumed });
      await h.loop.receive(call);
      await h.loop.receive(call);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(h.confirmations()).toEqual([expect.objectContaining({ handle: maya, ref: offerId, event_id: "event-the-call" })]);
      expect(h.db.prepare("SELECT kind, handle FROM paper_executions").all()).toEqual([{ kind: "basket", handle: maya }]);
      expect(h.db.prepare("SELECT outcome FROM chat_calls").all()).toEqual([{ outcome: "done" }]);
      expect(h.sends().filter((text) => text.includes("already in"))).toEqual([]);
      // One answer, whichever process gave it: never a second bought line.
      expect(h.sends().filter((text) => text.startsWith("in. "))).toEqual([bought10]);
      expect(h.sends().at(-1)).toBe(bought10);
      if (resumes === undefined) expect(resumed).not.toHaveBeenCalled();
      else expect(resumed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resumed: resumes, amountMicros: 10_000_000n }));
    });
  });

  it("finishes a redelivered call under its stored claim even after its card expired and was swept", async () => {
    h = harness();
    const { offerId } = await h.offer();
    h.fund(maya);
    await h.restart({ label: paper, payShare: vi.fn(), callBasket: () => new Promise<never>(() => {}) });
    const call: InboundMessage = {
      kind: "message", eventId: "event-late-call", groupId, messageId: "late-call", handle: maya, fallbackName: "…0002",
      text: "call 10", media: [], original: true, at: Date.now(), directed: false, directedText: "call 10",
    };
    void h.loop.receive(call);
    await vi.advanceTimersByTimeAsync(5_000);
    vi.setSystemTime(Date.now() + day);
    const paperExecutor = new PaperExecutor(h.db);
    const resumed = vi.fn((basket: Parameters<Executor["callBasket"]>[0]) => paperExecutor.callBasket(basket));
    // The restart sweeps the expired card as ignored, so no card lookup would find it.
    await h.restart({ label: paper, payShare: vi.fn(), callBasket: resumed });
    expect(h.storage.newestCard("imessage", groupId, call)).toBeUndefined();
    await h.loop.receive(call);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(resumed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ offerId, resumed: true }));
    expect(h.db.prepare("SELECT outcome FROM chat_calls").all()).toEqual([{ outcome: "done" }]);
    expect(h.sends().at(-1)).toBe(bought10);
  });

  it("refuses events once stopped, so an inbox keeps them for the next start", async () => {
    h = harness();
    await h.loop.stop();
    await expect(h.message(maya, "call")).rejects.toThrow("stopped");
  });

  it("says a live call's own lines: after the 👀 when it went in, in place of the usual line when it didn't", async () => {
    const gas = "about $1.48 of that went to sol for network fees. it stays yours.";
    const outcomes: ExecutorOutcome[] = [
      { kind: "done", lines: ["long nvda $9.98 went in.", "yes on nvda hits $176 $10 didn't go through. nothing moved on it.", gas] },
      { kind: "failed", lines: ["didn't go through.", gas, "nothing else moved."] },
    ];
    for (const outcome of outcomes) {
      const callBasket = vi.fn(async (): Promise<ExecutorOutcome> => outcome);
      h = harness({ executor: () => ({ callBasket, payShare: vi.fn() }) });
      await h.offer();
      h.fund(maya);
      await h.message(maya, "call 20");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.sends().slice(-outcome.lines!.length)).toEqual(outcome.lines);
      expect(h.posted.some((p) => p.kind === "react" && p.emoji === "👀")).toBe(outcome.kind === "done");
    }
  });

  it("resumes a call that was in flight when the process stopped, and says how it ended", async () => {
    const stalled = vi.fn((): Promise<ExecutorOutcome> => new Promise(() => {}));
    h = harness({ executor: () => ({ callBasket: stalled, payShare: vi.fn() }) });
    const { offerId, cardId } = await h.offer();
    h.fund(maya);
    const call: InboundMessage = {
      kind: "message", eventId: "event-call", groupId, messageId: "call", handle: maya, fallbackName: handleFallback(maya),
      text: "call 10", media: [], original: true, at: Date.now(), directed: false, directedText: "call 10", replyTo: cardId,
    };
    void h.loop.receive(call);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stalled).toHaveBeenCalledTimes(1);
    // Redelivered while it runs here: nothing happens twice.
    await h.loop.receive(call);
    expect(stalled).toHaveBeenCalledTimes(1);

    const lines = ["long nvda $4.92 went in."];
    const resumed = vi.fn(async (): Promise<ExecutorOutcome> => ({ kind: "done", lines }));
    await h.restart({ callBasket: resumed, payShare: vi.fn() });
    await h.loop.receive(call);
    await vi.advanceTimersByTimeAsync(5_000);
    const [confirmation] = h.confirmations();
    expect(resumed).toHaveBeenCalledExactlyOnceWith({
      groupId, offerId, handle: maya, amountMicros: BigInt(confirmation!.amount_micros as number), confirmationId: 1, resumed: true,
    });
    expect(h.posted.some((p) => p.kind === "react" && p.messageId === "call" && p.emoji === "👀")).toBe(true);
    expect(h.sends().at(-1)).toBe(lines[0]);
    expect(h.db.prepare("SELECT outcome FROM chat_calls WHERE event_id = 'event-call'").get()).toEqual({ outcome: "done" });
    // Finished: a later redelivery is only a redelivery.
    await h.loop.receive(call);
    expect(resumed).toHaveBeenCalledTimes(1);
  });

  it("treats an executor that throws as ambiguous", async () => {
    h = harness({ executor: () => ({ label: paper, callBasket: async () => { throw new Error("boom"); }, payShare: vi.fn() }) });
    await h.offer();
    h.fund(maya);
    await h.message(maya, "call 10");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().at(-1)).toBe(labelled("not sure that went through. checking."));
    expect(h.db.prepare("SELECT outcome FROM chat_calls").get()).toEqual({ outcome: "ambiguous" });
  });
});

describe("setup nudge after a card", () => {
  /** Bluff's lines after the card, in order. */
  const afterCard = (posted: Posted[], cardId: string) =>
    posted.slice(posted.findIndex((item) => item.kind === "send" && item.id === cardId) + 1);
  const nudges = (target: ReturnType<typeof harness>) =>
    vi.mocked(target.transport.send).mock.calls.filter(([, text]) => text.includes("one link first"));

  it("follows a card for an author who isn't set up with their setup link, threaded to the card, with no paper label", async () => {
    h = harness();
    await h.message(sam, "call me sam");
    const { cardId } = await h.offer();
    expect(afterCard(h.posted, cardId)).toEqual([
      { kind: "send", text: "sam, one link first. then call it in here.", replyTo: cardId, link: undefined, id: expect.any(String) },
      // An iMessage phone is its own member: the plain link.
      { kind: "send", text: "https://bluff.example/setup", replyTo: undefined, link: true, id: expect.any(String) },
    ]);
    expect(h.confirmations()).toEqual([]);
    expect(h.db.prepare("SELECT count(*) AS count FROM chat_calls").get()).toEqual({ count: 0 });
    // A wallet without Bluff's signer isn't set up either.
    h.wallets.saveMember({ handle: maya, privyUserId: "p", walletId: "w", address: "a" }, start);
    const { cardId: mayaCard } = await h.offer(maya);
    expect(afterCard(h.posted, mayaCard)).toEqual([
      expect.objectContaining({ text: "…0002, one link first. then call it in here.", replyTo: mayaCard }),
      expect.objectContaining({ text: "https://bluff.example/setup", link: true }),
    ]);
  });

  it("gives a Telegram author their own deep link, which nobody else can redeem", async () => {
    h = harness({ app: "telegram" });
    await h.message("7", "call me kav");
    const { cardId } = await h.offer("7");
    const [line, link] = afterCard(h.posted, cardId);
    expect(line).toMatchObject({ kind: "send", text: "kav, one link first. then call it in here.", replyTo: cardId });
    expect(link).toMatchObject({ kind: "send", link: true, text: expect.stringMatching(/^https:\/\/t\.me\/BluffBot\?start=[\w-]{22}$/) });
    expect(h.sends().some((text) => text.includes("bluff.example"))).toBe(false);
    const startToken = new URL(link?.kind === "send" ? link.text : "").searchParams.get("start")!;
    await h.loop.receive({ kind: "start", eventId: "start-1", handle: "8", token: startToken, at: Date.now() });
    expect(h.directs).toEqual([]);
    await h.loop.receive({ kind: "start", eventId: "start-2", handle: "7", token: startToken, at: Date.now() });
    expect(h.directs).toEqual([{ handle: "7", text: expect.stringMatching(/^https:\/\/bluff\.example\/setup\?t=[\w-]{22}$/) }]);
  });

  it("sends an iMessage email author the link privately, or asks them to text first", async () => {
    h = harness();
    const email = "maya.lee@example.com";
    await h.message(email, "call me maya");
    const { cardId } = await h.offer(email);
    expect(afterCard(h.posted, cardId)).toEqual([expect.objectContaining({ text: "maya, sent you the link.", replyTo: cardId })]);
    expect(h.directs).toEqual([{ handle: email, text: expect.stringMatching(/^https:\/\/bluff\.example\/setup\?t=[\w-]{22}$/) }]);

    h.transport.direct = async () => { throw new ChatSendError(false, { contactFirst: true }); };
    const other = "dev@example.com";
    await h.message(other, "call me dev");
    const { cardId: devCard } = await h.offer(other);
    expect(afterCard(h.posted, devCard)).toEqual([
      expect.objectContaining({ text: "dev, text me first. then call it in here.", replyTo: devCard }),
    ]);
  });

  it("gives no nudge to an author with Bluff's signer, paused or not", async () => {
    h = harness();
    h.fund(sam);
    h.fund(maya);
    h.wallets.setPaused(maya, true, start);
    await h.offer(sam);
    await h.offer(maya);
    expect(h.db.prepare("SELECT count(*) AS count FROM offers WHERE messageId IS NOT NULL").get()).toEqual({ count: 2 });
    expect(h.sends().some((text) => text.includes("one link") || text.includes("bluff.example"))).toBe(false);
    expect(h.db.prepare("SELECT count(*) AS count FROM nudges").get()).toEqual({ count: 0 });
  });

  it("nudges an author once a day in a group, and again in another group", async () => {
    h = harness();
    h.readBeliefs.mockImplementation(async (window) => window.messages.filter((m) => m.text.startsWith("long ")).map((source) => ({
      kind: "price", id: `belief-${source.messageId}`, groupId: window.groupId, memberId: source.memberId,
      messageIds: [source.messageId], quote: source.text, subject: source.text.slice("long ".length), ticker: null,
      assetClass: "crypto", direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: source.at,
    }) satisfies Belief));
    for (const [group, take] of [[groupId, "long BTC"], [groupId, "long SOL"], ["group-2", "long ETH"]] as const) {
      await h.message(sam, take, { groupId: group });
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    }
    const cards = h.db.prepare("SELECT groupId, messageId FROM offers ORDER BY rowid").all();
    expect(cards).toHaveLength(3);
    expect(nudges(h).map(([group, , options]) => [group, options.replyTo])).toEqual([
      [groupId, cards[0]!.messageId], ["group-2", cards[2]!.messageId],
    ]);
  });

  it("gives no nudge after a refused or ambiguous card", async () => {
    h = harness();
    const isCard = (text: string) => text.endsWith("\ncall?");
    h.failSends(new ChatSendError(false), isCard);
    await h.message(sam, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    h.failSends(new ChatSendError(true), isCard);
    await h.message(maya, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(h.transport.send).mock.calls.filter(([, text]) => isCard(text))).toHaveLength(2);
    expect(nudges(h)).toEqual([]);
    expect(h.sends().some((text) => text.includes("bluff.example"))).toBe(false);
    expect(h.db.prepare("SELECT count(*) AS count FROM nudges").get()).toEqual({ count: 0 });
  });

  it("gives no nudge without a setup URL", async () => {
    h = harness({ setupUrl: undefined });
    await h.offer();
    expect(h.sends().at(-1)).toMatch(/call\?$/);
    expect(h.db.prepare("SELECT count(*) AS count FROM nudges").get()).toEqual({ count: 0 });
  });
});

describe("what a call bought", () => {
  /** Each paper call's amount and the legs it recorded. */
  const recorded = (db: DatabaseSync) => db.prepare("SELECT amount_micros, legs FROM paper_executions ORDER BY confirmation_id").all()
    .map((row) => ({ amountMicros: BigInt(row.amount_micros as number), legs: decodeLegs(String(row.legs)) }));

  it("says, after the 👀, each leg the paper call recorded at what it put in, and what's left of the amount", async () => {
    h = harness();
    await h.offer();
    h.fund(maya);
    const call = await h.message(maya, "call 20");
    await vi.advanceTimersByTimeAsync(5_000);
    const [paperCall] = recorded(h.db);
    expect(paperCall!.legs).toMatchObject([
      { kind: "perp", symbol: "NVDA", side: "long", collateral: 9_980_000n }, { kind: "event", outcome: "yes", deposit: 10_000_000n },
    ]);
    expect(paperCall!.amountMicros - paperCall!.legs.reduce((sum, leg) => sum + spendOf(leg), 0n)).toBe(20_000n);
    expect(h.posted.slice(-2)).toEqual([
      { kind: "react", messageId: call.messageId, emoji: "👀" },
      { kind: "send", text: bought20, replyTo: call.messageId, link: undefined, id: expect.any(String) },
    ]);
  });

  it("reads what the paper record holds, never a fresh sizing", async () => {
    h = harness();
    const { offerId } = await h.offer();
    h.fund(maya);
    const paperExecutor = new PaperExecutor(h.db);
    const { id } = h.wallets.recordConfirmation({ handle: maya, kind: "basket", ref: offerId, amountMicros: 20_000_000n, eventId: "e", at: start });
    const basketCall = { groupId, offerId, handle: maya, amountMicros: 20_000_000n, confirmationId: id, resumed: false };
    expect((await paperExecutor.callBasket(basketCall)).bought?.legs.map((leg) => leg.spentMicros)).toEqual([9_980_000n, 10_000_000n]);
    // The recorded perp differs from a sizing now: a resumed call says what was recorded.
    h.db.prepare("UPDATE paper_executions SET legs = json_set(legs, '$[0].collateral', '9000000')").run();
    expect(await paperExecutor.callBasket({ ...basketCall, resumed: true })).toEqual({ kind: "done", bought: {
      legs: [{ name: "long nvda", spentMicros: 9_000_000n }, { name: "yes on nvda hits $176 by dec 31", spentMicros: 10_000_000n }], gasMicros: 0n,
    } });
  });

  const perpOnly = labelled("in. long nvda $19.96. $0.04 stays in your wallet.");
  it.each<[string, (cardId: string) => Promise<InboundMessage>, string]>([
    ["call 20", () => h!.message(maya, "call 20"), bought20],
    ["20 in reply to the card", (cardId) => h!.message(maya, "20", { replyTo: cardId }), bought20],
    ["20 in reply to its how-much line", async (cardId) => {
      await h!.message(maya, "call", { replyTo: cardId });
      await vi.advanceTimersByTimeAsync(5_000);
      const asked = h!.posted.at(-1)!;
      return h!.message(maya, "20", { replyTo: asked.kind === "send" ? asked.id : "" });
    }, bought20],
    ["call 20 perp", (cardId) => h!.message(maya, "call 20 perp", { replyTo: cardId }), perpOnly],
    ["call 20 without event", (cardId) => h!.message(maya, "call 20 without event", { replyTo: cardId }), perpOnly],
    // The event takes the whole $20, so nothing's left to mention.
    ["call 20 event", (cardId) => h!.message(maya, "call 20 event", { replyTo: cardId }), labelled("in. yes on nvda hits $176 by dec 31 $20.")],
  ])("says it for %s", async (_how, call, line) => {
    h = harness();
    const { cardId } = await h.offer();
    h.fund(maya);
    const sent = await call(cardId);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posted.slice(-2)).toEqual([
      { kind: "react", messageId: sent.messageId, emoji: "👀" },
      expect.objectContaining({ kind: "send", text: line, replyTo: sent.messageId }),
    ]);
  });

  it("never makes up what a call bought: a live call that only partly went in keeps its own lines", async () => {
    const partial = ["long nvda $9.98 went in.", "yes on nvda hits $176 by dec 31 $10 didn't go through. nothing moved on it."];
    for (const outcome of [{ kind: "done", lines: partial }, { kind: "done" }] satisfies ExecutorOutcome[]) {
      h = harness({ executor: () => ({ callBasket: async () => outcome, payShare: vi.fn() }) });
      await h.offer();
      h.fund(maya);
      const before = h.sends().length;
      await h.message(maya, "call 20");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.sends().slice(before)).toEqual(outcome.lines ?? []);
    }
  });
});

describe("reads after a restart", () => {
  it("reads a group whose take came in before the read was due, and only that app's groups", async () => {
    h = harness();
    // Set up, so no setup nudge follows the card.
    h.fund(sam);
    await h.message(sam, quote);
    h.storage.addMessage("-100", { messageId: "1", memberId: "7", memberName: "…7", text: quote, at: Date.now() }, "telegram");
    await vi.advanceTimersByTimeAsync(10_000);
    await h.restart();
    expect(h.readBeliefs).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs.mock.calls.map(([window]) => window.groupId)).toEqual([groupId]);
    expect(h.sends().at(-1)).toMatch(/call\?$/);
    // Read, so a second restart reads nothing.
    await h.restart();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs).toHaveBeenCalledOnce();
  });
});

describe("startup reads", () => {
  it("reads again after a restart a message stored after the last read, even with an older timestamp", async () => {
    h = harness({ app: "telegram" });
    await h.message("7", "hello", { messageId: "1" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs).toHaveBeenCalledOnce();
    // Stored after that read, but sent before it.
    expect(h.storage.addMessage(groupId, { messageId: "2", memberId: "8", memberName: "…8", text: "late one", at: start + 1_000 }, "telegram"))
      .toBe(true);
    await h.restart();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs).toHaveBeenCalledTimes(2);
    expect(h.readBeliefs.mock.calls[1]![0].messages.map(({ text }) => text)).toEqual(["hello", "late one"]);
    await h.restart();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs).toHaveBeenCalledTimes(2);
  });

  it("marks the group for a read in the same transaction as the message, and only for a new one", () => {
    h = harness();
    const message = { messageId: "m", memberId: sam, memberName: "sam", text: "hi", at: Date.now() };
    expect(h.storage.addMessage("other", message, "imessage")).toBe(true);
    expect(h.db.prepare("SELECT groupId, readThrough FROM reads").all()).toEqual([{ groupId: "other", readThrough: null }]);
    h.db.exec("DELETE FROM reads");
    expect(h.storage.addMessage("other", message, "imessage")).toBe(false);
    expect(h.db.prepare("SELECT count(*) AS count FROM reads").get()).toEqual({ count: 0 });
    // A failed insert leaves no mark.
    expect(() => h!.storage.addMessage("other", { ...message, messageId: "n", text: null as unknown as string }, "imessage")).toThrow();
    expect(h.db.prepare("SELECT count(*) AS count FROM reads").get()).toEqual({ count: 0 });
  });
});

describe("names", () => {
  it("uses the setup name, then \"call me\", then the last four digits, and never the model's", async () => {
    h = harness();
    h.fund(sam, "sammy");
    await h.message(sam, "hi");
    await h.message(maya, "hey");
    await h.message(dev, "yo");
    await h.message(maya, "call me maya");
    await h.message(sam, "call me sam");
    await vi.advanceTimersByTimeAsync(60_000);
    const window = h.readBeliefs.mock.calls[0]![0];
    expect(window.messages.map(({ memberName }) => memberName)).toEqual(["sam", "maya", "…0003", "maya", "sam"]);
    expect(h.wallets.member(sam)?.displayName).toBe("sam");
    expect(h.posted.filter((item) => item.kind === "react")).toEqual([
      { kind: "react", messageId: "msg-4", emoji: "👍" }, { kind: "react", messageId: "msg-5", emoji: "👍" },
    ]);
    // A later setup name wins over the chat one.
    h.wallets.setDisplayName(sam, "samuel", start);
    const names = new ChatMembers(h.db, h.wallets, new ChatIdentities(h.db));
    expect(names.list("imessage", groupId)).toEqual([
      { handle: sam, name: "samuel" }, { handle: maya, name: "maya" }, { handle: dev, name: "…0003" },
    ]);
  });

  it("falls back to the handle's last four characters when it has no digits", () => {
    expect(handleFallback("+14155550001")).toBe("…0001");
    expect(handleFallback("sam.lee@example.com")).toBe("….lee");
  });
});

describe("the bill seam", () => {
  it("hands every message and reaction to the bill handler with the group's names and wallets", async () => {
    const seen: BillContext[] = [];
    h = harness({ bills: { handle: async (context) => { seen.push(context); return false; } } });
    h.fund(sam, "sam");
    await h.message(sam, "lol");
    await h.message(maya, "call me maya");
    await h.react(maya, "msg-1", "❤️");
    await h.react(dev, "msg-1", "👍", { added: false });
    expect(seen.map(({ event }) => event.eventId)).toEqual(["event-msg-1", "event-msg-2", "event-reaction-3", "event-reaction-4"]);
    expect(seen.at(-1)!.members).toEqual([
      { handle: sam, name: "sam" }, { handle: maya, name: "maya" }, { handle: dev, name: "…0003" },
    ]);
    expect([...seen.at(-1)!.wallets.keys()]).toEqual([sam]);
  });

  it("finds a Telegram member's wallet through their binding, and confirms shares under their phone", async () => {
    const payShare = vi.fn(async (): Promise<ExecutorOutcome> => ({ kind: "done" }));
    const outcomes: ExecutorOutcome[] = [];
    const seen: BillContext[] = [];
    h = harness({
      app: "telegram",
      executor: () => ({ callBasket: vi.fn(), payShare }),
      bills: {
        handle: async (context) => {
          seen.push(context);
          if (context.event.kind !== "message" || context.event.text !== "pay") return false;
          const share = { reference: "wager-1", revision: 1, amountMicros: 5_000_000n };
          const confirmationId = context.recordShare(share);
          outcomes.push(confirmationId === undefined
            ? { kind: "failed" }
            : await context.payShare({ ...share, confirmationId, resumed: false }));
          return true;
        },
      },
    });
    h.fund(sam);
    await h.message("7", "pay");
    expect(seen.at(-1)!.wallets.size).toBe(0);
    h.identities.link(h.identities.issue("telegram", "7", Date.now(), "web"), sam, Date.now());
    await h.message("7", "pay");
    expect(outcomes).toEqual([{ kind: "failed" }, { kind: "done" }]);
    expect([...seen.at(-1)!.wallets.keys()]).toEqual(["7"]);
    expect(h.confirmations()).toEqual([expect.objectContaining({ handle: sam, kind: "share", ref: "wager-1#1" })]);
    expect(payShare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ handle: sam }));
  });

  it("lets a consuming handler reply and confirm the sender's own share through the executor", async () => {
    const payShare = vi.fn(async (): Promise<ExecutorOutcome> => ({ kind: "done" }));
    const replies: Promise<string>[] = [];
    const outcomes: ExecutorOutcome[] = [];
    h = harness({
      executor: () => ({ callBasket: vi.fn(), payShare }),
      bills: {
        handle: async (context) => {
          if (context.event.kind !== "message" || context.event.text !== "pay") return false;
          replies.push(context.reply(context.event.messageId, "maya, you're $46. 👍 to pay."));
          const share = { reference: "wager-1", revision: 2, amountMicros: 46_000_000n };
          outcomes.push(await context.payShare({ ...share, confirmationId: context.recordShare(share)!, resumed: false }));
          return true;
        },
      },
    });
    await h.offer();
    h.fund(maya);
    const pay = await h.message(maya, "pay");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await replies[0]).toMatch(/^bluff-/);
    expect(outcomes).toEqual([{ kind: "done" }]);
    expect(h.confirmations()).toEqual([
      { handle: maya, kind: "share", ref: "wager-1#2", amount_micros: 46_000_000, event_id: pay.eventId },
    ]);
    expect(payShare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      groupId, reference: "wager-1", revision: 2, handle: maya, amountMicros: 46_000_000n, confirmationId: expect.any(Number),
      resumed: false,
    }));
  });
});
