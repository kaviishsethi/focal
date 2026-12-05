// Frozen calls through the tracker: the market's official result grades them once, on or after their
// cutoff even in quiet hours, and their verdict waits in the outbox for a safe send. The daily board is
// keyed by group and UTC day, never replayed, and the old roast is suppressed for a frozen call.
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { SocialStorage } from "../../src/social/index.ts";
import type { BeliefSnapshot } from "../../src/social/index.ts";
import type { MarketState } from "../../src/tracking/value.ts";
import { createTracker } from "../../src/tracking/tracker.ts";
import type { Poster } from "../../src/tracking/tracker.ts";
import type { ForecastVerdict, FrozenForecast } from "../../src/tracking/standings.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const hour = 3_600_000;
const day = 24 * hour;
const groupId = "-100";
const sam = "7";
const maya = "8";
const noon = Date.parse("2026-12-02T12:00:00Z");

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

function frozen(overrides: Partial<FrozenForecast> = {}): FrozenForecast {
  return {
    beliefId: "belief-1", groupId, memberId: sam, marketId: "M-1", marketTitle: "fed cuts rates in december",
    side: "yes", cutoffAt: noon, ruleVersion: 1, lockedAt: noon - day, messageId: "m-1", topicId: 4, ...overrides,
  };
}

function harness() {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const social = new TestSocial(db);
  storage.recordRead(groupId, "telegram", 0);
  for (const [handle, name] of [[sam, "sam"], [maya, "maya"]] as const) {
    members.see(groupId, handle, name, noon);
    members.setName("telegram", handle, name, noon);
  }
  const posts: { groupId: string; text: string; replyTo?: string; topicId?: number }[] = [];
  const poster: Poster = {
    stopped: false,
    update: async () => true,
    deliver: async (group, text, options) => {
      posts.push({ groupId: group, text, ...options });
      return `post-${posts.length}`;
    },
  };
  const states = new Map<string, MarketState>([["M-1", { kind: "resolved", result: "yes" }]]);
  const market = vi.fn(async (marketId: string) => states.get(marketId) ?? { kind: "unknown" as const });
  let clock = noon;
  const boot = () => createTracker({
    db, members, quotes: { perps: () => [], market }, posters: () => poster, logger: { warn: vi.fn() },
    social, forecasts: social, forecastScope: "telegram", now: () => clock,
  });
  let messages = 0;
  const source = (handle: string, at: number) => {
    const messageId = `m-${++messages}`;
    storage.addMessage(groupId, { messageId, memberId: handle, memberName: handle === sam ? "sam" : "maya", text: "take", at, topicId: 4 });
    return messageId;
  };
  const lock = (overrides: Partial<FrozenForecast> = {}) => {
    const at = overrides.lockedAt ?? clock;
    const call = frozen({
      beliefId: `belief-${messages + 1}`, messageId: source(overrides.memberId ?? sam, at), ...overrides,
    });
    social.lockForecast(call);
    return call;
  };
  const snapshot = (overrides: Partial<BeliefSnapshot> = {}) => social.recordSnapshot({
    beliefId: "belief-1", groupId, memberId: sam, kind: "event", quote: "fed cuts", symbol: null, direction: null,
    claim: "the fed cuts", stance: "yes", marketId: "M-1", entryMarkMicros: null, horizon: "week",
    at: noon - day, deadlineAt: noon - 1, called: false, ...overrides,
  });
  return {
    db, storage, social, posts, market, boot, lock, snapshot,
    setClock: (value: number) => { clock = value; },
    setMarket: (id: string, state: MarketState) => states.set(id, state),
  };
}

const zone = process.env.TZ;
let h: ReturnType<typeof harness>;
beforeAll(() => { process.env.TZ = "UTC"; });
afterAll(() => { process.env.TZ = zone; });
beforeEach(() => { h = harness(); });
afterEach(() => { h.db.close(); });

describe("grading a frozen call", () => {
  it("waits for the cutoff, records the official result once, and posts the verdict on its thread", async () => {
    const call = h.lock({ cutoffAt: noon + hour });
    h.setMarket("M-1", { kind: "resolved", result: "yes" });
    const tracker = h.boot();
    await tracker.tick();
    expect(h.social.verdict(call.beliefId)).toBeUndefined();
    expect(h.posts).toEqual([]);

    h.setClock(noon + hour);
    await tracker.tick();
    expect(h.social.verdict(call.beliefId)).toMatchObject({ result: "yes", gradedAt: noon + hour });
    expect(h.posts.filter(({ text }) => text.includes("you called it"))).toEqual([{
      groupId, text: "sam. you called it. fed cuts rates in december resolved YES.", replyTo: call.messageId, topicId: 4,
    }]);
    await tracker.tick();
    expect(h.social.verdictsForGroup(groupId)).toHaveLength(1);
    expect(h.posts.filter(({ text }) => text.includes("you called it"))).toHaveLength(1);
    await tracker.stop();
  });

  it("persists the grade during quiet hours, then says it when the group wakes", async () => {
    h.setClock(Date.parse("2026-12-02T23:30:00Z"));
    const call = h.lock({ cutoffAt: Date.parse("2026-12-02T23:30:00Z") });
    const tracker = h.boot();
    await tracker.tick();
    expect(h.social.verdict(call.beliefId)).toBeDefined();
    expect(h.posts).toEqual([]);

    h.setClock(Date.parse("2026-12-03T09:30:00Z"));
    await tracker.tick();
    expect(h.posts.map(({ text }) => text)).toEqual(["sam. you called it. fed cuts rates in december resolved YES."]);
    await tracker.stop();
  });

  it("suppresses the old roast for a frozen call", async () => {
    const call = h.lock();
    h.snapshot({ beliefId: call.beliefId });
    const tracker = h.boot();
    await tracker.tick();
    expect(h.social.verdict(call.beliefId)).toBeDefined();
    expect(h.social.recentRoasts(groupId, 10)).toEqual([]);
    await tracker.stop();
  });

  it("posts one daily board a UTC day, with the day's new calls, and rank movement the next day", async () => {
    const tracker = h.boot();
    const first = h.lock();
    h.lock({ memberId: maya, beliefId: "maya-0", side: "no" });
    h.snapshot({ beliefId: first.beliefId });
    await tracker.tick();
    expect(h.posts.filter(({ text }) => text.startsWith("receipts board"))).toHaveLength(1);
    await tracker.tick();
    expect(h.posts.filter(({ text }) => text.startsWith("receipts board"))).toHaveLength(1);

    // The next UTC day: maya wins twice, enough to pass sam on wins.
    h.setClock(noon + day);
    const mayaOne = h.lock({ memberId: maya, beliefId: "maya-1", lockedAt: noon + day });
    const mayaTwo = h.lock({ memberId: maya, beliefId: "maya-2", lockedAt: noon + day });
    await tracker.tick();
    const boards = h.posts.filter(({ text }) => text.startsWith("receipts board"));
    expect(boards).toHaveLength(2);
    expect(boards[1]!.text).toContain("1. maya 2-1, 66% right, won 2 (up 1)");
    expect(boards[1]!.text).toContain("2. sam 1-0, 100% right, won 1 (down 1)");
    expect(h.social.verdict(mayaOne.beliefId)).toBeDefined();
    expect(h.social.verdict(mayaTwo.beliefId)).toBeDefined();
    await tracker.stop();
  });
});
