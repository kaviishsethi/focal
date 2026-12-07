import { DatabaseSync } from "node:sqlite";
import type { Transformer } from "grammy";
import type { Message, Update } from "grammy/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Belief, EventBelief, EventMarket, MarketRelation, OfferText } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { createTelegram, telegramName } from "../../src/bot/telegram.ts";
import type { InboundEvent } from "../../src/bot/transport.ts";
import { offerCard } from "../../src/bot/voice.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const me = { id: 99, first_name: "Bluff", username: "BluffBot", is_bot: true };
const sam = { id: 7, first_name: "Sam", is_bot: false };
const maya = { id: 8, first_name: "Maya", is_bot: false };
const group = { id: -123, type: "group", title: "Test" } as const;
const start = Date.parse("2026-12-02T01:00:00Z");
const demoQuote = "lol jensen's cooking again, i'm not selling";

const classes: Record<string, "crypto" | "equity"> = {
  NVIDIA: "equity", NVDA: "equity", TSLA: "equity", Solana: "crypto", SOL: "crypto", BTC: "crypto",
};

function belief(window: ChatWindow, subject = "NVIDIA", position = 0): Belief {
  const source = window.messages[position]!;
  return {
    kind: "price",
    id: [window.groupId, source.messageId, subject].join("_"),
    groupId: window.groupId,
    memberId: source.memberId,
    messageIds: [source.messageId],
    quote: source.text,
    subject,
    ticker: null,
    assetClass: classes[subject] ?? "equity",
    direction: "up",
    horizon: "weeks",
    confidence: "medium",
    tell: null,
    at: source.at,
  };
}

/** `tap` sees every event the bot hands the loop, before the loop does. */
async function harness(tap?: (event: InboundEvent) => void) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const readBeliefs = vi.fn<(window: ChatWindow, now: number) => Promise<Belief[]>>().mockResolvedValue([]);
  const readMarkets = vi.fn<(belief: EventBelief, candidates: readonly EventMarket[], now: number) =>
    Promise<MarketRelation[]>>().mockResolvedValue([]);
  const telegram = createTelegram("99:offline-test-token", logger);
  const { bot, listen } = telegram;
  const loop = createChatLoop({
    transport: telegram.transport, storage, members: new ChatMembers(db, wallets, identities), identities, wallets,
    executor: new PaperExecutor(db),
    catalog: recordedCatalog(), readBeliefs, readMarkets, logger, random: () => 0,
    setupUrl: "https://bluff.example/setup",
  });
  listen((event) => { tap?.(event); return loop.receive(event); });
  const service = { bot, transport: telegram.transport, stop: () => loop.stop() };
  const calls: { method: string; payload: unknown; at: number }[] = [];
  let reactionAllowed = true;
  let sendFailure: string | undefined;
  let quoteFailure: { error_code: number; description: string } | undefined;
  let nextCardId = 200;
  const files: Record<string, { file_unique_id: string; file_size: number; file_path: string }> = {
    mid: { file_unique_id: "m", file_size: 2_000, file_path: "photos/mid.jpg" },
    grown: { file_unique_id: "g", file_size: 20 * 1024 * 1024, file_path: "photos/grown.jpg" },
  };
  const transport: Transformer = async (_prev, method, payload) => {
    calls.push({ method, payload, at: Date.now() - start });
    let result: unknown;
    switch (method) {
      case "getMe":
        result = me;
        break;
      case "sendMessage":
        if (sendFailure) return { ok: false, error_code: 400, description: sendFailure };
        if (quoteFailure && (payload as { reply_parameters?: { quote?: string } }).reply_parameters?.quote !== undefined) {
          return { ok: false, ...quoteFailure };
        }
        result = { message_id: nextCardId++ };
        break;
      case "setMessageReaction":
        if (!reactionAllowed) return { ok: false, error_code: 400, description: "REACTION_INVALID" };
        result = true;
        break;
      case "sendChatAction":
        result = true;
        break;
      case "getFile":
        result = { ...files[(payload as { file_id: string }).file_id], file_id: (payload as { file_id: string }).file_id };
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

  async function react(messageId: number, emoji: string, from = sam) {
    const id = ++updateId;
    await service.bot.handleUpdate({
      update_id: id,
      message_reaction: {
        chat: group, message_id: messageId, user: from, date: Math.floor(Date.now() / 1_000),
        old_reaction: [], new_reaction: [{ type: "emoji", emoji: emoji as "👍" }],
      },
    });
  }

  return {
    ...service, db, wallets, identities, logger, readBeliefs, readMarkets, message, react, calls,
    rejectReactions: () => { reactionAllowed = false; },
    rejectSends: (description: string) => { sendFailure = description; },
    rejectQuotes: (error_code: number, description: string) => { quoteFailure = { error_code, description }; },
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

describe("photos", () => {
  it("drops a photo with no caption, and hands a captioned one on as chatter with its largest size", async () => {
    await testBot.close();
    const seen: InboundEvent[] = [];
    testBot = await harness((event) => { seen.push(event); });
    const size = (file_id: string, file_size: number) => ({ file_id, file_unique_id: file_id, width: 90, height: 90, file_size });
    await testBot.message("", { text: undefined, photo: [size("small", 1_000), size("mid", 2_000)] });
    expect(seen).toEqual([]);
    await testBot.message("", { text: undefined, caption: "look", photo: [size("small", 1_000), size("mid", 2_000)] });
    expect(seen).toEqual([
      expect.objectContaining({ kind: "message", text: "look", original: false, media: [{ url: "mid", mimeType: "image/jpeg" }] }),
    ]);
  });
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

  it("names members by their Telegram first name until Bluff's record has a name, kept fresh as they speak or react", async () => {
    await testBot.message("first");
    await testBot.react(1, "❤️", maya);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(testBot.readBeliefs.mock.calls[0]?.[0].messages).toEqual([expect.objectContaining({ memberName: "sam" })]);
    expect(testBot.db.prepare("SELECT handle, fallback FROM chat_members ORDER BY handle").all())
      .toEqual([{ handle: "7", fallback: "sam" }, { handle: "8", fallback: "maya" }]);
    // maya changes her profile name; an emoji-only one falls back to the digits.
    await testBot.message("second", { from: { ...maya, first_name: "Mary Jane 🌸" } });
    await testBot.message("third", { from: { id: 9, first_name: "🌸✨", is_bot: false } });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(testBot.readBeliefs.mock.calls[1]?.[0].messages.map(({ memberName }) => memberName)).toEqual(["sam", "mary jane", "…9"]);
  });

  it("names a member who finished setup by their setup name, through their identity's binding", async () => {
    // The founder's live test, 3 Dec: Telegram first name "Kaviish", set up as "kav", and Bluff still said "…6665".
    const founder = { id: 1234566665, first_name: "Kaviish", is_bot: false };
    const phone = "+14155550042";
    await testBot.message("first", { from: founder });
    await vi.advanceTimersByTimeAsync(45_000);
    expect(testBot.readBeliefs.mock.calls[0]?.[0].messages.map(({ memberName }) => memberName)).toEqual(["kaviish"]);
    testBot.wallets.saveMember({ handle: phone, privyUserId: "privy-kav", walletId: "wallet-kav", address: "addr" }, start);
    testBot.wallets.setDisplayName(phone, "kav", start);
    expect(testBot.identities.link(testBot.identities.issue("telegram", String(founder.id), Date.now(), "web"), phone, Date.now()))
      .toBe(true);
    await testBot.message("second", { from: founder });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(testBot.readBeliefs.mock.calls[1]?.[0].messages.map(({ memberName }) => memberName)).toEqual(["kav", "kav"]);
  });

  it("puts \"call me\" over the first name, and the setup name over \"call me\"", async () => {
    const names = () => new ChatMembers(testBot.db, testBot.wallets, testBot.identities).names("telegram", String(group.id));
    await testBot.message("hi");
    expect(names()(String(sam.id))).toBe("sam");
    await testBot.message("call me sammy");
    expect(names()(String(sam.id))).toBe("sammy");
    const phone = "+14155550007";
    testBot.wallets.saveMember({ handle: phone, privyUserId: "privy-sam", walletId: "wallet-sam", address: "addr" }, start);
    testBot.wallets.setDisplayName(phone, "samuel", start);
    testBot.identities.link(testBot.identities.issue("telegram", String(sam.id), Date.now(), "web"), phone, Date.now());
    expect([names()(String(sam.id)), names()(phone)]).toEqual(["samuel", "samuel"]);
  });

  it("tells apart two members of a group with the same first name by their digits, and only in that group", async () => {
    const sam1 = { id: 1001234, first_name: "Sam", is_bot: false };
    const sam2 = { id: 1005678, first_name: "sam 🔥", is_bot: false };
    await testBot.message("one", { from: sam1 });
    await testBot.message("two", { from: sam2 });
    await testBot.message("elsewhere", { from: sam1, chat: { ...group, id: -456 } });
    await vi.advanceTimersByTimeAsync(45_000);
    const windows = new Map(testBot.readBeliefs.mock.calls.map(([window]) => [window.groupId, window.messages.map(({ memberName }) => memberName)]));
    expect(windows).toEqual(new Map([["-123", ["sam …1234", "sam …5678"]], ["-456", ["sam"]]]));
  });

  it("makes a name of a first name only by the setup page's rules", () => {
    expect(["Kaviish", "Mary Jane 🌸", "🌸✨", "Kav (work)", "Maximilian Alexander-Smith", "Sam🇺🇸", "<b>Sam</b>", "Sam <script>"]
      .map(telegramName)).toEqual(["kaviish", "mary jane", undefined, "kav", "maximilian", "sam", undefined, "sam"]);
  });

  it("escapes every line of the HTML card, so no name or quote in it can be markup", () => {
    const text: OfferText = { card: { lines: ["the quote", "sam & <maya>'s \"call\""], amountMicros: 20_000_000n, drop: "event" }, chatLines: [] };
    expect(offerCard(text, ["<paper>"], true))
      .toBe("sam &amp; &lt;maya&gt;'s &quot;call&quot;\n\n<b>call 20 · fade 20 · drop event</b>\n<b>&lt;paper&gt;</b>");
  });

  it("ignores private messages, edits, bots, its own ID, and service updates, and accepts captions", async () => {
    // A user's own private chat is their DM (see "a private chat is a DM"); someone else's words in it never are.
    await testBot.message("private", { chat: { id: sam.id, first_name: sam.first_name, type: "private" }, from: maya });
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

it("requires the original Telegram reply and preserves its topic for a verdict", async () => {
  await testBot.transport.send(String(group.id), "verdict", {
    replyTo: "42", topicId: 8, requireReply: true,
  }, new AbortController().signal);
  expect(testBot.sends()).toEqual([expect.objectContaining({
    message_thread_id: 8,
    reply_parameters: { message_id: 42, allow_sending_without_reply: false },
  })]);
});

describe("offers", () => {
  it("types, sends the demo dare and offer, then posts a labeled HTML card as a plain reply to a whole-message take", async () => {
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
      expect.objectContaining({ text: "priced that on solana if anyone wants in." }),
      expect.objectContaining({ text: "long nvda and a yes. card's below." }),
      {
        chat_id: String(group.id),
        // The reply shows the take, so the card opens on its summary.
        text: "bullish NVDA · a few weeks · medium\nlong NVDA perp · $156.72\nyes 47¢ · NVDA hits $176 by dec 31\nmin $5.16\n"
          + "at $20: right +$7.06 · flat -$5 · max loss $19.89\n\n"
          + "<b>call 20 · drop event</b>\n<b>test prices from dec 2</b>\n<b>paper mode. no real money moves.</b>",
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_parameters: { message_id: 1, allow_sending_without_reply: true },
      },
    ]);
  });

  it("keeps every receipt, chooses the latest eligible belief, and quotes its exact words when they're part of the message", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => [
      belief(window, "Solana"), { ...belief(window, "NVIDIA", 1), quote: "lowkey nvda > 160 & < 200", tell: "lowkey" },
    ]);
    await testBot.message("sol is going higher");
    await testBot.message('lowkey nvda > 160 & < 200 "easy"');
    await vi.advanceTimersByTimeAsync(58_000);
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM beliefs").get()).toEqual({ count: 2 });
    expect(testBot.db.prepare("SELECT kind, key, side FROM offer_keys WHERE kind = 'price'").all()).toEqual([{ kind: "price", key: "NVDA", side: "up" }]);
    // Their first nvda take: a sol take before it is a different subject, so nothing to keep saying.
    // A tell never changes the card, so it says nothing about one.
    expect(testBot.sends().slice(0, 2)).toEqual([
      expect.objectContaining({ text: "priced that on solana if anyone wants in." }),
      expect.objectContaining({ text: "long nvda and a yes. card's below." }),
    ]);
    expect(testBot.sends()[2]).toMatchObject({
      text: expect.stringMatching(/^bullish NVDA · /),
      reply_parameters: { message_id: 2, allow_sending_without_reply: true, quote: "lowkey nvda > 160 & < 200" },
    });
    expect((testBot.sends()[2] as { text: string }).text).not.toContain("blockquote");
  });

  it("resends a card once without its quote when Telegram can't find the quote, and never after an ambiguous failure", async () => {
    const take = 'lowkey nvda > 160 & < 200 "easy"';
    testBot.readBeliefs.mockImplementation(async (window) => [{ ...belief(window), quote: "nvda > 160" }]);
    testBot.rejectQuotes(400, "Bad Request: QUOTE_TEXT_INVALID");
    await testBot.message(take);
    await vi.advanceTimersByTimeAsync(60_000);
    const cards = () => (testBot.sends() as { text: string; reply_parameters?: object }[]).filter(({ text }) => text.startsWith("bullish"));
    expect(cards().map(({ reply_parameters }) => reply_parameters)).toEqual([
      { message_id: 1, allow_sending_without_reply: true, quote: "nvda > 160" },
      { message_id: 1, allow_sending_without_reply: true },
    ]);
    expect(testBot.db.prepare("SELECT messageId FROM offers").get()).toEqual({ messageId: "202" });

    // A refusal about anything else, or a failure that may have posted, is never sent again.
    for (const [code, description, kept] of [[400, "Bad Request: chat not found", 0], [500, "Internal Server Error: quote", 1]] as const) {
      await testBot.close();
      testBot = await harness();
      testBot.readBeliefs.mockImplementation(async (window) => [{ ...belief(window), quote: "nvda > 160" }]);
      testBot.rejectQuotes(code, description);
      await testBot.message(take);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(cards()).toHaveLength(1);
      expect(testBot.db.prepare("SELECT count(*) AS count FROM offers").get()).toEqual({ count: kept });
    }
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
    // The card's three lines, then sam's setup nudge and deep link.
    expect(testBot.sends()).toHaveLength(5);
  });

  it("reserves at most three offers for one member across concurrently read groups", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => {
      const symbols = ["NVDA", "BTC", "SOL", "TSLA"];
      return [belief(window, symbols[-Number(window.groupId) - 1])];
    });
    for (const id of [-1, -2, -3, -4]) await testBot.message("a different belief", { chat: { ...group, id } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM beliefs").get()).toEqual({ count: 4 });
    expect(testBot.db.prepare(
      "SELECT key, status FROM offers JOIN offer_keys ON offerId = id WHERE kind = 'price' ORDER BY groupId",
    ).all()).toEqual([
      { key: "NVDA", status: "open" }, { key: "BTC", status: "open" }, { key: "SOL", status: "open" },
    ]);
    // Each group: the card's three lines, then sam's setup nudge and deep link.
    expect(testBot.sends()).toHaveLength(15);
  });
});

describe("event offers", () => {
  const quote = "no way unemployment hits 4.2% on friday";
  function eventBelief(window: ChatWindow): EventBelief {
    const source = window.messages[0]!;
    return {
      kind: "event", id: `${window.groupId}_${source.messageId}_event`, groupId: window.groupId,
      memberId: source.memberId, messageIds: [source.messageId], quote: source.text,
      claim: "The November unemployment rate comes in at 4.2%", stance: "no", topics: ["unemployment", "4.2%"],
      horizon: "week", confidence: "high", tell: null, at: source.at,
    };
  }

  it("reads the candidate markets once, then stores and renders a NO offer", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => [eventBelief(window)]);
    testBot.readMarkets.mockImplementation(async (_belief, candidates) => candidates.map(({ marketId }) =>
      ({ marketId, relation: marketId === "POLY-6937485" ? "yes_if_true" : "partial" })));
    await testBot.message(quote);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.readMarkets).toHaveBeenCalledOnce();
    expect(testBot.readMarkets.mock.calls[0]?.[1].map(({ marketId }) => marketId)).toContain("POLY-6937485");
    expect(testBot.db.prepare("SELECT kind, claim, stance, topics, subject FROM beliefs").get()).toEqual({
      kind: "event", claim: "The November unemployment rate comes in at 4.2%", stance: "no",
      topics: JSON.stringify(["unemployment", "4.2%"]), subject: null,
    });
    const row = testBot.db.prepare("SELECT offerId AS id, kind, key, side FROM offer_keys").get()!;
    expect(row).toMatchObject({ kind: "event", key: "POLY-1357780", side: "no" });
    expect(testBot.sends().slice(0, 3)).toEqual([
      expect.objectContaining({ text: "priced that on solana if anyone wants in." }),
      expect.objectContaining({ text: "no on this one. card's below." }),
      expect.objectContaining({
        text: "says it won't · this week · high\n"
          + "no 74¢ · November Unemployment Rate — 4.2%\nmin $5\n"
          // A NO on the claim pays when nothing happens too.
          + "at $20: right +$6.52 · flat +$6.52 · max loss $20\n\n<b>call 20</b>\n<b>test prices from dec 2</b>\n"
          + "<b>paper mode. no real money moves.</b>",
      }),
    ]);
    const stored = new BotStorage(testBot.db).basket(String(row.id));
    expect(stored?.legs).toMatchObject([{ outcome: "no", marketId: "POLY-6937485", deposit: 5_000_000n }]);
    expect(JSON.stringify(testBot.logger.warn.mock.calls)).not.toMatch(/unemployment/);
  });

  it("keeps two takes sharing a topic in one read, and skips a later re-read sharing a topic with a stored one", async () => {
    const take = (window: ChatWindow, id: string, claim: string, topics: string[]): EventBelief =>
      ({ ...eventBelief(window), id, claim, stance: "yes", topics, horizon: "months" });
    testBot.readBeliefs.mockImplementationOnce(async (window) => [
      take(window, "cut", "The Fed cuts rates in December", ["Fed", "rate cut", "December"]),
      take(window, "qe", "The Fed resumes QE next year", ["Fed", "QE", "next year"]),
    ]);
    await testBot.message("the fed cuts in december and resumes QE next year");
    await vi.advanceTimersByTimeAsync(60_000);
    // A re-read of the same message and stance, reworded, still sharing "fed" and "december".
    testBot.readBeliefs.mockImplementationOnce(async (window) => [
      take(window, "cut-reworded", "The Federal Reserve lowers rates in December", ["fed", "December", "rate cuts"]),
    ]);
    await testBot.message("calling it now");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.readBeliefs).toHaveBeenCalledTimes(2);
    expect(testBot.db.prepare("SELECT id FROM beliefs ORDER BY id").all()).toEqual([{ id: "cut" }, { id: "qe" }]);
  });

  it("skips the market read when nothing could be offered, and logs a failed read with ids only", async () => {
    testBot.readBeliefs.mockImplementationOnce(async (window) => [{
      ...eventBelief(window), claim: "The Chiefs win the Super Bowl", topics: ["Chiefs"],
    }]);
    await testBot.message("chiefs win it all");
    await vi.advanceTimersByTimeAsync(60_000);
    testBot.readBeliefs.mockImplementationOnce(async (window) => [{ ...eventBelief(window), confidence: "low" }]);
    await testBot.message(quote);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.readMarkets).not.toHaveBeenCalled();

    testBot.readBeliefs.mockImplementationOnce(async (window) => [{ ...eventBelief(window), id: "fails" }]);
    testBot.readMarkets.mockRejectedValueOnce(new Error(quote));
    await testBot.message(quote);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(testBot.readMarkets).toHaveBeenCalledOnce();
    expect(testBot.logger.warn).toHaveBeenCalledExactlyOnceWith("market read failed", { groupId: "-123", beliefId: "fails" });
    expect(testBot.db.prepare("SELECT COUNT(*) AS count FROM offers").get()).toEqual({ count: 0 });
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
      expect.objectContaining({ text: "priced that on solana if anyone wants in." }),
      expect.objectContaining({ text: expect.stringContaining("card's below.") }),
      expect.objectContaining({ text: expect.stringContaining("test prices from dec 2") }),
      expect.objectContaining({ text: "yeah — an investing and money agent on solana." }),
    ]);
  });

  it("answers only recognized questions directed at Bluff, including replies and case-insensitive mentions", async () => {
    await testBot.message("are you a bot?");
    await testBot.message("@BluffBotExtra are you a bot?");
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
      expect.objectContaining({ text: "yeah — an investing and money agent on solana." }),
      expect.objectContaining({ text: "i don't make picks. tell me what you believe and i'll build the solana side." }),
      expect.objectContaining({ text: "i don't have takes — you do. tell me your view and i'll price it." }),
    ]);
  });

  it("prices anything else said to @bluff at once, and says so when there's no take in it", async () => {
    await testBot.message("@bluffbot hey");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(testBot.readBeliefs).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ messages: [expect.objectContaining({ text: "hey" })] }), expect.any(Number),
    );
    expect(testBot.sends()).toEqual([expect.objectContaining({ text: "i don't see a take in that." })]);
  });
});

describe("calls in the chat", () => {
  async function offer() {
    testBot.readBeliefs.mockImplementationOnce(async (window) => [belief(window)]);
    await testBot.message(demoQuote);
    await vi.advanceTimersByTimeAsync(60_000);
    return testBot.db.prepare("SELECT id, messageId FROM offers").get()!;
  }

  const phone = "+14155550007";
  const fund = () => {
    testBot.wallets.saveMember({ handle: phone, privyUserId: "privy-sam", walletId: "wallet-sam", address: "addr" }, start);
    testBot.wallets.setSigner(phone, "active", start);
  };
  const confirmations = () => testBot.db.prepare("SELECT handle, ref, kind, event_id FROM money_confirmations ORDER BY id").all();
  /** The start token in the last deep link Bluff posted in the group. */
  const lastStart = () => {
    const links = (testBot.sends() as { text: string }[]).filter(({ text }) => text.startsWith("https://t.me/"));
    return new URL(links.at(-1)!.text).searchParams.get("start")!;
  };
  const privateChat = (user: typeof sam) => ({ id: user.id, type: "private", first_name: user.first_name }) as const;
  /** The user opens the deep link: Telegram sends "/start <token>" in their private chat with the bot. */
  const openLink = (user: typeof sam, token: string) => testBot.message(`/start ${token}`, { chat: privateChat(user), from: user });
  /** The web token in the last private message Bluff sent this user. */
  const privateToken = (user: typeof sam) => {
    const sent = (testBot.sends() as { chat_id: unknown; text: string }[]).filter(({ chat_id }) => String(chat_id) === String(user.id));
    return sent.length ? new URL(sent.at(-1)!.text).searchParams.get("t")! : undefined;
  };

  it("takes calls from a member who set up through the token link, by reply and by 👍, under their phone", async () => {
    const card = await offer();
    const cardMessage = {
      message_id: Number(card.messageId), date: Math.floor(start / 1_000), chat: group, from: me, text: "card",
      reply_to_message: undefined,
    };
    await testBot.message("call", { reply_to_message: cardMessage });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(confirmations()).toEqual([]);
    // sam opens the deep link; Bluff answers in private with the web link, which the setup page uses
    // after sam signs in with their phone and confirms.
    const samStart = lastStart();
    await openLink(sam, samStart);
    const samToken = privateToken(sam)!;
    expect(testBot.identities.link(samToken, phone, Date.now())).toBe(true);
    fund();

    await testBot.message("call 10", { reply_to_message: cardMessage });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(confirmations()).toEqual([{ handle: phone, ref: card.id, kind: "basket", event_id: "telegram:-123:4" }]);
    expect(testBot.db.prepare("SELECT handle FROM paper_executions").all()).toEqual([{ handle: phone }]);
    expect(testBot.calls.filter(({ method }) => method === "setMessageReaction").map(({ payload }) => payload)).toEqual([
      expect.objectContaining({ message_id: 4, reaction: [{ type: "emoji", emoji: "👀" }] }),
    ]);
    expect(testBot.sends().at(-1)).toMatchObject({
      text: "filled. long nvda $4.92, yes on nvda hits $176 by dec 31 $5. $0.08 stays in your wallet.\npaper mode. no real money moves.",
      reply_parameters: { message_id: 4, allow_sending_without_reply: true },
    });

    // Maya's 👍 gets her own link; until it's used her 👍 is not a call.
    await testBot.react(Number(card.messageId), "👍", maya);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(lastStart()).not.toBe(samStart);
    expect(confirmations()).toHaveLength(1);
    expect(testBot.identities.member("telegram", String(maya.id))).toBeUndefined();
  });

  it("hints at a loose amount after a card, and takes one in reply to the card as a call", async () => {
    const card = await offer();
    expect(testBot.identities.link(testBot.identities.issue("telegram", String(sam.id), Date.now(), "web"), phone, Date.now())).toBe(true);
    fund();
    // The founder's test, 3 Dec: an affirmative, then the amount on its own, both after the card.
    await testBot.message("fuck it sure", { message_id: 300 });
    await testBot.message("200$", { message_id: 301 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(testBot.sends().at(-1)).toMatchObject({
      text: "say call 200 to back it.\npaper mode. no real money moves.",
      reply_parameters: { message_id: 301, allow_sending_without_reply: true },
    });
    expect(confirmations()).toEqual([]);

    await testBot.message("200", { message_id: 303, reply_to_message: {
      message_id: Number(card.messageId), date: Math.floor(start / 1_000), chat: group, from: me, text: "card", reply_to_message: undefined,
    } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(confirmations()).toEqual([{ handle: phone, ref: card.id, kind: "basket", event_id: "telegram:-123:303" }]);
  });

  it("treats a forwarded call or a photo captioned call as chatter for the reader", async () => {
    const card = await offer();
    expect(testBot.identities.link(testBot.identities.issue("telegram", String(sam.id), Date.now(), "web"), phone, Date.now())).toBe(true);
    fund();
    testBot.readBeliefs.mockClear();
    await testBot.message("call", {
      forward_origin: { type: "user", date: Math.floor(start / 1_000), sender_user: maya },
      reply_to_message: { message_id: Number(card.messageId), date: Math.floor(start / 1_000), chat: group, from: me, text: "card", reply_to_message: undefined },
    });
    await testBot.message("call 5", { text: undefined, caption: "call 5", photo: [] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(confirmations()).toEqual([]);
    expect(testBot.readBeliefs.mock.calls.at(-1)![0].messages.map(({ text }) => text)).toEqual([demoQuote, "call", "call 5"]);
  });

  it("sends the setup line, then the link on its own with its preview, to a member without a wallet", async () => {
    await offer();
    await testBot.message("call", { from: maya, message_id: 1_000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(testBot.sends().slice(-2)).toEqual([
      expect.objectContaining({
        text: "one link, once. then it's all in here.\npaper mode. no real money moves.",
        reply_parameters: { message_id: 1_000, allow_sending_without_reply: true },
      }),
      { chat_id: String(group.id), text: expect.stringMatching(/^https:\/\/t\.me\/BluffBot\?start=[\w-]{22}$/) },
    ]);
    expect(testBot.db.prepare("SELECT count(*) AS count FROM money_confirmations").get()).toEqual({ count: 0 });
  });

  it("answers a deep link's /start only from the user it was made for, privately, and only once", async () => {
    await offer();
    await testBot.message("call", { from: maya, message_id: 1_000 });
    await vi.advanceTimersByTimeAsync(10_000);
    const mayaStart = lastStart();
    const before = testBot.sends().length;
    // sam opens maya's link: no reply, and maya's link still works.
    await openLink(sam, mayaStart);
    // A forwarded or edited /start, or one in a group, is ignored too.
    await testBot.message(`/start ${mayaStart}`, {
      chat: privateChat(maya), from: maya, forward_origin: { type: "user", date: Math.floor(start / 1_000), sender_user: maya },
    });
    await testBot.message(`/start ${mayaStart}`, { from: maya });
    expect(testBot.sends().slice(before).filter((sent) => String((sent as { chat_id: unknown }).chat_id) !== String(group.id)))
      .toEqual([]);
    expect(privateToken(sam)).toBeUndefined();

    await openLink(maya, mayaStart);
    const token = privateToken(maya);
    expect(token).toMatch(/^[\w-]{22}$/);
    expect(testBot.sends().at(-1)).toEqual({ chat_id: String(maya.id), text: `https://bluff.example/setup?t=${token}` });
    expect(testBot.identities.describe(token!, Date.now())).toEqual({ app: "telegram", handle: String(maya.id) });
    await openLink(maya, mayaStart);
    expect(privateToken(maya)).toBe(token);
  });
});

describe("a private chat is a DM", () => {
  const privateChat = { id: sam.id, type: "private", first_name: sam.first_name } as const;
  const say = (text: string, overrides: Partial<Message> = {}) => testBot.message(text, { chat: privateChat, from: sam, ...overrides });

  it("hands a user's own private text to the loop as their DM, said to Bluff, and keeps /start <token> its own event", async () => {
    await testBot.close();
    const seen: InboundEvent[] = [];
    testBot = await harness((event) => { seen.push(event); });
    await say("sol rips this week");
    await say("/start abc_123");
    // Someone else's words in the chat, or a forward, are never the user's DM.
    await say("not mine", { from: maya });
    await say("forwarded", { forward_origin: { type: "user", date: Math.floor(start / 1_000), sender_user: maya } });
    expect(seen).toEqual([
      expect.objectContaining({
        kind: "message", groupId: "dm:telegram:7", chatKind: "dm", handle: "7", text: "sol rips this week",
        directed: true, directedText: "sol rips this week", original: true,
      }),
      expect.objectContaining({ kind: "start", handle: "7", token: "abc_123" }),
    ]);
  });

  it("answers in the user's own chat at once: the card and a private setup link, and a 👍 sends them to setup", async () => {
    testBot.readBeliefs.mockImplementation(async (window) => window.messages.some((message) => message.text === demoQuote)
      ? [belief(window, "NVIDIA", window.messages.findIndex((message) => message.text === demoQuote))] : []);
    await say(demoQuote);
    await vi.advanceTimersByTimeAsync(5_000);
    const sent = () => testBot.sends() as { chat_id: string; text: string; parse_mode?: string; reply_parameters?: { message_id: number } }[];
    const [card, nudge, link] = sent();
    expect(sent()).toHaveLength(3);
    expect(card).toMatchObject({ chat_id: "7", parse_mode: "HTML", reply_parameters: { message_id: 1 } });
    expect(card!.text).toMatch(/<b>invest 20 · drop event<\/b>/);
    // sam has no wallet yet: their tokened setup link goes right into their own chat, never a deep link.
    expect(nudge).toMatchObject({ chat_id: "7", text: "one link and you're set. then say invest 20." });
    expect(link).toMatchObject({ chat_id: "7", text: expect.stringMatching(/^https:\/\/bluff\.example\/setup\?t=[\w-]{22}$/) });

    await testBot.bot.handleUpdate({
      update_id: 90_001,
      message_reaction: {
        chat: privateChat, message_id: 200, user: sam, date: Math.floor(Date.now() / 1_000),
        old_reaction: [], new_reaction: [{ type: "emoji", emoji: "👍" }],
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent().slice(3)).toEqual([
      expect.objectContaining({ chat_id: "7", text: "one link, once. then it's all in here.\npaper mode. no real money moves." }),
      expect.objectContaining({ chat_id: "7", text: expect.stringMatching(/^https:\/\/bluff\.example\/setup\?t=/) }),
    ]);
    expect(testBot.db.prepare("SELECT COUNT(*) AS n FROM money_confirmations").get()).toEqual({ n: 0 });
  });
});
