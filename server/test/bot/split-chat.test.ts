import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import type { Executor, ExecutorOutcome } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { fetchCapped, MediaFetchError } from "../../src/bot/media.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { createSplitHandler, mightBeSplit } from "../../src/bot/split-chat.ts";
import type { SplitReads } from "../../src/bot/split-chat.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { handleFallback } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage, InboundReaction } from "../../src/bot/transport.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { SplitStorage, startSplit, toIntent, toReceipt } from "../../src/split/index.ts";
import type { ModelIntent, ModelReceipt, Split } from "../../src/split/index.ts";
import { base58 } from "../../src/split/pay.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const groupId = "group-1";
const sam = "+14155550001";
const maya = "+14155550002";
const dev = "+14155550003";
const jo = "+14155550004";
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
};

const harborGrill: ModelReceipt = {
  legible: true, merchant: "Harbor Grill", currency: "USD",
  items: [{ label: "Burger", quantity: 1, amount: "14.00" }, { label: "Fries", quantity: 1, amount: "6.00" }],
  subtotal: "20.00", tax: ["2.00"], tip: null, fees: [], total: "22.00",
};

type Posted = { kind: "send"; text: string; replyTo?: string; id: string } | { kind: "react"; messageId: string; emoji: string };

function harness(options: { executor?: Executor; reads?: Partial<SplitReads>; download?: ChatTransport["download"] } = {}) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets);
  const splitStorage = new SplitStorage(db);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const posted: Posted[] = [];
  let nextId = 1;
  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: async (_group, text, { replyTo }) => {
      const id = `bluff-${nextId++}`;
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
  const loop = createChatLoop({
    transport, storage, members, identities: new ChatIdentities(db), wallets, executor: options.executor ?? new PaperExecutor(db),
    splits: createSplitHandler({ splits: splitStorage, messages: storage, reads, logger }),
    catalog: recordedCatalog(), readBeliefs: async () => [], readMarkets: async () => [], logger, random: () => 0,
    setupUrl: "https://bluff.example/setup",
  });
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
  const react = async (handle: string, messageId: string, emoji = "👍", extra: Partial<InboundReaction> = {}) => {
    const inbound: InboundReaction = {
      kind: "reaction", eventId: `event-reaction-${++event}`, groupId, messageId, handle,
      fallbackName: handleFallback(handle), emoji, added: true, at: Date.now(), ...extra,
    };
    await settle(loop.receive(inbound));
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
  return { db, loop, logger, posted, reads, message, react, fund, join, sends, since, paid, splitStorage };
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

    await h.message(sam, "split this with maya", { media: [{ url: "https://cdn.linq.example/r.jpg", mimeType: "image/jpeg" }] });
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

describe("receipts", () => {
  it("reads a posted photo and splits it with its caption, the photo's message as the source", async () => {
    h = harness();
    h.fund(sam);
    await h.join([sam, "sam"], [maya, "maya"]);
    const photo = await h.message(sam, "split this with maya", { media: [{ url: "https://cdn.linq.example/r.jpg", mimeType: "image/jpeg" }] });
    expect(h.reads.receipt).toHaveBeenCalledExactlyOnceWith({ data: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: "image/jpeg" });
    expect(h.sends().at(-1)).toMatchObject({
      text: "$22 at harbor grill. sam paid. sam, maya. $11 each. sam, 👍 if that's right.", replyTo: photo.messageId,
    });
  });

  it("holds a photo without a caption for the poster's split message", async () => {
    h = harness();
    await h.join([sam, "sam"], [maya, "maya"]);
    const photo = await h.message(sam, "", { media: [{ url: "https://cdn.linq.example/r.jpg", mimeType: "image/jpeg" }] });
    expect(h.reads.receipt).toHaveBeenCalledOnce();
    expect(h.sends()).toEqual([]);
    await h.message(sam, "split this with maya");
    expect(h.sends().at(-1)).toMatchObject({ text: expect.stringMatching(/^\$22 at harbor grill\./), replyTo: photo.messageId });
  });

  it("says it can't read a receipt that doesn't add up, and stays quiet on a photo that isn't one", async () => {
    const off = { ...harborGrill, total: "25.00" };
    h = harness({ reads: { receipt: async () => ({ ...toReceipt(off), usage: null }) } });
    const media = [{ url: "https://cdn.linq.example/r.jpg", mimeType: "image/jpeg" }];
    const photo = await h.message(sam, "", { media });
    expect(h.sends().at(-1)).toMatchObject({ text: "can't read that receipt. what was the total", replyTo: photo.messageId });
    h.reads.receipt.mockImplementation(async () => ({ rejection: "unreadable", usage: null }));
    const before = h.sends().length;
    await h.message(sam, "", { media, messageId: "selfie" });
    expect(h.since(before)).toEqual([]);
  });

  it("reads nothing when the photo can't be fetched", async () => {
    h = harness({ download: async () => { throw new MediaFetchError(); } });
    await h.message(sam, "", { media: [{ url: "https://cdn.linq.example/r.jpg", mimeType: "image/jpeg" }] });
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
