// Telegram's frozen calls in the chat loop: an original, attributable event take locks only when its
// card names one real event market before cutoff, is stamped with that lock, and keeps the grade even
// if its author later walks the card back. A price-only, forwarded, imported or iMessage take doesn't
// freeze. Telegram's board and recap read the receipts standings, while iMessage keeps its old board.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { handleFallback } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage } from "../../src/bot/transport.ts";
import { DemoCatalog, demoReader } from "../../src/http/demo-sandbox.ts";
import { SocialStorage } from "../../src/social/index.ts";
import type { ForecastVerdict, FrozenForecast } from "../../src/tracking/standings.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T12:00:00Z");
const groupId = "-100";
const sam = "7";
const maya = "8";
const eventTake = "fed cuts rates in december, lock it";
const priceTake = "gold rips this month";

class TestSocial extends SocialStorage {
  readonly forecasts = new Map<string, FrozenForecast>();
  readonly grades = new Map<string, ForecastVerdict>();

  lockForecast(call: FrozenForecast): boolean {
    if (this.forecasts.has(call.beliefId) || this.grades.has(call.beliefId)) return false;
    this.forecasts.set(call.beliefId, call);
    return true;
  }

  pendingForecasts(): FrozenForecast[] {
    return [...this.forecasts.values()].filter((call) => !this.grades.has(call.beliefId));
  }

  recordVerdict(beliefId: string, result: "yes" | "no", gradedAt: number): boolean {
    const call = this.forecasts.get(beliefId);
    if (!call || this.grades.has(beliefId)) return false;
    this.grades.set(beliefId, { ...call, result, gradedAt });
    return true;
  }

  forecast(beliefId: string): FrozenForecast | undefined {
    return this.forecasts.get(beliefId);
  }

  verdict(beliefId: string): ForecastVerdict | undefined {
    return this.grades.get(beliefId);
  }

  verdictsForGroup(group: string): ForecastVerdict[] {
    return [...this.grades.values()].filter((verdict) => verdict.groupId === group);
  }
}

function harness({
  app = "telegram", scope = "telegram" as "telegram" | "demo" | undefined,
}: { app?: "telegram" | "imessage"; scope?: "telegram" | "demo" } = {}) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const social = new TestSocial(db);
  const catalog = new DemoCatalog(start);
  storage.recordRead(groupId, app, 0);
  for (const [handle, name] of [[sam, "sam"], [maya, "maya"]] as const) {
    members.see(groupId, handle, name, start);
    members.setName(app, handle, name, start);
  }
  const posted: { text: string; replyTo?: string; topicId?: number }[] = [];
  const transport: ChatTransport = {
    app: app as ChatTransport["app"],
    cardFormat: "text",
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: vi.fn(async (_group, text, options) => {
      posted.push({ text, ...options });
      return `bluff-${posted.length}`;
    }),
    react: async () => {},
    typing: async () => {},
  };
  const stamp = vi.fn(async () => ({ status: "local" }));
  const loop = createChatLoop({
    transport, storage, members, identities, wallets,
    executor: new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps }),
    catalog, readBeliefs: (window) => demoReader.readBeliefs(window), readMarkets: demoReader.readMarkets,
    logger: { info: vi.fn(), warn: vi.fn() }, random: () => 0,
    receipts: { stamp, byGroup: () => [] }, social, forecasts: social,
    ...scope === undefined ? {} : { forecastScope: scope },
    publicUrl: "https://bluff.example", shareToken: () => "key",
  });
  let event = 0;
  const message = async (handle: string, text: string, extra: Partial<InboundMessage> = {}) => {
    const id = extra.messageId ?? `msg-${++event}`;
    const inbound: InboundMessage = {
      kind: "message", eventId: `event-${id}`, groupId, messageId: id, handle, fallbackName: handleFallback(handle),
      text, media: [], original: true, at: Date.now(), directed: false, directedText: text, ...extra,
    };
    await loop.receive(inbound);
    await vi.advanceTimersByTimeAsync(60_000);
    return inbound;
  };
  const card = () => {
    const row = db.prepare("SELECT id, messageId FROM offers ORDER BY rowid DESC LIMIT 1").get();
    return row ? { offerId: String(row.id), messageId: String(row.messageId) } : undefined;
  };
  return { db, storage, social, stamp, posted, loop, message, card };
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

describe("Telegram's frozen event calls", () => {
  it("locks an original event take on the market its card names, after the belief and before it is stamped", async () => {
    h = harness();
    const take = await h.message(sam, eventTake, { topicId: 77 });
    const card = h.card()!;
    const calls = h.social.pendingForecasts();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      groupId, memberId: sam, marketId: "jup-fed-dec", marketTitle: "25 bps decrease", side: "yes",
      messageId: take.messageId, topicId: 77, ruleVersion: 1,
    });
    expect(calls[0]!.cutoffAt).toBeGreaterThan(Date.now());
    expect(h.social.snapshotsForGroup(groupId)).toHaveLength(1);
    // The receipt is stamped with the lock, never with a price-only or unmatched take.
    expect(h.stamp).toHaveBeenCalledTimes(1);
    expect((h.stamp.mock.calls[0] as unknown[])[1]).toMatchObject({ beliefId: calls[0]!.beliefId });
    // The call path is untouched.
    expect(card.messageId).toMatch(/^bluff-/);
  });

  it("leaves a price-only take as an ungraded receipt, stamped the old way", async () => {
    h = harness();
    await h.message(sam, priceTake);
    expect(h.social.pendingForecasts()).toEqual([]);
    expect(h.stamp).toHaveBeenCalledTimes(1);
    expect(h.stamp.mock.calls[0]).toHaveLength(1);
  });

  it("doesn't freeze a forwarded or photo take", async () => {
    h = harness();
    await h.message(sam, eventTake, { original: false });
    expect(h.social.pendingForecasts()).toEqual([]);
  });

  it("doesn't freeze on iMessage, even when the social game is on", async () => {
    h = harness({ app: "imessage", scope: undefined });
    await h.message(sam, eventTake);
    expect(h.social.pendingForecasts()).toEqual([]);
  });

  it("keeps a locked call's grade when its author walks the card back", async () => {
    h = harness();
    await h.message(sam, eventTake);
    const frozen = h.social.pendingForecasts()[0]!;
    const card = h.card()!;
    await h.message(sam, "nvm, take that back", { replyTo: card.messageId });
    expect(h.social.forecast(frozen.beliefId)).toBeDefined();
  });
});

describe("Telegram's receipts board and recap", () => {
  const grade = (social: TestSocial, handle: string, beliefId: string, side: "yes" | "no", at: number) => {
    const call: FrozenForecast = {
      beliefId, groupId, memberId: handle, marketId: "M-1", marketTitle: "fed cuts rates in december", side,
      cutoffAt: at, ruleVersion: 1, lockedAt: at, messageId: `m-${beliefId}`,
    };
    social.forecasts.set(beliefId, call);
    social.grades.set(beliefId, { ...call, result: "yes", gradedAt: at });
  };

  it("answers board and recap from the same standings, with the keyed board link", async () => {
    h = harness();
    grade(h.social, maya, "maya-1", "yes", start - 2_000);
    grade(h.social, maya, "maya-2", "yes", start - 1_000);
    grade(h.social, sam, "sam-1", "no", start - 1_500);
    for (const [id, handle] of [["s-1", sam], ["s-2", maya]] as const) {
      h.social.recordSnapshot({
        beliefId: id, groupId, memberId: handle, kind: "event", quote: "fed", symbol: null, direction: null,
        claim: "the fed cuts", stance: "yes", marketId: "M-1", entryMarkMicros: null, horizon: "week",
        at: start - 10_000, deadlineAt: start + 10_000, called: false,
      });
    }
    await h.message(sam, "board");
    const board = h.posted.at(-1)!.text;
    expect(board.split("\n")).toEqual([
      "receipts board",
      "1. maya 2-0, 100% right, won 2",
      "2. sam 0-1, 0% right, lost 1",
      "https://bluff.example/g/-100?k=key",
    ]);
    await h.message(sam, "recap");
    const recap = h.posted.at(-1)!.text;
    expect(recap).toContain("recap\n1. maya 2-0, 100% right, won 2");
    expect(recap).toContain("sam. you called NO. it resolved YES.");
    expect(recap).toContain("https://bluff.example/g/-100?k=key");
  });
});
