import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { parseLookup } from "../../src/bot/commands.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { formatLookupReply, sanitizeCatalyst, snapshotForSubject } from "../../src/bot/lookup.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import type { ChatTransport, InboundMessage } from "../../src/bot/transport.ts";
import { stockLine } from "../../src/bot/voice.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const groupId = "group-lookup";
const sam = "+14155550001";

function createHarness(options: { lookupCatalyst?: (query: { subject: string; question: string }, now: number) => Promise<string | null> } = {}) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const catalog = recordedCatalog();
  const sent: { text: string; replyTo?: string }[] = [];
  let seq = 0;
  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: async (_groupId, text, sendOptions = {}) => {
      const id = `bot-${++seq}`;
      sent.push({ text, replyTo: sendOptions.replyTo });
      return id;
    },
    react: async () => {},
    typing: async () => {},
    direct: async () => {},
  };
  const readBeliefs = vi.fn(async () => []);
  const readMarkets = vi.fn(async () => []);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const loop = createChatLoop({
    transport,
    storage,
    members,
    identities,
    wallets,
    executor: new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps }),
    catalog,
    readBeliefs,
    readMarkets,
    lookupCatalyst: options.lookupCatalyst,
    logger,
    instant: true,
  });

  async function message(text: string, { directed = false }: { directed?: boolean } = {}) {
    const id = `m-${++seq}`;
    const event: InboundMessage = {
      kind: "message",
      eventId: `${id}:event`,
      groupId,
      messageId: id,
      handle: sam,
      fallbackName: "sam",
      text,
      media: [],
      original: true,
      at: Date.now(),
      directed,
      directedText: text,
    };
    await loop.receive(event);
    await loop.flush();
    return id;
  }

  return { db, loop, sent, readBeliefs, logger, message, stop: async () => { await loop.stop(); db.close(); } };
}

describe("opinion refusals in stockLine", () => {
  it("refuses bullish/bearish and directional opinion asks deadpan", () => {
    expect(stockLine("@bluff is nvda bullish or bearish?")).toBe("i don't have takes. you do.");
    expect(stockLine("are you bullish on sol?")).toBe("i don't have takes. you do.");
    expect(stockLine("is btc a buy?")).toBe("i don't have takes. you do.");
    expect(stockLine("is tsla bearish right now?")).toBe("i don't have takes. you do.");
  });

  it("refuses trade pick asks deadpan", () => {
    expect(stockLine("@bluff should i long nvda?")).toBe("i don't do picks. say what you think and i'll back it.");
    expect(stockLine("should we short tsla")).toBe("i don't do picks. say what you think and i'll back it.");
    expect(stockLine("should i buy sol?")).toBe("i don't do picks. say what you think and i'll back it.");
  });
});

describe("parseLookup", () => {
  it("parses catalyst questions and detects move direction", () => {
    expect(parseLookup("why is nvda dumping?")).toMatchObject({ kind: "catalyst", subject: "nvda", move: "down" });
    expect(parseLookup("why did sol pump today")).toMatchObject({ kind: "catalyst", subject: "sol", move: "up" });
    expect(parseLookup("reason behind btc dump")).toMatchObject({ kind: "catalyst", subject: "btc", move: "down" });
    expect(parseLookup("what happened to tsla?")).toMatchObject({ kind: "catalyst", subject: "tsla" });
    expect(parseLookup("any news on fed?")).toMatchObject({ kind: "catalyst", subject: "fed" });
  });

  it("parses live quote and odds checks", () => {
    expect(parseLookup("nvda price")).toMatchObject({ kind: "quote", subject: "nvda" });
    expect(parseLookup("where is sol trading?")).toMatchObject({ kind: "quote", subject: "sol" });
    expect(parseLookup("what's btc at?")).toMatchObject({ kind: "quote", subject: "btc" });
    expect(parseLookup("odds on fed")).toMatchObject({ kind: "quote", subject: "fed" });
  });

  it("fails closed on statements, vague pronouns, and multi-line text", () => {
    expect(parseLookup("nvda is dumping, short it")).toBeUndefined();
    expect(parseLookup("why is it dumping?")).toBeUndefined();
    expect(parseLookup("why is nvda dumping?\nalso long sol")).toBeUndefined();
  });
});

describe("snapshotForSubject, sanitizeCatalyst, and formatLookupReply", () => {
  it("resolves live catalog marks and event odds deterministically", () => {
    const catalog = recordedCatalog().forTime(start);
    const nvda = snapshotForSubject("nvidia", catalog, start);
    expect(nvda.perp?.symbol).toBe("NVDA");
    expect(nvda.perp?.mark).toBeGreaterThan(0n);

    const lines = formatLookupReply(
      { kind: "catalyst", subject: "nvda", move: "down", question: "why is nvda dumping?" },
      nvda,
      "export curbs headline hit earlier.",
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("nvda's at $");
    expect(lines[0]).toContain("export curbs headline hit earlier.");
    expect(lines[1]).toBe("overreaction or cooked?");
  });

  it("sanitizes markdown/URLs/exclamations and drops opinionated catalyst text", () => {
    expect(sanitizeCatalyst("Export curbs hit chips! ([Reuters](https://reuters.com/x))")).toBe("export curbs hit chips.");
    expect(sanitizeCatalyst("nvda looks bullish, buy the dip")).toBeNull();
    expect(sanitizeCatalyst("analyst raised price target")).toBeNull();
  });

  it("handles unknown subjects with no catalyst gracefully", () => {
    const catalog = recordedCatalog().forTime(start);
    const empty = snapshotForSubject("zzznosuchasset", catalog, start);
    expect(formatLookupReply(
      { kind: "catalyst", subject: "zzznosuchasset", move: "down", question: "why is zzznosuchasset dumping?" },
      empty,
      null,
    )).toEqual(["nothing clear on the tape for zzznosuchasset."]);
  });
});

describe("chat loop integration for lookups and opinion refusals", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of cleanups.splice(0)) await stop();
  });

  it("answers tagged catalyst lookup with deterministic mark + neutral catalyst and tosses take back", async () => {
    const lookupCatalyst = vi.fn(async () => "export curbs headline hit chipmakers");
    const h = createHarness({ lookupCatalyst });
    cleanups.push(h.stop);

    const msgId = await h.message("@bluff why is nvda dumping?", { directed: true });
    expect(lookupCatalyst).toHaveBeenCalledTimes(1);
    expect(h.readBeliefs).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]).toMatchObject({
      replyTo: msgId,
      text: expect.stringMatching(/^nvda's at \$[0-9,.]+\. export curbs headline hit chipmakers\.$/),
    });
    expect(h.sent[1]).toEqual({ text: "overreaction or cooked?", replyTo: undefined });
  });

  it("ignores undirected ambient 'why is X dumping?' messages", async () => {
    const lookupCatalyst = vi.fn(async () => "should not be called");
    const h = createHarness({ lookupCatalyst });
    cleanups.push(h.stop);

    await h.message("why is nvda dumping?", { directed: false });
    expect(lookupCatalyst).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(0);
  });

  it("refuses '@bluff is nvda bullish or bearish?' without searching or pricing", async () => {
    const lookupCatalyst = vi.fn(async () => "should not be called");
    const h = createHarness({ lookupCatalyst });
    cleanups.push(h.stop);

    await h.message("@bluff is nvda bullish or bearish?", { directed: true });
    expect(lookupCatalyst).not.toHaveBeenCalled();
    expect(h.readBeliefs).not.toHaveBeenCalled();
    expect(h.sent).toEqual([expect.objectContaining({ text: "i don't have takes. you do." })]);
  });

  it("answers pure quote lookups from catalog without calling web search", async () => {
    const lookupCatalyst = vi.fn(async () => "should not be called");
    const h = createHarness({ lookupCatalyst });
    cleanups.push(h.stop);

    await h.message("@bluff nvda price", { directed: true });
    expect(lookupCatalyst).not.toHaveBeenCalled();
    expect(h.readBeliefs).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]!.text).toMatch(/^nvda's at \$[0-9,.]+ on phoenix\./);
    expect(h.sent[1]!.text).toBe("so where are you on it?");
  });

  it("falls back to deterministic venue mark when catalyst lookup throws", async () => {
    const lookupCatalyst = vi.fn(async () => { throw new Error("network down"); });
    const h = createHarness({ lookupCatalyst });
    cleanups.push(h.stop);

    await h.message("@bluff why is nvda pumping?", { directed: true });
    expect(lookupCatalyst).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalled();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]!.text).toMatch(/^nvda's at \$[0-9,.]+ on phoenix\.$/);
    expect(h.sent[1]!.text).toBe("chasing or fading?");
  });
});
