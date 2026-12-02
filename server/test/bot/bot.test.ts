import { DatabaseSync } from "node:sqlite";
import type { Transformer } from "grammy";
import type { Message, Update } from "grammy/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Belief } from "../../src/basket/index.ts";
import { createBot, reactToCalledOffer } from "../../src/bot/bot.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import type { ChatWindow } from "../../src/reader/types.ts";

const me = { id: 99, first_name: "Bluff", username: "BluffBot", is_bot: true };
const sam = { id: 7, first_name: "Sam", is_bot: false };
const maya = { id: 8, first_name: "Maya", is_bot: false };
const group = { id: -123, type: "group", title: "Test" } as const;
const start = Date.parse("2026-12-02T01:00:00Z");
const demoQuote = "lol jensen's cooking again, i'm not selling";

function belief(window: ChatWindow, subject = "NVIDIA", position = 0): Belief {
  const source = window.messages[position]!;
  return {
    id: [window.groupId, source.messageId, subject].join("_"),
    groupId: window.groupId,
    memberId: source.memberId,
    messageIds: [source.messageId],
    quote: source.text,
    subject,
    direction: "up",
    horizon: "weeks",
    confidence: "medium",
    tell: null,
    at: source.at,
  };
}

async function harness() {
  const db = new DatabaseSync(":memory:");
  const storage = new BotStorage(db);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const readBeliefs = vi.fn<(window: ChatWindow, now: number) => Promise<Belief[]>>().mockResolvedValue([]);
  const service = createBot("99:offline-test-token", {
    catalog: recordedCatalog(), storage, readBeliefs, logger, random: () => 0,
  });
  const calls: { method: string; payload: unknown; at: number }[] = [];
  let reactionAllowed = true;
  let sendFailure: string | undefined;
  let nextCardId = 200;
  const transport: Transformer = async (_prev, method, payload) => {
    calls.push({ method, payload, at: Date.now() - start });
    let result: unknown;
    switch (method) {
      case "getMe":
        result = me;
        break;
      case "sendMessage":
        if (sendFailure) return { ok: false, error_code: 400, description: sendFailure };
        result = { message_id: nextCardId++ };
        break;
      case "setMessageReaction":
        if (!reactionAllowed) return { ok: false, error_code: 400, description: "REACTION_INVALID" };
        result = true;
        break;
      case "sendChatAction":
        result = true;
        break;
      default:
        throw new Error(`Unexpected mocked API method ${method}`);
    }
    return { ok: true, result: result as never };
  };
  service.bot.api.config.use(transport);
  await service.bot.init();

  let updateId = 0;
  async function message(text: string, overrides: Partial<Message> = {}, edited = false) {
    const id = ++updateId;
    const incoming: Message = {
      message_id: id, date: Math.floor(Date.now() / 1_000), chat: group, from: sam, text, ...overrides,
    };
    const update: Update = { update_id: id, [edited ? "edited_message" : "message"]: incoming };
    await service.bot.handleUpdate(update);
  }

  return {
    ...service, db, logger, readBeliefs, message, calls,
    rejectReactions: () => { reactionAllowed = false; },
    rejectSends: (description: string) => { sendFailure = description; },
    sends: () => calls.filter(({ method }) => method === "sendMessage").map(({ payload }) => payload),
    async close() {
      await service.stop();
      db.close();
    },
  };
}

let testBot: Awaited<ReturnType<typeof harness>>;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  testBot = await harness();
});

afterEach(async () => {
  await testBot.close();
  vi.useRealTimers();
});

describe("group reading", () => {
  it("waits for a lull after the last message and stays quiet until another message", async () => {
    await testBot.message("first");
    await vi.advanceTimersByTimeAsync(25_000);
    await testBot.message("next");
    await vi.advanceTimersByTimeAsync(44_999);
    expect(testBot.readBeliefs).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(testBot.readBeliefs).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      groupId: String(group.id),
      messages: [expect.objectContaining({ text: "first" }), expect.objectContaining({ text: "next" })],
    }), start + 70_000);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(testBot.readBeliefs).toHaveBeenCalledTimes(1);
  });

  it("reads at the fifteenth new message and enforces the group floor on the next burst", async () => {
    for (let count = 0; count < 14; count++) await testBot.message("burst");
    expect(testBot.readBeliefs).not.toHaveBeenCalled();
    await testBot.message("fifteen");
    expect(testBot.readBeliefs).toHaveBeenCalledTimes(1);
    for (let count = 0; count < 15; count++) await testBot.message("next burst");
    await vi.advanceTimersByTimeAsync(59_999);
    expect(testBot.readBeliefs).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(testBot.readBeliefs).toHaveBeenCalledTimes(2);
    expect(testBot.readBeliefs.mock.calls[1]?.[0].messages).toHaveLength(30);
  });

  it("keeps one read in flight per group and reads arrivals after it finishes", async () => {
    let finishRead!: (beliefs: Belief[]) => void;
    testBot.readBeliefs.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
    await testBot.message("first");
    await vi.advanceTimersByTimeAsync(45_000);
    await testBot.message("during read");
    await testBot.message("other group", { chat: { ...group, id: -456 } });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(testBot.readBeliefs.mock.calls.map(([window]) => window.groupId)).toEqual(["-123", "-456"]);
    finishRead([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(testBot.readBeliefs.mock.calls.map(([window]) => window.groupId)).toEqual(["-123", "-456", "-123"]);
  });

  it("ignores private messages, edits, bots, its own ID, and service updates, and accepts captions", async () => {
    await testBot.message("private", { chat: { id: sam.id, first_name: sam.first_name, type: "private" } });
    await testBot.message("edited", {}, true);
    await testBot.message("from another bot", { from: { ...maya, is_bot: true } });
    await testBot.message("from Bluff", { from: { ...me, is_bot: false } });
    await testBot.message("service", { text: undefined, pinned_message: undefined });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.readBeliefs).not.toHaveBeenCalled();
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM messages").get()).toEqual({ count: 0 });
    await testBot.message("photo", { text: undefined, caption: "caption", photo: [] });
    await vi.advanceTimersByTimeAsync(45_000);
    expect(testBot.readBeliefs.mock.calls[0]?.[0].messages).toEqual([
      expect.objectContaining({ text: "caption" }),
    ]);
  });

  it("retries on the next member trigger and keeps chat text out of logs", async () => {
    const chatText = "private words that must never appear in logs";
    testBot.readBeliefs.mockRejectedValueOnce(new Error(chatText));
    await testBot.message(chatText);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(testBot.logger.warn).toHaveBeenCalledExactlyOnceWith("belief read failed", { groupId: "-123" });
    expect(testBot.logger.info).toHaveBeenCalledExactlyOnceWith("using recorded test prices from 2026-12-02");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.readBeliefs).toHaveBeenCalledTimes(1);
    await testBot.message("new words");
    await vi.advanceTimersByTimeAsync(45_000);
    expect(testBot.readBeliefs).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([testBot.logger.info.mock.calls, testBot.logger.warn.mock.calls])).not.toContain(chatText);
  });
});

describe("offers", () => {
  it("types, sends the demo dare and offer, then posts a labeled, linked receipt", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => [belief(window)]);
    await testBot.message(demoQuote);
    await testBot.message("he says that every quarter", { from: maya });

    await vi.advanceTimersByTimeAsync(54_999);
    expect(testBot.sends()).toEqual([]);
    expect(testBot.calls.filter(({ method }) => method === "sendChatAction").map(({ at }) => at))
      .toEqual([47_000, 51_000]);
    await vi.advanceTimersByTimeAsync(2_001);
    const row = testBot.db.prepare("SELECT id, status, messageId FROM offers").get()!;
    expect(row).toEqual({ id: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), status: "open", messageId: "202" });
    expect(testBot.db.prepare("SELECT quote, createdAt FROM beliefs").get())
      .toEqual({ quote: demoQuote, createdAt: start + 45_000 });
    expect(testBot.sends()).toEqual([
      expect.objectContaining({ text: "never put a dollar on it" }),
      expect.objectContaining({ text: expect.stringMatching(/^\$[\d.]+ long nvda\. card's below\. call\?$/) }),
      expect.objectContaining({
        text: expect.stringMatching(/<blockquote>lol jensen's cooking again, i'm not selling<\/blockquote>\n[\s\S]+\n\n<b>test prices from dec 2<\/b>$/),
        parse_mode: "HTML",
        reply_parameters: { message_id: 1, allow_sending_without_reply: true },
        reply_markup: { inline_keyboard: [[{ text: "Call", url: `https://t.me/BluffBot/call?startapp=${row.id}` }]] },
      }),
    ]);
    await reactToCalledOffer(testBot.bot.api, String(group.id), Number(row.messageId));
    expect(testBot.calls.at(-1)).toMatchObject({
      method: "setMessageReaction", payload: { message_id: 202, reaction: [{ type: "emoji", emoji: "👀" }] },
    });
    testBot.rejectReactions();
    await expect(reactToCalledOffer(testBot.bot.api, String(group.id), Number(row.messageId))).resolves.toBeUndefined();
    expect(testBot.logger.warn).not.toHaveBeenCalled();
  });

  it("keeps every receipt, chooses the latest eligible belief, and escapes its exact quote", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => [
      belief(window, "Solana"), { ...belief(window, "NVIDIA", 1), tell: "lowkey" },
    ]);
    await testBot.message("sol is going higher");
    await testBot.message('lowkey nvda > 160 & < 200 "easy"');
    await vi.advanceTimersByTimeAsync(58_000);
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM beliefs").get()).toEqual({ count: 2 });
    expect(testBot.db.prepare("SELECT symbol FROM offers").all()).toEqual([{ symbol: "NVDA" }]);
    expect(testBot.sends().slice(0, 3)).toEqual([
      expect.objectContaining({ text: "you keep saying that" }),
      expect.objectContaining({ text: "'lowkey' is a tell. half size." }),
      expect.objectContaining({ text: expect.stringContaining("call?") }),
    ]);
    expect(testBot.sends()[3]).toMatchObject({
      text: expect.stringContaining("<blockquote>lowkey nvda &gt; 160 &amp; &lt; 200 &quot;easy&quot;</blockquote>"),
      reply_parameters: { message_id: 2, allow_sending_without_reply: true },
    });
  });

  it("releases an offer that fails before delivery and logs only IDs", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => [belief(window)]);
    testBot.rejectSends(demoQuote);
    await testBot.message(demoQuote);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM offers").get()).toEqual({ count: 0 });
    expect(testBot.db.prepare("SELECT quote FROM beliefs").get()).toEqual({ quote: demoQuote });
    expect(testBot.logger.warn).toHaveBeenCalledExactlyOnceWith("offer send failed", {
      groupId: "-123", offerId: expect.any(String),
    });
    expect(JSON.stringify(testBot.logger.warn.mock.calls)).not.toContain(demoQuote);
  });

  it("cancels a queued offer during shutdown and keeps its belief", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => [belief(window)]);
    await testBot.message(demoQuote);
    await vi.advanceTimersByTimeAsync(46_000);
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM offers").get()).toEqual({ count: 1 });
    await testBot.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.sends()).toEqual([]);
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM offers").get()).toEqual({ count: 0 });
    expect(testBot.db.prepare("SELECT quote FROM beliefs").get()).toEqual({ quote: demoQuote });
  });

  it("makes no second offer for either a duplicate belief or a new belief with the same position", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => [belief(window), belief(window, "NVIDIA", 1)]);
    testBot.readBeliefs.mockImplementationOnce(async (window) => [belief(window)]);
    await testBot.message(demoQuote);
    await vi.advanceTimersByTimeAsync(60_000);
    await testBot.message("still bullish on nvda");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM beliefs").get()).toEqual({ count: 2 });
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM offers").get()).toEqual({ count: 1 });
    expect(testBot.sends()).toHaveLength(3);
  });

  it("reserves at most three offers for one member across concurrently read groups", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => {
      const symbols = ["NVDA", "BTC", "SOL", "TSLA"];
      return [belief(window, symbols[-Number(window.groupId) - 1])];
    });
    for (const id of [-1, -2, -3, -4]) await testBot.message("a different belief", { chat: { ...group, id } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM beliefs").get()).toEqual({ count: 4 });
    expect(testBot.db.prepare("SELECT symbol, status FROM offers ORDER BY groupId").all()).toEqual([
      { symbol: "NVDA", status: "open" }, { symbol: "BTC", status: "open" }, { symbol: "SOL", status: "open" },
    ]);
    expect(testBot.sends()).toHaveLength(9);
  });
});

describe("stock replies", () => {
  it("sends a stock reply after the full offer in the same group", async () => {
    testBot.readBeliefs.mockImplementationOnce(async (window) => [belief(window)]);
    await testBot.message(demoQuote);
    await vi.advanceTimersByTimeAsync(46_000);
    await testBot.message("@BluffBot are you a bot?");
    await vi.advanceTimersByTimeAsync(21_000);
    expect(testBot.sends()).toEqual([
      expect.objectContaining({ text: "never put a dollar on it" }),
      expect.objectContaining({ text: expect.stringContaining("call?") }),
      expect.objectContaining({ text: expect.stringContaining("test prices from dec 2") }),
      expect.objectContaining({ text: "yeah. still better at this than you." }),
    ]);
  });

  it("answers only recognized questions directed at Bluff, including replies and case-insensitive mentions", async () => {
    await testBot.message("are you a bot?");
    await testBot.message("@BluffBotExtra are you a bot?");
    await testBot.message("@bluffbot hey");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(testBot.sends()).toHaveLength(0);

    const previous = {
      message_id: 45, date: Math.floor(start / 1_000), chat: group, from: me, text: "call?",
      reply_to_message: undefined,
    };
    await testBot.message("are you a bot?", { reply_to_message: previous });
    await vi.advanceTimersByTimeAsync(10_000);
    await testBot.message("what should i buy? @BluffBot");
    await vi.advanceTimersByTimeAsync(10_000);
    await testBot.message("@BLUFFBOT what do you think of tsla?");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(testBot.sends()).toEqual([
      expect.objectContaining({ text: "yeah. still better at this than you." }),
      expect.objectContaining({ text: "i don't do picks. say what you think and i'll back it." }),
      expect.objectContaining({ text: "i don't have takes. you do." }),
    ]);
  });
});
