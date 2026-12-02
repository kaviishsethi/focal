import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sizeBasket } from "../../src/basket/index.ts";
import type { Belief, EventBelief, EventMarket, MarketRelation } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { isThumbsUp, parseCall, parseCallMe } from "../../src/bot/commands.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import type { Executor, ExecutorOutcome } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import type { SplitContext, SplitHandler } from "../../src/bot/splits.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { ChatSendError, handleFallback } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage, InboundReaction } from "../../src/bot/transport.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const groupId = "group-1";
const sam = "+14155550001";
const maya = "+14155550002";
const dev = "+14155550003";
const quote = "lol jensen's cooking again, i'm not selling";
const day = 24 * 3_600_000;

function belief(window: ChatWindow): Belief {
  const source = window.messages.find((message) => message.text === quote)!;
  return {
    kind: "price", id: `belief-${source.messageId}`, groupId: window.groupId, memberId: source.memberId,
    messageIds: [source.messageId], quote: source.text, subject: "NVIDIA", ticker: null, assetClass: "equity",
    direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: source.at,
  };
}

type Posted = { kind: "send"; text: string; replyTo?: string; link?: boolean; id: string }
  | { kind: "react"; messageId: string; emoji: string };

function harness(options: { executor?: (db: DatabaseSync) => Executor; splits?: SplitHandler } = {}) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const readBeliefs = vi.fn<(window: ChatWindow, now: number) => Promise<Belief[]>>()
    .mockImplementation(async (window) => window.messages.some((m) => m.text === quote) ? [belief(window)] : []);
  const readMarkets = vi.fn<(belief: EventBelief, candidates: readonly EventMarket[], now: number) =>
    Promise<MarketRelation[]>>().mockResolvedValue([]);
  const posted: Posted[] = [];
  const typing: number[] = [];
  let nextId = 1;
  let failSend: { error: ChatSendError; when: (text: string) => boolean } | undefined;
  const transport: ChatTransport = {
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
  };
  const executor = options.executor?.(db) ?? new PaperExecutor(db);
  const startLoop = (executor: Executor) => createChatLoop({
    transport, storage, members, wallets, executor, splits: options.splits, catalog: recordedCatalog(),
    readBeliefs, readMarkets, setupUrl: "https://bluff.example/setup", logger, random: () => 0,
  });
  const loop = startLoop(executor);
  let event = 0;

  const message = async (handle: string, text: string, extra: Partial<InboundMessage> = {}) => {
    const id = extra.messageId ?? `msg-${++event}`;
    const inbound: InboundMessage = {
      kind: "message", eventId: `event-${id}`, groupId, messageId: id, handle, fallbackName: handleFallback(handle),
      text, media: [], at: Date.now(), directed: false, directedText: text, ...extra,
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
  const offer = async () => {
    await message(sam, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    const row = db.prepare("SELECT id, messageId FROM offers").get()!;
    return { offerId: String(row.id), cardId: String(row.messageId) };
  };
  const confirmations = () => db.prepare("SELECT handle, kind, ref, amount_micros, event_id FROM money_confirmations ORDER BY id").all();
  const sends = () => posted.filter((item) => item.kind === "send").map((item) => item.kind === "send" ? item.text : "");
  return {
    db, wallets, storage, members, loop, logger, readBeliefs, transport, posted, typing, message, react, fund, offer,
    confirmations, sends,
    /** A new process on the same database and chat: a fresh loop with its own executor. */
    restart: (executor: Executor) => startLoop(executor),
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
    ["call", { kind: "card" }],
    ["Call", { kind: "card" }],
    ["  CALL ", { kind: "card" }],
    ["call 20", { kind: "amount", amountMicros: 20_000_000n }],
    ["call $20", { kind: "amount", amountMicros: 20_000_000n }],
    ["call 7.50", { kind: "amount", amountMicros: 7_500_000n }],
    ["call 7.5", { kind: "amount", amountMicros: 7_500_000n }],
    ["call 10000", { kind: "amount", amountMicros: 10_000_000_000n }],
    ["call 10000.01", { kind: "too_big" }],
    ["call 25000", { kind: "too_big" }],
  ])("%s is a call", (text, call) => {
    expect(parseCall(text)).toEqual(call);
  });

  it.each(["call me sam", "call it", "call 20%", "call -5", "call 1e3", "call 0", "call 7.505", "call!", "call 20 now",
    "i'd call that", "calls", "call $", "call 20$", "call 1,000"])("%j isn't", (text) => {
    expect(parseCall(text)).toBeUndefined();
  });

  it("reads exactly \"call me <name>\" with a name the setup page would take", () => {
    expect(parseCallMe("call me sam")).toBe("sam");
    expect(parseCallMe("Call me Mary-Jo")).toBe("mary-jo");
    expect(parseCallMe("call me 123")).toBeUndefined();
    expect(parseCallMe("you can call me sam")).toBeUndefined();
    expect(parseCallMe("call me")).toBeUndefined();
  });

  it("takes 👍 in any skin tone and nothing else", () => {
    expect(["👍", "👍🏽"].every(isThumbsUp)).toBe(true);
    expect(["👎", "❤️", "👍👍", "+1"].some(isThumbsUp)).toBe(false);
  });
});

describe("offers", () => {
  it("posts the dare, the chat line, then a plain-text card threaded on the take, ending call?", async () => {
    h = harness();
    await h.offer();
    const take = "msg-1";
    const card = h.posted.at(-1)!;
    expect(h.sends().slice(0, 2)).toEqual([expect.any(String), expect.stringMatching(/^\$[\d.]+ long nvda\. card's below\. call\?$/)]);
    expect(card).toMatchObject({ kind: "send", replyTo: take });
    expect(card.kind === "send" && card.text.split("\n")).toEqual([
      quote, "bullish NVDA · a few weeks · medium", expect.stringMatching(/^long NVDA perp · \$[\d.]+$/),
      expect.stringMatching(/^max loss \$[\d.]+$/), "test prices from dec 2", "paper mode. no real money moves.", "call?",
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
  it("takes a call without a reply on the newest open card, for the card's amount", async () => {
    h = harness();
    const { offerId, cardId } = await h.offer();
    h.fund(sam, "sam");
    const call = await h.message(sam, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    const basket = h.storage.basket(offerId)!;
    expect(h.confirmations()).toEqual([
      { handle: sam, kind: "basket", ref: offerId, amount_micros: Number(basket.maxLoss), event_id: call.eventId },
    ]);
    expect(h.posted.slice(-2)).toEqual([
      { kind: "react", messageId: call.messageId, emoji: "👀" },
      { kind: "send", text: "paper mode. no real money moves.", replyTo: call.messageId, link: undefined, id: expect.any(String) },
    ]);
    expect(h.db.prepare("SELECT status FROM offers").get()).toEqual({ status: "called" });
    expect(h.db.prepare("SELECT kind, ref, handle FROM paper_executions").all()).toEqual([{ kind: "basket", ref: offerId, handle: sam }]);
    expect(cardId).toMatch(/^bluff-/);
  });

  it("lets another member tail by reply with their own amount, and by 👍 on the card", async () => {
    h = harness();
    const { offerId, cardId } = await h.offer();
    h.fund(maya);
    h.fund(dev);
    const tail = await h.message(maya, "call $10", { replyTo: cardId });
    const thumbs = await h.react(dev, cardId);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.confirmations()).toEqual([
      { handle: maya, kind: "basket", ref: offerId, amount_micros: 10_000_000, event_id: tail.eventId },
      { handle: dev, kind: "basket", ref: offerId, amount_micros: Number(h.storage.basket(offerId)!.maxLoss), event_id: thumbs.eventId },
    ]);
    expect(h.posted).toContainEqual({ kind: "react", messageId: cardId, emoji: "👀" });
  });

  it("takes a reply on the take the card was threaded under as a call on that card", async () => {
    h = harness();
    const { offerId } = await h.offer();
    h.fund(maya);
    await h.message(maya, "call 5", { replyTo: "msg-1" });
    expect(h.confirmations()).toEqual([expect.objectContaining({ handle: maya, ref: offerId })]);
  });

  it("ignores a 👍 or a call reply on anything that isn't a card, and a removed 👍", async () => {
    h = harness();
    const { cardId } = await h.offer();
    h.fund(maya);
    await h.message(dev, "something else", { messageId: "other" });
    await h.message(maya, "call", { replyTo: "other" });
    await h.react(maya, "other");
    await h.react(maya, cardId, "👍", { added: false });
    await h.react(maya, cardId, "❤️");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.confirmations()).toEqual([]);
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
    await h.message(maya, "call 5", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().slice(-2)).toEqual(["that one's gone.", "that one's gone."]);
    expect(h.confirmations()).toEqual([]);
  });

  it("sends a member without a wallet or signer the setup line, then the link as its own message", async () => {
    h = harness();
    await h.offer();
    h.wallets.saveMember({ handle: dev, privyUserId: "p", walletId: "w", address: "a" }, start);
    const first = await h.message(maya, "call");
    await h.message(dev, "call");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.posted.slice(-4)).toEqual([
      expect.objectContaining({ text: "one link, once. then it's all in here.", replyTo: first.messageId }),
      expect.objectContaining({ text: "https://bluff.example/setup", link: true, replyTo: undefined }),
      expect.objectContaining({ text: "one link, once. then it's all in here." }),
      expect.objectContaining({ text: "https://bluff.example/setup", link: true }),
    ]);
    expect(h.confirmations()).toEqual([]);
  });

  it("tells a paused member how to turn Bluff back on", async () => {
    h = harness();
    await h.offer();
    h.fund(maya);
    h.wallets.setPaused(maya, true, start);
    await h.message(maya, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().at(-1)).toBe("you paused me. /access to turn me back on.");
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
      `$0.01 is under the minimum for this one. call ${dollars} or more.`,
      "say it again with the amount.",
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
    expect(h.sends().filter((text) => text === "you're already in.")).toHaveLength(1);
    expect(h.confirmations()).toEqual([expect.objectContaining({ amount_micros: 10_000_000, ref: offerId })]);
  });

  it.each<[string, ExecutorOutcome, boolean]>([
    ["that's more than you've got. add money or call less.", { kind: "insufficient_funds" }, true],
    ["didn't go through. nothing moved.", { kind: "failed" }, true],
    ["$3 is under the minimum for this one. call 5 or more.", { kind: "below_minimum", minimumMicros: 4_200_000n }, true],
    ["not sure that went through. checking.", { kind: "ambiguous" }, false],
  ])("answers %j, and lets the member go again only when nothing moved", async (line, outcome, again) => {
    const callBasket = vi.fn(async (): Promise<ExecutorOutcome> => outcome);
    h = harness({ executor: () => ({ callBasket, payShare: vi.fn() }) });
    await h.offer();
    h.fund(maya);
    await h.message(maya, "call 3");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().at(-1)).toBe(line);
    await h.message(maya, "call 3");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(callBasket).toHaveBeenCalledTimes(again ? 2 : 1);
    if (!again) expect(h.sends().at(-1)).toBe("you're already in.");
  });

  it("frees the member to call again when a call fails before its confirmation is recorded", async () => {
    h = harness();
    const { offerId } = await h.offer();
    h.fund(maya);
    const stored = String(h.db.prepare("SELECT basket FROM offers").get()!.basket);
    h.db.prepare("UPDATE offers SET basket = json_set(basket, '$.legs', json('[]'))").run();
    await expect(h.message(maya, "call")).rejects.toThrow();
    expect(h.db.prepare("SELECT outcome FROM chat_calls").get()).toEqual({ outcome: "failed" });
    h.db.prepare("UPDATE offers SET basket = ?").run(stored);
    await h.message(maya, "call");
    expect(h.confirmations()).toEqual([expect.objectContaining({ handle: maya, ref: offerId })]);
  });

  it("refuses events once stopped, so an inbox keeps them for the next start", async () => {
    h = harness();
    await h.loop.stop();
    await expect(h.message(maya, "call")).rejects.toThrow("stopped");
  });

  it("says a live call's own lines: after the 👀 when it went in, in place of the usual line when it didn't", async () => {
    const gas = "about $1.48 of that went to sol for network fees. it stays yours.";
    const outcomes: ExecutorOutcome[] = [
      { kind: "done", lines: ["long nvda $4.92 went in.", "yes on nvda hits $176 $5 didn't go through. nothing moved on it.", gas] },
      { kind: "failed", lines: ["didn't go through.", gas, "nothing else moved."] },
    ];
    for (const outcome of outcomes) {
      const callBasket = vi.fn(async (): Promise<ExecutorOutcome> => outcome);
      h = harness({ executor: () => ({ callBasket, payShare: vi.fn() }) });
      await h.offer();
      h.fund(maya);
      await h.message(maya, "call");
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
      text: "call", media: [], at: Date.now(), directed: false, directedText: "call", replyTo: cardId,
    };
    void h.loop.receive(call);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stalled).toHaveBeenCalledTimes(1);
    // Redelivered while it runs here: nothing happens twice.
    await h.loop.receive(call);
    expect(stalled).toHaveBeenCalledTimes(1);

    const lines = ["long nvda $4.92 went in."];
    const resumed = vi.fn(async (): Promise<ExecutorOutcome> => ({ kind: "done", lines }));
    const next = h.restart({ callBasket: resumed, payShare: vi.fn() });
    await next.receive(call);
    await vi.advanceTimersByTimeAsync(5_000);
    const [confirmation] = h.confirmations();
    expect(resumed).toHaveBeenCalledWith({
      groupId, offerId, handle: maya, amountMicros: BigInt(confirmation!.amount_micros as number), confirmationId: 1,
    });
    expect(h.posted.some((p) => p.kind === "react" && p.messageId === "call" && p.emoji === "👀")).toBe(true);
    expect(h.sends().at(-1)).toBe(lines[0]);
    expect(h.db.prepare("SELECT outcome FROM chat_calls WHERE event_id = 'event-call'").get()).toEqual({ outcome: "done" });
    // Finished: a later redelivery is only a redelivery.
    await next.receive(call);
    expect(resumed).toHaveBeenCalledTimes(1);
    await next.stop();
  });

  it("frees a call the stop caught before its confirmation was recorded, without running it", async () => {
    const callBasket = vi.fn(async (): Promise<ExecutorOutcome> => ({ kind: "done" }));
    h = harness({ executor: () => ({ callBasket, payShare: vi.fn() }) });
    const { offerId } = await h.offer();
    h.fund(maya);
    h.members.beginCall("event-msg-cut", offerId, maya, Date.now());
    await h.message(maya, "call", { messageId: "msg-cut" });
    expect(callBasket).not.toHaveBeenCalled();
    expect(h.db.prepare("SELECT outcome FROM chat_calls WHERE event_id = 'event-msg-cut'").get()).toEqual({ outcome: "failed" });
    await h.message(maya, "call");
    expect(callBasket).toHaveBeenCalledTimes(1);
  });

  it("treats an executor that throws as ambiguous", async () => {
    h = harness({ executor: () => ({ callBasket: async () => { throw new Error("boom"); }, payShare: vi.fn() }) });
    await h.offer();
    h.fund(maya);
    await h.message(maya, "call");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sends().at(-1)).toBe("not sure that went through. checking.");
    expect(h.db.prepare("SELECT outcome FROM chat_calls").get()).toEqual({ outcome: "ambiguous" });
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
    const names = new ChatMembers(h.db, h.wallets);
    expect(names.list(groupId)).toEqual([
      { handle: sam, name: "samuel" }, { handle: maya, name: "maya" }, { handle: dev, name: "…0003" },
    ]);
  });

  it("falls back to the handle's last four characters when it has no digits", () => {
    expect(handleFallback("+14155550001")).toBe("…0001");
    expect(handleFallback("sam.lee@example.com")).toBe("….lee");
  });
});

describe("the split seam", () => {
  it("hands every message and reaction to the split handler with the group's names and wallets", async () => {
    const seen: SplitContext[] = [];
    h = harness({ splits: { handle: async (context) => { seen.push(context); return false; } } });
    h.fund(sam, "sam");
    await h.message(sam, "dinner was $184, split 4");
    await h.message(maya, "call me maya");
    await h.react(maya, "msg-1", "❤️");
    await h.react(dev, "msg-1", "👍", { added: false });
    expect(seen.map(({ event }) => event.eventId)).toEqual(["event-msg-1", "event-msg-2", "event-reaction-3", "event-reaction-4"]);
    expect(seen.at(-1)!.members).toEqual([
      { handle: sam, name: "sam" }, { handle: maya, name: "maya" }, { handle: dev, name: "…0003" },
    ]);
    expect([...seen.at(-1)!.wallets.keys()]).toEqual([sam]);
  });

  it("lets a consuming handler reply and confirm the sender's own share through the executor", async () => {
    const payShare = vi.fn(async (): Promise<ExecutorOutcome> => ({ kind: "done" }));
    const replies: Promise<string>[] = [];
    const outcomes: ExecutorOutcome[] = [];
    h = harness({
      executor: () => ({ callBasket: vi.fn(), payShare }),
      splits: {
        handle: async (context) => {
          if (context.event.kind !== "message" || context.event.text !== "pay") return false;
          replies.push(context.reply(context.event.messageId, "maya, you're $46. 👍 to pay."));
          outcomes.push(await context.confirmShare({ reference: "split-1", revision: 2, amountMicros: 46_000_000n }));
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
      { handle: maya, kind: "share", ref: "split-1#2", amount_micros: 46_000_000, event_id: pay.eventId },
    ]);
    expect(payShare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      groupId, reference: "split-1", revision: 2, handle: maya, amountMicros: 46_000_000n, confirmationId: expect.any(Number),
    }));
  });
});
