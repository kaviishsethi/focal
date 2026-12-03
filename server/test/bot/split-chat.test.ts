import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as turn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import type { Executor, ExecutorOutcome } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { fetchCapped, MediaFetchError } from "../../src/bot/media.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { createSplitHandler, mightBeSplit, splitReads } from "../../src/bot/split-chat.ts";
import type { SplitReads } from "../../src/bot/split-chat.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { handleFallback } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage, InboundReaction } from "../../src/bot/transport.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { SplitStorage, startSplit, toIntent, toReceipt } from "../../src/split/index.ts";
import type { ModelIntent, ModelReceipt, Split } from "../../src/split/index.ts";
import type { SplitClient } from "../../src/split/model.ts";
import { base58 } from "../../src/split/pay.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import type { SentRecord } from "../../src/wallets/privy.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import type { EventLeg } from "../../src/basket/index.ts";
import { settlementSplit } from "../../src/loser-pays/index.ts";
import type { WagerSettlement } from "../../src/loser-pays/index.ts";
import { splitShares } from "../../src/execution/live.ts";
import { reconcile } from "../../src/execution/reconcile.ts";
import { LiveExecutor } from "../../src/execution/run.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { TOKEN_PROGRAM, USDC_MINT } from "../../src/wallets/policy.ts";
import { associatedTokenAccount, createSigner } from "../../src/wallets/sign.ts";
import { FAILED_FINAL, fakeChain, fakeJupiter, fakePhoenix, fakeQuotes, fakeSwap, landedAs } from "../execution/fakes.ts";
import { fakePrivy, httpError } from "../wallets/helpers.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const groupId = "group-1";
const sam = "+14155550001";
const maya = "+14155550002";
const dev = "+14155550003";
const jo = "+14155550004";
const kai = "+14155550005";
const noah = "+14155550006";
// Two members both called maya: Bluff says them as "maya …1111" and "maya …2222".
const maya1 = "+14155551111";
const maya2 = "+14155552222";
// Two members both called alex, and diego.
const alex1 = "+14155553111";
const alex2 = "+14155553222";
const diego = "+14155550007";
// The line Bluff chats from; it is never a member of the group.
const bluffLine = "+14155550000";
const address = (handle: string) => base58(createHash("sha256").update(handle).digest());
const bill = "dinner was $184, split 4 with maya, dev and jo";

const none: Omit<ModelIntent, "kind" | "messageIds"> = {
  total: null, count: null, memberIds: [], names: [], removeMemberIds: [], claims: [], tipPercent: null, tipAmount: null,
  closeSeats: false,
};
// What the mocked model returns for a newest message with this text. Anything else is "none".
const recorded: Record<string, Partial<ModelIntent>> = {
  [bill]: { kind: "start", total: "$184", count: "4", memberIds: [maya, dev, jo] },
  "dinner was $90, split with maya and jo": { kind: "start", total: "$90", memberIds: [maya, jo] },
  "brunch was $60, split with maya": { kind: "start", total: "$60", memberIds: [maya] },
  "wait it was $200": { kind: "correction", total: "$200" },
  "add 20%": { kind: "tip", tipPercent: "20" },
  "split this with maya": { kind: "start", memberIds: [maya] },
  "i had the fries": { kind: "claim", claims: [{ itemId: "2", memberIds: [maya] }] },
  "maya paid, split it 4 ways": { kind: "start", count: "4" },
  "dinner was $184, split 4": { kind: "start", total: "$184", count: "4" },
  "dinner was $184, split 4 without kai": { kind: "start", total: "$184", count: "4" },
  "sushi was $120, split it, $40 each": { kind: "start", total: "$120" },
  // noah has spoken, so the model has his id; the other maya may not have, so she comes back as a name.
  "sushi was $120, split with me, the other maya, and noah": { kind: "start", total: "$120", memberIds: [noah], names: ["the other maya"] },
  "sushi was $120, split with maya and noah": { kind: "start", total: "$120", memberIds: [maya1, noah] },
  // The model leaves out the alex it can't tell apart.
  "coffee was $30, split with diego and alex": { kind: "start", total: "$30", memberIds: [diego] },
};

const harborGrill: ModelReceipt = {
  legible: true, merchant: "Harbor Grill", currency: "USD",
  items: [{ label: "Burger", quantity: 1, amount: "14.00" }, { label: "Fries", quantity: 1, amount: "6.00" }],
  subtotal: "20.00", tax: ["2.00"], tip: null, fees: [], total: "22.00",
};

type Posted = { kind: "send"; text: string; replyTo?: string; id: string } | { kind: "react"; messageId: string; emoji: string };

function harness(options: {
  executor?: Executor; reads?: Partial<SplitReads>; download?: ChatTransport["download"];
  /** Telegram numbers Bluff's messages per chat: "1", "2", … in each group. */
  app?: "imessage" | "telegram"; convert?: (data: Uint8Array) => Promise<Uint8Array>;
} = {}) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets);
  const splitStorage = new SplitStorage(db);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const posted: Posted[] = [];
  let nextId = 1;
  const perGroup = new Map<string, number>();
  const telegram = options.app === "telegram";
  const transport: ChatTransport = {
    app: options.app ?? "imessage",
    cardFormat: "text",
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: async (group, text, { replyTo }) => {
      const count = (perGroup.get(group) ?? 0) + 1;
      perGroup.set(group, count);
      const id = telegram ? String(count) : `bluff-${nextId++}`;
      posted.push({ kind: "send", text, replyTo, id });
      return id;
    },
    react: async (_group, messageId, emoji) => { posted.push({ kind: "react", messageId, emoji }); },
    typing: async () => {},
    download: options.download ?? (async () => new Uint8Array([0xff, 0xd8, 0xff])),
  };
  const reads = {
    intent: vi.fn<SplitReads["intent"]>(options.reads?.intent ?? (async (window: ChatWindow, split: Split | undefined, names) => {
      const newest = window.messages.at(-1)!;
      const output = { intent: { ...none, kind: "none" as const, messageIds: [newest.messageId], ...recorded[newest.text] } };
      return { ...toIntent(output, window, split, names), usage: null };
    })),
    receipt: vi.fn<SplitReads["receipt"]>(options.reads?.receipt ?? (async () => ({ ...toReceipt(harborGrill), usage: null }))),
  };
  const identities = new ChatIdentities(db);
  const boot = (executor: Executor) => createChatLoop({
    transport, storage, members, identities, wallets, executor,
    splits: createSplitHandler({ splits: splitStorage, messages: storage, reads, logger, convert: options.convert }),
    catalog: recordedCatalog(), readBeliefs: async () => [], readMarkets: async () => [], logger, random: () => 0,
    setupUrl: "https://bluff.example/setup",
  });
  let loop = boot(options.executor ?? new PaperExecutor(db));
  let event = 0;
  /** Delivers an event and lets Bluff's paced replies go out. */
  const settle = async (done: Promise<void>) => {
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
  };
  const message = async (handle: string, text: string, extra: Partial<InboundMessage> = {}) => {
    const id = extra.messageId ?? `msg-${++event}`;
    const inbound: InboundMessage = {
      kind: "message", eventId: `event-${id}`, groupId, messageId: id, handle, fallbackName: handleFallback(handle),
      text, media: [], original: true, at: Date.now(), directed: false, directedText: text, ...extra,
    };
    await settle(loop.receive(inbound));
    return inbound;
  };
  /** Delivers an event again, exactly as before. */
  const redeliver = (inbound: InboundMessage | InboundReaction) => settle(loop.receive(inbound));
  const react = async (handle: string, messageId: string, emoji = "👍", extra: Partial<InboundReaction> = {}) => {
    const inbound: InboundReaction = {
      kind: "reaction", eventId: `event-reaction-${++event}`, groupId, messageId, handle,
      fallbackName: handleFallback(handle), emoji, added: true, at: Date.now(), ...extra,
    };
    await settle(loop.receive(inbound));
    return inbound;
  };
  const fund = (handle: string) => {
    wallets.saveMember({ handle, privyUserId: `p${handle}`, walletId: `w${handle}`, address: address(handle) }, start);
    wallets.setSigner(handle, "active", start);
  };
  /** Everyone says their name, so Bluff's record has one for each. */
  const join = async (...names: [string, string][]) => {
    for (const [handle, name] of names) await message(handle, `call me ${name}`);
  };
  const sends = () => posted.filter((item) => item.kind === "send");
  const since = (count: number) => sends().slice(count);
  const paid = () => db.prepare("SELECT handle, ref, amount_micros FROM paper_executions WHERE kind = 'share'").all();
  return {
    db, logger, posted, reads, message, react, redeliver, fund, join, sends, since, paid, splitStorage, wallets, identities, storage,
    get loop() {
      return loop;
    },
    /** The process stops, with anything in flight left hanging, and starts again on the same database. */
    async restart(executor: Executor = new PaperExecutor(db)) {
      await loop.stop();
      loop = boot(executor);
    },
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

const group = [{ handle: sam, name: "sam" }, { handle: maya, name: "maya" }, { handle: dev, name: "dev" }];

function openSplit(): Split {
  const read = toReceipt(harborGrill);
  if (!("receipt" in read)) throw new Error(read.rejection);
  return startSplit({
    kind: "start", messageIds: ["1"], sourceMessageId: null, payerId: sam, memberIds: [], names: [], count: null,
    total: null, tip: null,
  }, { id: "s", groupId, receipt: { receipt: read.receipt, messageId: "1", memberId: sam } })!;
}

describe("the prefilter", () => {
  it.each(["lol", "see you at 7", "that place was so good", "call 20", "call me sam", "nice, thanks", ""])(
    "%j with no open split isn't read", (text) => {
      expect(mightBeSplit(text, undefined, group)).toBe(false);
    });

  it.each(["dinner was $184, split 4", "split it with maya", "you owe me 20", "venmo me for the uber"])(
    "%j could start one", (text) => {
      expect(mightBeSplit(text, undefined, group)).toBe(true);
    });

  it.each(["wait it was $194", "add 20%", "tip 30", "i had the fries", "the burger was mine", "dev was there too",
    "maya wasn't there", "it was just us"])("%j could change an open split", (text) => {
    expect(mightBeSplit(text, openSplit(), group)).toBe(true);
  });

  it.each(["lol", "that was fun", "fries are overrated", "maya is funny", "call 20"])(
    "%j doesn't, even with one open", (text) => {
      expect(mightBeSplit(text, openSplit(), group)).toBe(false);
    });

  it("costs no model call for chatter, and reads a bill, a claim, a tip and a correction", async () => {
    h = harness();
    await h.join([sam, "sam"], [maya, "maya"], [dev, "dev"]);
    await h.message(maya, "that place was so good");
    await h.message(dev, "see you at 7");
    expect(h.reads.intent).not.toHaveBeenCalled();

    await h.message(sam, "split this with maya", { media: [{ url: "https://files.messages.example/r.jpg", mimeType: "image/jpeg" }] });
    await h.message(maya, "fries are overrated");
    await h.message(maya, "i had the fries");
    await h.message(sam, "add 20%");
    await h.message(sam, "dev was there too");
    await h.message(dev, "lol");
    const read = h.reads.intent.mock.calls.map(([window]) => window.messages.at(-1)!.text);
    expect(read).toEqual(["split this with maya", "i had the fries", "add 20%", "dev was there too"]);
  });
});

describe("a split in the chat", () => {
  async function confirmed(options: Parameters<typeof harness>[0] = {}, wallets = [sam, maya, jo]) {
    h = harness(options);
    for (const handle of wallets) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [dev, "dev"], [jo, "jo"]);
    const source = await h.message(sam, bill);
    const readback = h.sends().at(-1)!;
    return { h, source, readback };
  }

  it("replies to the bill with the readback, ignores anyone else's 👍, and opens shares on the payer's", async () => {
    const { h, source, readback } = await confirmed();
    expect(readback).toMatchObject({
      text: "$184. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right.", replyTo: source.messageId,
    });

    const before = h.sends().length;
    await h.react(maya, readback.id);
    await h.message(jo, "yes", { replyTo: readback.id });
    expect(h.since(before)).toEqual([]);

    await h.react(sam, readback.id);
    expect(h.since(before).map(({ text, replyTo }) => [text, replyTo])).toEqual([
      ["maya, you're $46 to sam. 👍 to pay.", source.messageId],
      ["dev, you're $46 to sam. tap to pay.", source.messageId],
      [expect.stringMatching(new RegExp(`^solana:${address(sam)}\\?amount=46&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&reference=\\w+&label=Bluff&message=bill%20split$`)), undefined],
      ["jo, you're $46 to sam. 👍 to pay.", source.messageId],
    ]);
  });

  it("takes the payer's threaded \"yes\" too", async () => {
    const { h, source, readback } = await confirmed();
    const before = h.sends().length;
    await h.message(sam, "yes", { replyTo: readback.id });
    expect(h.since(before)[0]).toMatchObject({ text: "maya, you're $46 to sam. 👍 to pay.", replyTo: source.messageId });
  });

  it("pays a member's own 👍 or \"pay\", says the paper line, and 👀s it", async () => {
    const { h, source, readback } = await confirmed();
    await h.react(sam, readback.id);
    const [mayaLine, , , joLine] = h.sends().slice(-4);
    const before = h.sends().length;

    await h.react(jo, mayaLine!.id);
    expect(h.paid()).toEqual([]);
    await h.react(maya, mayaLine!.id);
    const pay = await h.message(jo, "pay");
    expect(h.paid()).toEqual([
      { handle: maya, ref: expect.stringMatching(/#1$/), amount_micros: 46_000_000 },
      { handle: jo, ref: expect.stringMatching(/#1$/), amount_micros: 46_000_000 },
    ]);
    expect(h.posted.filter((item) => item.kind === "react")).toEqual(expect.arrayContaining([
      { kind: "react", messageId: mayaLine!.id, emoji: "👀" }, { kind: "react", messageId: pay.messageId, emoji: "👀" },
    ]));
    expect(h.since(before).map(({ text, replyTo }) => [text, replyTo])).toEqual([
      ["paper mode. no real money moves.", source.messageId], ["paper mode. no real money moves.", source.messageId],
    ]);
    expect(joLine).toBeDefined();

    // Paid once: a second "pay" or 👍 confirms nothing.
    await h.message(jo, "pay");
    await h.react(maya, mayaLine!.id);
    expect(h.paid()).toHaveLength(2);
  });

  it("takes \"pay\" without a reply only when the member has exactly one open line", async () => {
    h = harness();
    for (const handle of [sam, maya, jo]) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    await h.message(sam, "dinner was $90, split with maya and jo");
    await h.react(sam, h.sends().at(-1)!.id);
    const dinner = h.sends().at(-2)!;
    await h.message(jo, "brunch was $60, split with maya");
    await h.react(jo, h.sends().at(-1)!.id);
    expect(h.sends().at(-1)!.text).toBe("maya, you're $30 to jo. 👍 to pay.");

    await h.message(maya, "pay");
    expect(h.paid()).toEqual([]);
    await h.message(maya, "pay", { replyTo: dinner.id });
    expect(h.paid()).toEqual([{ handle: maya, ref: expect.any(String), amount_micros: 30_000_000 }]);
    await h.message(maya, "Pay!");
    expect(h.paid()).toEqual([
      { handle: maya, ref: expect.any(String), amount_micros: 30_000_000 },
      { handle: maya, ref: expect.any(String), amount_micros: 30_000_000 },
    ]);
  });

  it("points a \"pay\" on the readback or the bill to the member's own line, and moves nothing", async () => {
    const { h, source, readback } = await confirmed();
    await h.react(sam, readback.id);
    const before = h.sends().length;
    const onReadback = await h.message(maya, "pay", { replyTo: readback.id });
    const onBill = await h.message(maya, "pay", { replyTo: source.messageId });
    expect(h.paid()).toEqual([]);
    expect(h.since(before).map(({ text, replyTo }) => [text, replyTo])).toEqual([
      ["reply pay or 👍 on your share line above.", onReadback.messageId],
      ["reply pay or 👍 on your share line above.", onBill.messageId],
    ]);
    // The payer has no line of their own, so their "pay" on the readback gets nothing.
    await h.message(sam, "pay", { replyTo: readback.id });
    expect(h.since(before)).toHaveLength(2);
  });

  it("voids the old lines on the payer's correction and posts a new readback to it", async () => {
    const { h, readback } = await confirmed({}, [sam, maya, dev, jo]);
    await h.react(sam, readback.id);
    const mayaLine = h.sends().at(-3)!;
    expect(mayaLine.text).toBe("maya, you're $46 to sam. 👍 to pay.");

    const correction = await h.message(sam, "wait it was $200");
    expect(h.sends().at(-1)).toMatchObject({
      text: "$200. sam paid. sam, maya, dev, jo. $50 each. sam, 👍 if that's right.", replyTo: correction.messageId,
    });
    await h.react(maya, mayaLine.id);
    await h.message(maya, "pay");
    expect(h.paid()).toEqual([]);
    // The old readback confirms nothing either.
    const before = h.sends().length;
    await h.react(sam, readback.id);
    expect(h.since(before)).toEqual([]);
  });

  it("says when a change comes after a Solana Pay link is out", async () => {
    const { h, readback } = await confirmed();
    await h.react(sam, readback.id);
    const late = await h.message(sam, "wait it was $200");
    expect(h.sends().at(-1)).toMatchObject({ text: "that one's out already. start a new split.", replyTo: late.messageId });
  });

  it("posts the executor's outcome line when a share doesn't go through", async () => {
    const payShare = vi.fn(async (): Promise<ExecutorOutcome> => ({ kind: "failed" }));
    const { h, source, readback } = await confirmed({ executor: { callBasket: vi.fn(), payShare } });
    await h.react(sam, readback.id);
    await h.message(maya, "pay");
    expect(payShare).toHaveBeenCalledOnce();
    expect(h.sends().at(-1)).toMatchObject({ text: "didn't go through. nothing moved.", replyTo: source.messageId });
  });

  it("asks a payer with no wallet to set one up instead of confirming", async () => {
    const { h, readback } = await confirmed({}, [maya, jo]);
    await h.react(sam, readback.id);
    expect(h.sends().slice(-2).map(({ text }) => text)).toEqual([
      "one link, once. then it's all in here.", "https://bluff.example/setup",
    ]);
    expect(h.splitStorage.get(h.db.prepare("SELECT id FROM splits").get()!.id as string)?.status).toBe("draft");
  });

  it("asks the payer to say the amount when the message says someone else paid", async () => {
    h = harness();
    await h.join([sam, "sam"], [maya, "maya"]);
    const said = await h.message(sam, "maya paid, split it 4 ways");
    expect(h.sends().at(-1)).toMatchObject({ text: "maya, if you paid, say the amount and i'll split it.", replyTo: said.messageId });
  });
});

describe("a bare \"split 4\" and who has spoken", () => {
  const readback = "$184. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right.";
  const four: [string, string][] = [[sam, "sam"], [maya, "maya"], [dev, "dev"], [jo, "jo"]];

  it("seats the four members who spoke in the last day, names them in the readback, and stays put on a redelivery", async () => {
    h = harness();
    await h.join(...four);
    const source = await h.message(sam, "dinner was $184, split 4");
    expect(h.sends().at(-1)).toMatchObject({ text: readback, replyTo: source.messageId });

    const before = h.sends().length;
    await h.redeliver(source);
    expect(h.since(before)).toEqual([]);
    expect(h.reads.intent).toHaveBeenCalledTimes(1);
    expect(h.db.prepare("SELECT COUNT(*) AS count FROM splits").get()).toEqual({ count: 1 });
  });

  it.each([
    ["five members spoke", [...four, [kai, "kai"]] as [string, string][]],
    ["three members spoke", four.slice(0, 3)],
  ])("asks who else was in when %s", async (_, speakers) => {
    h = harness();
    await h.join(...speakers);
    await h.message(sam, "dinner was $184, split 4");
    expect(h.sends().at(-1)?.text).toBe("who else was in");
  });

  it("keeps today's behaviour when the start names someone or leaves someone out", async () => {
    h = harness();
    await h.join(...four);
    await h.message(sam, "dinner was $184, split 4 without kai");
    expect(h.sends().at(-1)?.text).toBe("who else was in");

    await h.loop.stop();
    h.db.close();
    h = harness();
    await h.join([sam, "sam"], [maya, "maya"], [dev, "dev"], [jo, "jo"], [kai, "kai"]);
    await h.message(sam, bill);
    expect(h.sends().at(-1)?.text).toBe(readback);
  });

  it("counts no one who spoke over a day ago, Bluff, or a member who only forwarded something", async () => {
    h = harness();
    await h.join([dev, "dev"]);
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000 + 1);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    await h.message(sam, "dinner was $184, split 4");
    expect(h.sends().at(-1)?.text).toBe("who else was in");

    await h.loop.stop();
    h.db.close();
    h = harness();
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    h.storage.addMessage(groupId, { messageId: "bluff-line", memberId: bluffLine, memberName: "Bluff", text: "hi", at: Date.now(), original: true });
    await h.message(dev, "look at this", { original: false });
    await h.message(sam, "dinner was $184, split 4");
    expect(h.sends().at(-1)?.text).toBe("who else was in");
  });
});

describe("round 1 fix wave 1B: settlement bills, per-person shares, two mayas", () => {
  /** A lost wager's bill as tracking stores it: sam won, maya lost $25, and sam's 👍 on its readback opens her line. */
  function settlement(h: ReturnType<typeof harness>) {
    const split = settlementSplit({
      splitId: "wager-w1", wager: { groupId, sourceMessageId: "msg-bet" }, conditionTrue: true, winnerHandle: sam,
      loserHandle: maya, amount: 25_000_000n, description: "btc above 100k",
    } as unknown as WagerSettlement);
    expect(split.memberIds).not.toContain(split.payerId);
    h.splitStorage.create(split, "imessage", Date.now());
    h.splitStorage.postReadback(split.id, split.revision, "readback-w1", Date.now());
    return split;
  }

  it("opens the loser's line when the winner 👍s a 1-to-1 bill the winner isn't a member of", async () => {
    h = harness();
    h.fund(sam);
    h.fund(maya);
    await h.join([sam, "sam"], [maya, "maya"]);
    const split = settlement(h);
    const before = h.sends().length;
    await h.react(sam, "readback-w1");
    expect(h.logger.warn).not.toHaveBeenCalledWith("split step failed", expect.anything());
    expect(h.since(before).map(({ text, replyTo }) => [text, replyTo])).toEqual([["maya, you're $25 to sam. 👍 to pay.", "msg-bet"]]);
    expect(h.splitStorage.get(split.id)?.status).toBe("settling");

    await h.react(maya, h.sends().at(-1)!.id);
    expect(h.paid()).toEqual([{ handle: maya, ref: expect.any(String), amount_micros: 25_000_000 }]);
  });

  it("opens the shares of a readback left confirmed with none open on the payer's 👍 again, once", async () => {
    h = harness();
    h.fund(sam);
    h.fund(maya);
    await h.join([sam, "sam"], [maya, "maya"]);
    const split = settlement(h);
    // A step failed between confirming and opening: the split is confirmed and nothing is open.
    h.db.prepare("UPDATE splits SET status = 'confirmed' WHERE id = ?").run(split.id);
    const before = h.sends().length;
    await h.react(maya, "readback-w1");
    expect(h.since(before)).toEqual([]);
    await h.react(sam, "readback-w1");
    expect(h.since(before).map(({ text }) => text)).toEqual(["maya, you're $25 to sam. 👍 to pay."]);
    await h.react(sam, "readback-w1");
    expect(h.since(before)).toHaveLength(1);
  });

  it("reads \"sushi was $120, split it, $40 each\" as a $120 bill three ways", async () => {
    h = harness();
    await h.join([sam, "sam"], [maya, "maya"], [dev, "dev"]);
    const source = await h.message(sam, "sushi was $120, split it, $40 each");
    expect(h.sends().at(-1)).toMatchObject({
      text: "$120. sam paid. sam, maya, dev. $40 each. sam, 👍 if that's right.", replyTo: source.messageId,
    });
  });

  it("seats the other maya when one of two mayas says \"me, the other maya, and noah\"", async () => {
    h = harness();
    await h.join([maya1, "maya"], [maya2, "maya"], [noah, "noah"]);
    const source = await h.message(maya1, "sushi was $120, split with me, the other maya, and noah");
    expect(h.sends().at(-1)).toMatchObject({
      text: "$120. maya …1111 paid. maya …1111, noah, maya …2222. $40 each. maya …1111, 👍 if that's right.", replyTo: source.messageId,
    });
  });

  it("asks which maya when the words can't tell two apart", async () => {
    h = harness();
    await h.join([sam, "sam"], [maya1, "maya"], [maya2, "maya"], [noah, "noah"]);
    const source = await h.message(sam, "sushi was $120, split with maya and noah");
    expect(h.sends().at(-1)).toMatchObject({ text: "which maya? maya …1111 or maya …2222.", replyTo: source.messageId });
    expect(h.db.prepare("SELECT COUNT(*) AS count FROM splits").get()).toEqual({ count: 0 });
  });

  it("asks which alex when the model drops an alex the bill names", async () => {
    h = harness();
    await h.join([sam, "sam"], [diego, "diego"], [alex1, "alex"], [alex2, "alex"]);
    const source = await h.message(sam, "coffee was $30, split with diego and alex");
    expect(h.sends().at(-1)).toMatchObject({ text: "which alex? alex …3111 or alex …3222.", replyTo: source.messageId });
    expect(h.db.prepare("SELECT COUNT(*) AS count FROM splits").get()).toEqual({ count: 0 });
  });
});

describe("chat round 4: which chris", () => {
  const tariq = "+14155550008";
  const chris1 = "+14155571111";
  const chris2 = "+14155572222";
  const boba = "boba was $20, split with me and chris";
  const tea = "tea was $12, split with sam";
  // The model seats the chris the names make unique, or one of two when they can't (the engine then asks which).
  const reads: Partial<SplitReads> = {
    intent: async (window, split, names) => {
      const newest = window.messages.at(-1)!;
      const chris = [...names].filter(([, name]) => name === "chris").map(([handle]) => handle);
      const read = newest.text === boba ? { kind: "start" as const, total: "$20", memberIds: chris.slice(0, 1) }
        : newest.text === tea ? { kind: "start" as const, total: "$12", memberIds: [sam] } : recorded[newest.text];
      const output = { intent: { ...none, kind: "none" as const, messageIds: [newest.messageId], ...read } };
      return { ...toIntent(output, window, split, names), usage: null };
    },
  };
  /** tariq's $20 boba with "chris", and Bluff's question. */
  async function asked() {
    h = harness({ reads });
    await h.join([tariq, "tariq"], [chris1, "chris"], [chris2, "chris"], [sam, "sam"]);
    const source = await h.message(tariq, boba);
    const question = h.sends().at(-1)!;
    expect(question).toMatchObject({ text: "which chris? chris …1111 or chris …2222.", replyTo: source.messageId });
    return { h, source, question };
  }
  const readback = (chris: string) => `$20. tariq paid. tariq, ${chris}. $10 each. tariq, 👍 if that's right.`;

  it("resumes the bill when tariq answers \"1111\"", async () => {
    const { h, source } = await asked();
    await h.message(tariq, "1111");
    expect(h.sends().at(-1)).toMatchObject({ text: readback("chris …1111"), replyTo: source.messageId });
    expect(h.splitStorage.openSplit({ app: "imessage", groupId }, 0)?.split).toMatchObject({
      payerId: tariq, memberIds: [tariq, chris1], total: 20_000_000n,
    });
  });

  it.each([["chris 2222"], ["chris …2222"], ["…2222"], ["the second one"], ["second"]])(
    "resumes the bill with chris …2222 on %j",
    async (answer) => {
      const { h, source } = await asked();
      await h.message(tariq, answer);
      expect(h.sends().at(-1)).toMatchObject({ text: readback("chris …2222"), replyTo: source.messageId });
    },
  );

  it("takes a reply to the question from anyone, but not another member's loose \"2222\"", async () => {
    const { h, source, question } = await asked();
    const before = h.sends().length;
    await h.message(sam, "2222");
    await h.message(sam, "first");
    expect(h.since(before)).toEqual([]);
    await h.message(chris2, "2222", { replyTo: question.id });
    expect(h.since(before)).toEqual([{ kind: "send", text: readback("chris …2222"), replyTo: source.messageId, id: expect.any(String) }]);
    // Answered once: a second answer is chatter.
    await h.message(tariq, "1111");
    expect(h.since(before)).toHaveLength(1);
  });

  it("drops the question after 10 minutes", async () => {
    const { h } = await asked();
    vi.advanceTimersByTime(11 * 60_000);
    const before = h.sends().length;
    await h.message(tariq, "1111");
    expect(h.since(before)).toEqual([]);
  });

  it("drops the question when tariq starts another bill", async () => {
    const { h } = await asked();
    await h.message(tariq, tea);
    expect(h.sends().at(-1)!.text).toBe("$12. tariq paid. tariq, sam. $6 each. tariq, 👍 if that's right.");
    const before = h.sends().length;
    await h.message(tariq, "1111");
    expect(h.since(before)).toEqual([]);
  });
});

describe("chat round 5: members who haven't spoken, and two jordans", () => {
  const farah = "+14155554001";
  const simone = "+14155554002";
  const caleb = "+14155554003";
  const jordan1 = "+14155553333";
  const jordan2 = "+14155554444";
  const ramen = "ramen was $24, split with me and jordan";
  const uber = "uber was $60, split between simone, farah, and caleb";
  // The model as round 5 saw it: the members it was never shown in a message come back as names.
  const said: Record<string, Partial<ModelIntent>> = {
    [ramen]: { kind: "start", total: "$24", memberIds: [farah], names: ["jordan"] },
    [uber]: { kind: "start", total: "$60", memberIds: [farah], names: ["caleb"] },
    "ramen was $24, split with me and jordan 3333": { kind: "start", total: "$24", memberIds: [farah], names: ["jordan 3333"] },
  };
  // Through the real reader, so the input the model gets is the one Bluff renders.
  const inputs: string[] = [];
  const create = vi.fn(async ({ input }: { input: string }) => {
    inputs.push(input);
    const lines = input.split("\n").map((line) => JSON.parse(line) as { id?: string; text?: string });
    const newest = lines.at(-1)!;
    const intent = { ...none, kind: "none" as const, messageIds: [newest.id], ...said[newest.text ?? ""] };
    return { status: "completed", output: [], output_text: JSON.stringify({ intent }), usage: null, incomplete_details: null };
  });
  const reads = splitReads({ responses: { create } } as unknown as SplitClient);
  async function group() {
    inputs.length = 0;
    h = harness({ reads });
    await h.join([farah, "farah"], [simone, "simone"], [caleb, "caleb"], [jordan1, "jordan"], [jordan2, "jordan"]);
    return h;
  }
  const membersLine = (input: string | undefined) => JSON.parse(input?.split("\n")[1] ?? "null") as { members: { memberId: string; name: string }[] };

  it("resumes farah's ramen with jordan …3333 when she answers \"3333\", though neither jordan has spoken", async () => {
    const h = await group();
    const source = await h.message(farah, ramen);
    expect(h.sends().at(-1)).toMatchObject({ text: "which jordan? jordan …3333 or jordan …4444.", replyTo: source.messageId });
    await h.message(farah, "3333");
    expect(h.sends().at(-1)).toMatchObject({
      text: "$24. farah paid. farah, jordan …3333. $12 each. farah, 👍 if that's right.", replyTo: source.messageId,
    });
    expect(h.splitStorage.openSplit({ app: "imessage", groupId }, 0)?.split).toMatchObject({
      payerId: farah, memberIds: [farah, jordan1], total: 24_000_000n,
    });
    // The resumed read named the other jordan apart for the model.
    expect(membersLine(inputs.at(-1)).members).toContainEqual({ memberId: jordan2, name: "jordan 4444" });
  });

  it("seats caleb on simone's uber, though he has never spoken", async () => {
    const h = await group();
    const source = await h.message(simone, uber);
    expect(membersLine(inputs.at(-1)).members).toContainEqual({ memberId: caleb, name: "caleb" });
    expect(h.sends().at(-1)).toMatchObject({
      text: "$60. simone paid. simone, farah, caleb. $20 each. simone, 👍 if that's right.", replyTo: source.messageId,
    });
  });

  it("reads \"jordan 3333\" as the jordan, not a second amount", async () => {
    const h = await group();
    const source = await h.message(farah, "ramen was $24, split with me and jordan 3333");
    expect(h.sends().at(-1)).toMatchObject({
      text: "$24. farah paid. farah, jordan …3333. $12 each. farah, 👍 if that's right.", replyTo: source.messageId,
    });
  });
});

describe("chat round 3: confirmations", () => {
  const dinner = "dinner was $90, split with maya and jo";
  /** sam's $90 dinner, confirmed: maya's and jo's lines are posted, each $30. */
  async function lines(options: Parameters<typeof harness>[0] = {}) {
    h = harness(options);
    for (const handle of [sam, maya, jo]) {
      h.fund(handle);
      // On Telegram each member's chat identity is bound to their phone.
      if (options.app === "telegram") h.identities.link(h.identities.issue("telegram", handle, Date.now(), "web"), handle, Date.now());
    }
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    const source = await h.message(sam, dinner);
    await h.react(sam, h.sends().at(-1)!.id);
    const [mayaLine, joLine] = h.sends().slice(-2);
    expect(mayaLine!.text).toBe("maya, you're $30 to sam. 👍 to pay.");
    return { h, source, mayaLine: mayaLine!, joLine: joLine! };
  }
  let made = 0;
  const said = (handle: string, text: string, extra: Partial<InboundMessage> = {}): InboundMessage => {
    const id = extra.messageId ?? `late-${++made}`;
    return {
      kind: "message", eventId: `event-${id}`, groupId, messageId: id, handle, fallbackName: handleFallback(handle), text,
      media: [], original: true, at: Date.now(), directed: false, directedText: text, ...extra,
    };
  };
  const hanging = () => ({ callBasket: vi.fn(), payShare: vi.fn<Executor["payShare"]>(() => new Promise(() => {})) });

  it("never confirms a readback in one group with a 👍 on the same message ID in another (Telegram IDs are per chat)", async () => {
    h = harness({ app: "telegram" });
    for (const handle of [sam, maya]) h.identities.link(h.identities.issue("telegram", handle, Date.now(), "web"), handle, Date.now());
    h.fund(sam);
    await h.join([sam, "sam"], [maya, "maya"]);
    await h.message(sam, "brunch was $60, split with maya");
    const readback = h.sends().at(-1)!;
    expect(readback.text).toMatch(/👍 if that's right\.$/);
    const before = h.sends().length;
    await h.react(sam, readback.id, "👍", { groupId: "group-2" });
    await h.message(sam, "yes", { groupId: "group-2", replyTo: readback.id });
    expect(h.since(before)).toEqual([]);
    expect(h.db.prepare("SELECT status FROM splits").all()).toEqual([{ status: "draft" }]);
    await h.react(sam, readback.id);
    expect(h.sends().at(-2)!.text).toBe("maya, you're $30 to sam. tap to pay.");
  });

  it("takes confirming words only from the member's own typed message: a forward or a caption confirms nothing", async () => {
    h = harness();
    for (const handle of [sam, maya, jo]) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    await h.message(sam, dinner);
    const readback = h.sends().at(-1)!;
    const media = [{ url: "https://files.messages.example/p.jpg", mimeType: "image/png" }];
    await h.message(sam, "yes", { replyTo: readback.id, original: false });
    await h.message(sam, "yes", { replyTo: readback.id, original: false, media });
    expect(h.db.prepare("SELECT status FROM splits").get()).toEqual({ status: "draft" });
    await h.message(sam, "yes", { replyTo: readback.id });
    const mayaLine = h.sends().at(-2)!;
    const forwarded = await h.message(maya, "pay", { replyTo: mayaLine.id, original: false });
    await h.message(maya, "pay", { original: false });
    expect(h.paid()).toEqual([]);
    // Still chatter for the reader.
    expect(h.db.prepare("SELECT text FROM messages WHERE messageId = ?").get(forwarded.messageId)).toEqual({ text: "pay" });
    await h.message(maya, "pay", { replyTo: mayaLine.id });
    expect(h.paid()).toHaveLength(1);
  });

  it("does nothing with a bare \"pay\" while two lines are open, even on a redelivery after one is paid", async () => {
    h = harness();
    for (const handle of [sam, maya, jo]) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    await h.message(sam, dinner);
    await h.react(sam, h.sends().at(-1)!.id);
    const dinnerLine = h.sends().at(-2)!;
    await h.message(jo, "brunch was $60, split with maya");
    await h.react(jo, h.sends().at(-1)!.id);

    const bare = await h.message(maya, "pay");
    expect(h.paid()).toEqual([]);
    await h.message(maya, "pay", { replyTo: dinnerLine.id });
    expect(h.paid()).toHaveLength(1);
    // Now only one line is open, but this event was already decided: nothing.
    await h.redeliver(bare);
    expect(h.paid()).toHaveLength(1);
  });

  it("never matches a delayed bare \"pay\" to a line posted after it was sent", async () => {
    const { h } = await lines();
    const [line] = h.splitStorage.openLines({ app: "imessage", groupId }, maya);
    await h.redeliver(said(maya, "pay", { at: line!.postedAt! - 1 }));
    // Sent at the same moment: the order can't be told.
    await h.redeliver(said(maya, "pay", { at: line!.postedAt! }));
    expect(h.paid()).toEqual([]);
    await h.message(maya, "pay");
    expect(h.paid()).toEqual([{ handle: maya, ref: expect.any(String), amount_micros: 30_000_000 }]);
  });

  it("orders a bare \"pay\" on Telegram by message ID, not by its whole-second time", async () => {
    const { h, mayaLine } = await lines({ app: "telegram" });
    await h.redeliver(said(maya, "pay", { messageId: String(Number(mayaLine.id) - 1), at: Date.now() + 5_000 }));
    expect(h.paid()).toEqual([]);
    await h.redeliver(said(maya, "pay", { messageId: String(Number(mayaLine.id) + 50) }));
    expect(h.paid()).toHaveLength(1);
  });

  it("finishes a payment a stop interrupted under the same confirmation, once", async () => {
    const executor = hanging();
    const { h, mayaLine } = await lines({ executor });
    const pay = said(maya, "pay", { replyTo: mayaLine.id });
    void h.loop.receive(pay);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(executor.payShare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ handle: maya, resumed: false }));
    const { confirmationId } = executor.payShare.mock.calls[0]![0];

    await h.restart();
    await h.redeliver(pay);
    expect(h.db.prepare("SELECT confirmation_id, handle FROM paper_executions").all()).toEqual([{ confirmation_id: confirmationId, handle: maya }]);
    const before = h.sends().length;
    await h.redeliver(pay);
    expect(h.paid()).toHaveLength(1);
    expect(h.since(before)).toEqual([]);
    expect(h.db.prepare("SELECT count(*) AS count FROM money_confirmations WHERE kind = 'share'").get()).toEqual({ count: 1 });
  });

  it("reconciles a payment that went out before a stop kept its outcome from being recorded", async () => {
    const payShare = vi.fn<Executor["payShare"]>(async () => ({ kind: "done" }));
    const { h, mayaLine } = await lines({ executor: { callBasket: vi.fn(), payShare } });
    const settle = vi.spyOn(h.splitStorage, "settlePayment").mockImplementationOnce(() => { throw new Error("stopped"); });
    const pay = await h.message(maya, "pay", { replyTo: mayaLine.id });
    expect(h.logger.warn).toHaveBeenCalledWith("split step failed", { groupId });
    await h.redeliver(pay);
    expect(payShare.mock.calls.map(([payment]) => payment.resumed)).toEqual([false, true]);
    expect(payShare.mock.calls[1]![0].confirmationId).toBe(payShare.mock.calls[0]![0].confirmationId);
    expect(settle).toHaveBeenLastCalledWith(expect.any(String), payShare.mock.calls[0]![0].confirmationId, "paid", expect.any(Number));
    await h.redeliver(pay);
    expect(payShare).toHaveBeenCalledTimes(2);
  });

  it("refuses a correction while a payment is in flight, and while it is ambiguous", async () => {
    const executor = hanging();
    const { h, mayaLine } = await lines({ executor });
    void h.loop.receive(said(maya, "pay", { replyTo: mayaLine.id }));
    await vi.advanceTimersByTimeAsync(30_000);
    const late = await h.message(sam, "wait it was $200");
    expect(h.sends().at(-1)).toMatchObject({ text: "that one's out already. start a new split.", replyTo: late.messageId });
    expect(h.db.prepare("SELECT revision FROM splits").get()).toEqual({ revision: 1 });

    const ambiguous = vi.fn<Executor["payShare"]>(async () => ({ kind: "ambiguous" }));
    const second = await lines({ executor: { callBasket: vi.fn(), payShare: ambiguous } });
    await second.h.message(maya, "pay", { replyTo: second.mayaLine.id });
    expect(second.h.sends().at(-1)!.text).toBe("not sure that went through. checking.");
    await second.h.message(sam, "wait it was $200");
    expect(second.h.sends().at(-1)!.text).toBe("that one's out already. start a new split.");
    await second.h.react(maya, second.mayaLine.id);
    expect(ambiguous).toHaveBeenCalledOnce();
  });

  it("lets a member confirm again after a failed payment, and pays at most once", async () => {
    const payShare = vi.fn<Executor["payShare"]>()
      .mockResolvedValueOnce({ kind: "insufficient_funds" }).mockResolvedValue({ kind: "done" });
    const { h, mayaLine } = await lines({ executor: { callBasket: vi.fn(), payShare } });
    await h.message(maya, "pay", { replyTo: mayaLine.id });
    expect(h.sends().at(-1)!.text).toBe("that's more than you've got. add money or call less.");
    const thumbs = await h.react(maya, mayaLine.id);
    expect(h.posted.at(-1)).toEqual({ kind: "react", messageId: thumbs.messageId, emoji: "👀" });
    await h.message(maya, "pay", { replyTo: mayaLine.id });
    await h.react(maya, mayaLine.id);
    expect(payShare).toHaveBeenCalledTimes(2);
    expect(payShare.mock.calls[1]![0].confirmationId).not.toBe(payShare.mock.calls[0]![0].confirmationId);
  });

  describe("a share paid live", () => {
    // The live executor on the chat's own database, with Privy and the RPC stood in for. What lands
    // under a signature is decoded from exactly the transaction Privy was handed.
    function live(h: ReturnType<typeof harness>) {
      const privy = fakePrivy();
      const chain = fakeChain();
      const execution = new ExecutionStorage(h.db);
      const shares = splitShares(h.splitStorage, h.identities);
      let sent = 0;
      /** Privy's send: by default it lands. `then` decides what Privy answers after the chain has it. */
      const send = (then: (hash: string) => Promise<{ hash: string }> = async (hash) => ({ hash })) =>
        async (_wallet: string, input: unknown) => {
          const { transaction } = input as { transaction: string };
          const hash = `share-sig-${++sent}`;
          chain.state.transactions.set(hash, landedAs(transaction));
          const reference = landedAs(transaction).instructions.at(-1)!.accounts[4]!;
          chain.state.byAddress.set(reference, [hash]);
          return then(hash);
        };
      privy.signAndSendTransaction.mockImplementation(send());
      const executor = () => new LiveExecutor({
        db: h.db, wallets: h.wallets, execution, shares, basket: () => undefined,
        signer: createSigner({ storage: h.wallets, privy: privy.sdk, authorizationKey: "test-key", logger: h.logger }),
        chain: chain.chain, phoenix: fakePhoenix(), jupiter: fakeJupiter(address(maya), () => ({}) as EventLeg).jupiter, swap: fakeSwap,
        quotes: fakeQuotes, findSent: vi.fn(async () => null), actionReceipt: vi.fn(async () => ({ status: "pending", signatures: [] })),
        logger: h.logger,
      });
      /** Privy's record of a send, as reconciling reads it: none by default. */
      const findSent = vi.fn<(referenceId: string) => Promise<SentRecord | null>>(async () => null);
      const settle = () => reconcile({
        wallets: h.wallets, execution, shares, chain: chain.chain, jupiter: fakeJupiter(address(maya), () => ({}) as EventLeg).jupiter,
        findSent, actionReceipt: vi.fn(async () => ({ status: "pending", signatures: [] })), logger: h.logger,
      });
      return { privy, chain, execution, executor, send, settle, findSent };
    }

    /**
     * Delivers an event and waits for it, moving the fake clock along between real turns of the event
     * loop: deriving token accounts is real async work, so a fixed advance can finish before it does.
     */
    const deliver = async (h: ReturnType<typeof harness>, event: InboundMessage) => {
      let finished = false;
      const done = h.loop.receive(event).finally(() => { finished = true; });
      for (let turns = 0; !finished && turns < 500; turns++) {
        await turn();
        await vi.advanceTimersByTimeAsync(500);
      }
      await done;
      return event;
    };
    /** Waits, the same way, until `ready` holds. */
    const until = async (ready: () => boolean) => {
      for (let turns = 0; !ready() && turns < 500; turns++) {
        await turn();
        await vi.advanceTimersByTimeAsync(500);
      }
      expect(ready()).toBe(true);
    };

    const mayaShare = (h: ReturnType<typeof harness>) => h.db.prepare(`
      SELECT reference, confirmationId, ambiguousAt IS NOT NULL AS ambiguous, paidAt IS NOT NULL AS paid
      FROM payment_requests WHERE memberId = ?
    `).get(maya) as { reference: string; confirmationId: number | null; ambiguous: number; paid: number };

    it("claims, sends exactly maya's $30 from her own account to sam's, lands, and marks it paid with the landing", async () => {
      const { h, mayaLine } = await lines();
      const { privy, chain, execution, executor } = live(h);
      await h.restart(executor());
      const markPaid = vi.spyOn(h.splitStorage, "markPaid");
      const inside: boolean[] = [];
      const original = SplitStorage.prototype.markPaid;
      markPaid.mockImplementation(function (this: SplitStorage, reference: string, now: number) {
        inside.push(h.db.isTransaction);
        return original.call(this, reference, now);
      });
      const pay = await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));

      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();
      expect(privy.signAndSendTransaction.mock.calls[0]![0]).toBe(`w${maya}`);
      // The one transfer Privy was handed: $30 of USDC from maya's own account, by maya, to sam's, with the reference.
      const [transfer, ...others] = chain.state.transactions.get("share-sig-1")!.instructions.filter((ix) => ix.program === TOKEN_PROGRAM);
      expect(others).toEqual([]);
      expect(transfer!.accounts).toEqual([
        await associatedTokenAccount(address(maya), USDC_MINT), USDC_MINT, await associatedTokenAccount(address(sam), USDC_MINT),
        address(maya), mayaShare(h).reference,
      ]);
      expect(new DataView(transfer!.data.buffer).getBigUint64(1, true)).toBe(30_000_000n);
      const { reference, confirmationId } = mayaShare(h);
      const [step] = execution.steps(confirmationId!);
      expect(step).toMatchObject({ kind: "share", landing: "landed", signature: "share-sig-1" });
      // Paid with its landing, inside the one transaction that recorded it.
      expect(markPaid.mock.calls[0]?.[0]).toBe(reference);
      expect(inside[0]).toBe(true);
      expect(mayaShare(h)).toMatchObject({ paid: 1, ambiguous: 0 });
      expect(h.posted.at(-1)).toEqual({ kind: "react", messageId: pay.messageId, emoji: "👀" });
      // Paid once: another "pay" or 👍 signs nothing.
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      await h.react(maya, mayaLine.id);
      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();
    });

    it("says ambiguous when Privy's answer is lost, keeps the split frozen, and marks it paid once reconciling proves it", async () => {
      const { h, mayaLine } = await lines();
      const { privy, executor, send, settle } = live(h);
      await h.restart(executor());
      privy.signAndSendTransaction.mockImplementationOnce(send(async () => { throw new Error("socket hang up"); }));
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      expect(h.sends().at(-1)!.text).toBe("not sure that went through. checking.");
      expect(mayaShare(h)).toMatchObject({ ambiguous: 1, paid: 0 });
      await deliver(h, said(sam, "wait it was $200"));
      expect(h.sends().at(-1)!.text).toBe("that one's out already. start a new split.");
      // Frozen: maya's 👍 confirms nothing while it's unknown.
      await h.react(maya, mayaLine.id);
      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();

      expect(await settle()).toMatchObject({ settled: 1 });
      expect(mayaShare(h)).toMatchObject({ paid: 1 });
      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();
    });

    it("reopens a share Privy refused for a new confirmation, then pays it once", async () => {
      const { h, mayaLine } = await lines();
      const { privy, chain, executor } = live(h);
      await h.restart(executor());
      privy.signAndSendTransaction.mockRejectedValueOnce(httpError(400, "bad request"));
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      expect(h.sends().at(-1)!.text).toBe("didn't go through. nothing moved.");
      expect(mayaShare(h)).toMatchObject({ confirmationId: null, paid: 0 });
      const first = privy.signAndSendTransaction.mock.calls.length;

      await h.react(maya, mayaLine.id);
      expect(mayaShare(h)).toMatchObject({ paid: 1 });
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(first + 1);
      expect([...chain.state.transactions.keys()]).toHaveLength(1);
    });

    it("frees a share a stop left unrecorded once reconciling proves it failed, then pays a new confirmation once", async () => {
      const { h, mayaLine } = await lines();
      const { privy, chain, executor, send, settle, findSent } = live(h);
      await h.restart(executor());
      // Privy took it and it failed at finalized, but the process stops before Privy's answer comes back.
      privy.signAndSendTransaction.mockImplementationOnce(send((hash) => {
        chain.state.statuses.set(hash, FAILED_FINAL);
        return new Promise(() => {});
      }));
      void h.loop.receive(said(maya, "pay", { replyTo: mayaLine.id }));
      await until(() => privy.signAndSendTransaction.mock.calls.length === 1);
      const claimed = mayaShare(h);
      expect(claimed).toMatchObject({ ambiguous: 0, paid: 0 });
      expect(claimed.confirmationId).not.toBeNull();

      await h.restart(executor());
      findSent.mockResolvedValue({ hash: "share-sig-1", status: "execution_reverted" });
      expect(await settle()).toMatchObject({ settled: 1 });
      expect(mayaShare(h)).toMatchObject({ confirmationId: null, paid: 0 });

      await h.react(maya, mayaLine.id);
      expect(mayaShare(h)).toMatchObject({ paid: 1 });
      expect(mayaShare(h).confirmationId).not.toBe(claimed.confirmationId);
      await h.react(maya, mayaLine.id);
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(2);
    });

    it("refuses a correction while maya's payment is in flight", async () => {
      const { h, mayaLine } = await lines();
      const { privy, executor } = live(h);
      await h.restart(executor());
      privy.signAndSendTransaction.mockImplementationOnce(() => new Promise(() => {}));
      void h.loop.receive(said(maya, "pay", { replyTo: mayaLine.id }));
      await until(() => privy.signAndSendTransaction.mock.calls.length === 1);
      const late = await deliver(h, said(sam, "wait it was $200"));
      expect(h.sends().at(-1)).toMatchObject({ text: "that one's out already. start a new split.", replyTo: late.messageId });
      expect(h.db.prepare("SELECT revision FROM splits").get()).toEqual({ revision: 1 });
    });

    it("reconciles a payment a stop interrupted instead of signing it again", async () => {
      const { h, mayaLine } = await lines();
      const { privy, executor, send } = live(h);
      await h.restart(executor());
      // Privy took it and the chain has it, but the process stops before Privy's answer comes back.
      privy.signAndSendTransaction.mockImplementationOnce(send(() => new Promise(() => {})));
      const pay = said(maya, "pay", { replyTo: mayaLine.id });
      void h.loop.receive(pay);
      await until(() => privy.signAndSendTransaction.mock.calls.length === 1);

      await h.restart(executor());
      await deliver(h, pay);
      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();
      expect(mayaShare(h)).toMatchObject({ paid: 1 });
      expect(h.posted.at(-1)).toEqual({ kind: "react", messageId: pay.messageId, emoji: "👀" });
    });
  });
});

describe("receipts", () => {
  it("reads a posted photo and splits it with its caption, the photo's message as the source", async () => {
    h = harness();
    h.fund(sam);
    await h.join([sam, "sam"], [maya, "maya"]);
    const photo = await h.message(sam, "split this with maya", { media: [{ url: "https://files.messages.example/r.jpg", mimeType: "image/jpeg" }] });
    expect(h.reads.receipt).toHaveBeenCalledExactlyOnceWith({ data: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: "image/jpeg" });
    expect(h.sends().at(-1)).toMatchObject({
      text: "$22 at harbor grill. sam paid. sam, maya. $11 each. sam, 👍 if that's right.", replyTo: photo.messageId,
    });
  });

  it("holds a photo without a caption for the poster's split message", async () => {
    h = harness();
    await h.join([sam, "sam"], [maya, "maya"]);
    const photo = await h.message(sam, "", { media: [{ url: "https://files.messages.example/r.jpg", mimeType: "image/jpeg" }] });
    expect(h.reads.receipt).toHaveBeenCalledOnce();
    expect(h.sends()).toEqual([]);
    await h.message(sam, "split this with maya");
    expect(h.sends().at(-1)).toMatchObject({ text: expect.stringMatching(/^\$22 at harbor grill\./), replyTo: photo.messageId });
  });

  it("says it can't read a receipt that doesn't add up, and stays quiet on a photo that isn't one", async () => {
    const off = { ...harborGrill, total: "25.00" };
    h = harness({ reads: { receipt: async () => ({ ...toReceipt(off), usage: null }) } });
    const media = [{ url: "https://files.messages.example/r.jpg", mimeType: "image/jpeg" }];
    const photo = await h.message(sam, "", { media });
    expect(h.sends().at(-1)).toMatchObject({ text: "can't read that receipt. what was the total", replyTo: photo.messageId });
    h.reads.receipt.mockImplementation(async () => ({ rejection: "unreadable", usage: null }));
    const before = h.sends().length;
    await h.message(sam, "", { media, messageId: "selfie" });
    expect(h.since(before)).toEqual([]);
  });

  it("converts a HEIC photo to JPEG before reading it, and reads nothing when it can't", async () => {
    const convert = vi.fn(async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
    h = harness({ convert });
    h.fund(sam);
    await h.join([sam, "sam"], [maya, "maya"]);
    await h.message(sam, "split this with maya", { media: [{ url: "https://files.messages.example/r.heic", mimeType: "image/heic" }] });
    expect(convert).toHaveBeenCalledExactlyOnceWith(new Uint8Array([0xff, 0xd8, 0xff]));
    expect(h.reads.receipt).toHaveBeenCalledExactlyOnceWith({ data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" });

    convert.mockRejectedValueOnce(new Error("no sips"));
    await h.message(sam, "", { media: [{ url: "https://files.messages.example/s.heif", mimeType: "image/heif" }] });
    expect(h.reads.receipt).toHaveBeenCalledOnce();
    expect(h.logger.warn).toHaveBeenCalledWith("receipt conversion failed", { groupId });
  });

  it("reads nothing when the photo can't be fetched", async () => {
    h = harness({ download: async () => { throw new MediaFetchError(); } });
    await h.message(sam, "", { media: [{ url: "https://files.messages.example/r.jpg", mimeType: "image/jpeg" }] });
    expect(h.reads.receipt).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith("receipt download failed", { groupId });
  });
});

describe("fetching a photo", () => {
  const limits = { maxBytes: 8, timeoutMs: 1_000 };

  it("returns the bytes within the cap", async () => {
    const request = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    expect(await fetchCapped("https://cdn.example/r.jpg", limits, request)).toEqual(Buffer.from([1, 2, 3]));
  });

  it("refuses a file over the cap, by its length or by what arrives, and anything but https", async () => {
    const big = new Uint8Array(9);
    await expect(fetchCapped("https://cdn.example/r.jpg", limits, async () => new Response(big))).rejects.toThrow(MediaFetchError);
    const stream = () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
        controller.enqueue(new Uint8Array(5));
        controller.close();
      },
    }));
    await expect(fetchCapped("https://cdn.example/r.jpg", limits, async () => stream())).rejects.toThrow(MediaFetchError);
    await expect(fetchCapped("http://cdn.example/r.jpg", limits, async () => new Response("x"))).rejects.toThrow(MediaFetchError);
    await expect(fetchCapped("https://cdn.example/r.jpg", limits, async () => new Response("x", { status: 404 })))
      .rejects.toThrow(MediaFetchError);
  });

  it("never follows a redirect", async () => {
    const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
      // What fetch does with redirect: "error" when the server redirects.
      if (init?.redirect === "error") throw new TypeError("fetch failed: redirect");
      return new Response(new Uint8Array([1]));
    });
    await expect(fetchCapped("https://cdn.example/r.jpg", limits, request as typeof fetch)).rejects.toThrow(MediaFetchError);
    expect(request).toHaveBeenCalledWith("https://cdn.example/r.jpg", expect.objectContaining({ redirect: "error" }));
    await expect(fetchCapped("https://cdn.example/r.jpg", limits, async () => new Response(null, { status: 302, headers: { location: "http://x" } })))
      .rejects.toThrow(MediaFetchError);
  });

  it("gives up at the timeout, with no URL in the error", async () => {
    vi.useRealTimers();
    const request = (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted https://secret.example/token")));
    });
    const failed = fetchCapped("https://secret.example/token", { maxBytes: 8, timeoutMs: 20 }, request as typeof fetch);
    await expect(failed).rejects.toThrow(MediaFetchError);
    await expect(failed).rejects.not.toThrow(/secret/);
  });
});

describe("shared tables", () => {
  it("opens a database that has the split and wallet tables, in either order", () => {
    for (const order of [["wallets", "splits", "bot"], ["bot", "splits", "wallets"]]) {
      const db = new DatabaseSync(":memory:");
      try {
        for (const part of order) {
          if (part === "wallets") new WalletStorage(db);
          if (part === "splits") new SplitStorage(db);
          if (part === "bot") new BotStorage(db);
        }
        expect(() => new BotStorage(db)).not.toThrow();
        expect(() => new SplitStorage(db)).not.toThrow();
      } finally {
        db.close();
      }
    }
  });
});
