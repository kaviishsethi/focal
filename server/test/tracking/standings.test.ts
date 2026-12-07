// The receipts board's deterministic half: standings from graded calls, the exact verdict lines, and
// the outbox's once-only delivery (retry a proved miss, never an ambiguous one or a crashed send).
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { ChatSendError } from "../../src/bot/transport.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import {
  deliverDueDigests, deliverDueVerdicts, ForecastDelivery, formatStandingsBoard,
  formatStandingsRecap, movementWords, oneStoredLoss, utcPeriod, verdictText,
} from "../../src/tracking/standings.ts";
import type { DeliveryPoster } from "../../src/tracking/standings.ts";
import { computeStandings } from "../../src/social/index.ts";
import type { ForecastVerdict, FrozenForecast } from "../../src/social/index.ts";

const groupId = "-100";
const sam = "7";
const maya = "8";
const at = Date.parse("2026-12-02T12:00:00Z");

function forecast(overrides: Partial<FrozenForecast> = {}): FrozenForecast {
  return {
    beliefId: "belief-1", groupId, memberId: sam, marketId: "M-1", marketTitle: "fed cuts rates in december",
    side: "yes", cutoffAt: at, ruleVersion: 1, lockedAt: at - 60_000, messageId: "m-1", topicId: 4, ...overrides,
  };
}

function verdict(overrides: Partial<ForecastVerdict> = {}): ForecastVerdict {
  const call = { ...forecast(), result: "yes" as const, gradedAt: at, ...overrides };
  return { ...call, right: call.result === call.side };
}

describe("receipts standings", () => {
  it("counts wins, losses, accuracy and the run at the newest call", () => {
    const rows = computeStandings({ verdicts: [
      verdict({ beliefId: "1", memberId: sam, side: "yes", result: "yes", gradedAt: at - 3_000 }),
      verdict({ beliefId: "2", memberId: sam, side: "no", result: "yes", gradedAt: at - 2_000 }),
      verdict({ beliefId: "3", memberId: sam, side: "yes", result: "yes", gradedAt: at - 1_000 }),
      verdict({ beliefId: "4", memberId: maya, side: "yes", result: "yes", gradedAt: at - 1_500 }),
    ], members: [{ handle: sam, name: "sam" }, { handle: maya, name: "maya" }] });
    expect(rows).toEqual([
      { handle: maya, name: "maya", wins: 1, losses: 0, accuracyPct: 100, streak: 1 },
      { handle: sam, name: "sam", wins: 2, losses: 1, accuracyPct: 66, streak: 1 },
    ]);
  });

  it("says the two verdict lines from stored sides and results", () => {
    expect(verdictText({ ...forecast(), memberName: "maya" }, "yes"))
      .toBe("receipt check — maya called yes on fed cuts rates in december; it resolved yes.");
    expect(verdictText({ ...forecast({ side: "no" }), memberName: "sam" }, "yes"))
      .toBe("receipt check — sam called no on fed cuts rates in december; it resolved yes.");
  });

  it("shows rank movement, W/L and one stored loss in the daily board", () => {
    const rows = computeStandings({ verdicts: [
      verdict({ beliefId: "1", memberId: sam, side: "yes", result: "yes", gradedAt: at - 2_000 }),
      verdict({ beliefId: "2", memberId: sam, side: "no", result: "yes", gradedAt: at - 1_000 }),
      verdict({ beliefId: "3", memberId: maya, side: "yes", result: "yes", gradedAt: at - 1_500 }),
    ], members: [{ handle: sam, name: "sam" }, { handle: maya, name: "maya" }] });
    const text = formatStandingsBoard(rows, {
      movements: new Map([[sam, 1], [maya, 2]]), loss: oneStoredLoss([
        verdict({ beliefId: "2", memberId: sam, side: "no", result: "yes", gradedAt: at - 1_000 }),
      ], () => "sam"),
    });
    expect(text.split("\n")).toEqual([
      "receipts board",
      "1. maya 1-0, 100% right, won 1 (up 1)",
      "2. sam 1-1, 50% right, lost 1 (down 1)",
      "receipt check — sam called no on fed cuts rates in december; it resolved yes.",
    ]);
    expect(movementWords(undefined, 1)).toBe("new");
    expect(movementWords(3, 1)).toBe("up 2");
    expect(movementWords(1, 3)).toBe("down 2");
  });

  it("gives recap and board the same rows", () => {
    const rows = computeStandings({ verdicts: [verdict()], members: [{ handle: sam, name: "sam" }] });
    expect(formatStandingsRecap(rows).split("\n")).toEqual(["recap", "1. sam 1-0, 100% right, won 1"]);
    expect(formatStandingsBoard(rows).split("\n")).toEqual(["receipts board", "1. sam 1-0, 100% right, won 1"]);
  });
});

describe("the frozen-call outbox", () => {
  let db: DatabaseSync;
  let storage: BotStorage;
  let delivery: ForecastDelivery;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(at);
    db = new DatabaseSync(":memory:");
    storage = new BotStorage(db);
    storage.recordRead(groupId, "telegram", 0);
    storage.addMessage(groupId, { messageId: "m-1", memberId: sam, memberName: "sam", text: "fed cuts", at: at - 1_000, topicId: 4 });
    delivery = new ForecastDelivery(db);
  });

  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  const poster = (send: (text: string, options: { replyTo?: string; topicId?: number }) => Promise<string>): DeliveryPoster => ({
    stopped: false,
    deliver: (_groupId, text, options) => send(text, options),
  });

  it("posts once, on the source thread, and records the message ID only on success", async () => {
    delivery.enqueueVerdict(verdict(), verdictText({ ...forecast(), memberName: "sam" }, "yes"), at);
    const sent: { text: string; options: { replyTo?: string; topicId?: number } }[] = [];
    await deliverDueVerdicts(delivery, () => poster(async (text, options) => {
      sent.push({ text, options });
      return "posted-1";
    }), { warn: vi.fn() }, at);
    expect(sent).toEqual([{
      text: "receipt check — sam called yes on fed cuts rates in december; it resolved yes.", options: { replyTo: "m-1", topicId: 4 },
    }]);
    const row = db.prepare("SELECT state, sent_message_id FROM forecast_deliveries WHERE belief_id = 'belief-1'").get();
    expect(row).toEqual({ state: "sent", sent_message_id: "posted-1" });
    await deliverDueVerdicts(delivery, () => poster(async () => "posted-2"), { warn: vi.fn() }, at + 60_000);
    expect(sent).toHaveLength(1);
  });

  it("retries only a refusal that proves nothing posted, with a paced bound", async () => {
    delivery.enqueueVerdict(verdict(), "line", at);
    const send = vi.fn()
      .mockRejectedValueOnce(new ChatSendError(false))
      .mockResolvedValueOnce("posted-1");
    await deliverDueVerdicts(delivery, () => poster(send), { warn: vi.fn() }, at);
    expect(send).toHaveBeenCalledTimes(1);
    expect(delivery.dueVerdicts(at + 59_999)).toEqual([]);
    await deliverDueVerdicts(delivery, () => poster(send), { warn: vi.fn() }, at + 60_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(db.prepare("SELECT state FROM forecast_deliveries").get()).toEqual({ state: "sent" });
  });

  it("never retries an ambiguous send, even after a restart", async () => {
    delivery.enqueueVerdict(verdict(), "line", at);
    const send = vi.fn().mockRejectedValue(new ChatSendError(true));
    await deliverDueVerdicts(delivery, () => poster(send), { warn: vi.fn() }, at);
    expect(send).toHaveBeenCalledTimes(1);
    expect(delivery.dueVerdicts(at + 10 * 60_000)).toEqual([]);
    const restarted = new ForecastDelivery(db);
    await deliverDueVerdicts(restarted, () => poster(send), { warn: vi.fn() }, at + 20 * 60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT state FROM forecast_deliveries").get()).toEqual({ state: "ambiguous" });
  });

  it("treats a send a stopped process left in flight as ambiguous, not as unsent", async () => {
    delivery.enqueueVerdict(verdict(), "line", at);
    expect(delivery.claimVerdict("belief-1", at)).toBeDefined();
    const restarted = new ForecastDelivery(db);
    expect(db.prepare("SELECT state FROM forecast_deliveries").get()).toEqual({ state: "ambiguous" });
    const send = vi.fn(async () => "posted");
    await deliverDueVerdicts(restarted, () => poster(send), { warn: vi.fn() }, at);
    expect(send).not.toHaveBeenCalled();
  });

  it("stops after the bounded number of proved misses", async () => {
    delivery.enqueueVerdict(verdict(), "line", at);
    const send = vi.fn(async () => { throw new ChatSendError(false); });
    await deliverDueVerdicts(delivery, () => poster(send), { warn: vi.fn() }, at);
    await deliverDueVerdicts(delivery, () => poster(send), { warn: vi.fn() }, at + 60_000);
    await deliverDueVerdicts(delivery, () => poster(send), { warn: vi.fn() }, at + 6 * 60_000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(delivery.dueVerdicts(at + 60 * 60_000)).toEqual([]);
    expect(db.prepare("SELECT state FROM forecast_deliveries").get()).toEqual({ state: "failed" });
  });

  it("uses the frozen reply ID after the local chat message expires", async () => {
    db.prepare("DELETE FROM messages").run();
    delivery.enqueueVerdict(verdict(), "line", at);
    const send = vi.fn(async () => "posted");
    await deliverDueVerdicts(delivery, () => poster(send), { warn: vi.fn() }, at);
    expect(send).toHaveBeenCalledExactlyOnceWith("line", { replyTo: "m-1", topicId: 4 });
    expect(db.prepare("SELECT state FROM forecast_deliveries").get()).toEqual({ state: "sent" });
  });

  it("posts one daily board per group and UTC day, skipping a missed one and reporting movement", async () => {
    const period = utcPeriod(at);
    delivery.enqueueDigest(groupId, period, "receipts board\nold", ["sam"], at);
    delivery.enqueueDigest(groupId, period, "receipts board\nduplicate", ["maya"], at);
    const sent: string[] = [];
    await deliverDueDigests(delivery, period, () => poster(async (text) => {
      sent.push(text);
      return `daily-${sent.length}`;
    }), { warn: vi.fn() }, at);
    expect(sent).toEqual(["receipts board\nold"]);
    expect(delivery.previousRanks(groupId)).toEqual(new Map([["sam", 1]]));
    // A day that was never sent is dropped, never caught up.
    delivery.enqueueDigest(groupId, "2026-12-01", "receipts board\nmissed", ["sam"], at);
    await deliverDueDigests(delivery, period, () => poster(async (text) => {
      sent.push(text);
      return `daily-${sent.length}`;
    }), { warn: vi.fn() }, at);
    expect(sent).toEqual(["receipts board\nold"]);
  });
});

describe("the receipts board in a group", () => {
  it("keeps an iMessage group's leaderboard unchanged", async () => {
    const db = new DatabaseSync(":memory:");
    const wallets = new WalletStorage(db);
    const storage = new BotStorage(db);
    const identities = new ChatIdentities(db);
    const members = new ChatMembers(db, wallets, identities);
    const sent: string[] = [];
    const loop = createChatLoop({
      transport: {
        app: "imessage", cardFormat: "text", limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
        send: async (_group, text) => { sent.push(text); return `b-${sent.length}`; },
        react: async () => {}, typing: async () => {},
      },
      storage, members, identities, wallets, executor: new PaperExecutor(db), catalog: recordedCatalog(),
      readBeliefs: async () => [], readMarkets: async () => [], logger: { info: vi.fn(), warn: vi.fn() },
      publicUrl: "https://bluff.example", random: () => 0,
    });
    await loop.receive({
      kind: "message", eventId: "e", groupId, messageId: "1", handle: sam, fallbackName: "sam", text: "board",
      media: [], original: true, at: Date.now(), directed: false, directedText: "board",
    });
    await loop.flush();
    expect(sent.at(-1)).toContain("no one's on the board yet.");
    await loop.stop();
    db.close();
  });
});
