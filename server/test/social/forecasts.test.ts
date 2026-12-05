// Frozen forecasts, immutable verdicts, and walletless accuracy standings.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { readGroupState } from "../../src/bot/group-state.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import {
  computeStandings, horizonDeadline, SocialStorage,
} from "../../src/social/index.ts";
import type { FrozenForecast } from "../../src/social/index.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const cutoff = Date.parse("2026-12-16T19:00:00Z");
const locked = cutoff - 60_000;

function makeForecast(overrides: Partial<FrozenForecast> = {}): FrozenForecast {
  return {
    beliefId: "b-1",
    groupId: "-1001234567890",
    memberId: "tg-sam",
    marketId: "jup-fed-dec",
    marketTitle: "Fed cuts rates in December",
    side: "yes",
    cutoffAt: cutoff,
    ruleVersion: 1,
    lockedAt: locked,
    messageId: "101",
    ...overrides,
  };
}

describe("frozen_forecasts and belief_verdicts", () => {
  it("locks a forecast strictly pre-cutoff and preserves optional topicId", () => {
    const db = new DatabaseSync(":memory:");
    const social = new SocialStorage(db);

    const plain = makeForecast({ beliefId: "b-plain", marketId: "m-1" });
    const withTopic = makeForecast({ beliefId: "b-topic", marketId: "m-2", topicId: 42 });

    expect(social.lockForecast(plain)).toBe(true);
    expect(social.lockForecast(withTopic)).toBe(true);

    expect(social.forecast("b-plain")).toEqual(plain);
    expect("topicId" in social.forecast("b-plain")!).toBe(false);
    expect(social.forecast("b-topic")).toEqual(withTopic);
    expect(social.pendingForecasts()).toEqual([plain, withTopic]);
  });

  it("rejects late calls at or after cutoff, duplicate beliefIds, and duplicate (group, member, market) calls", () => {
    const db = new DatabaseSync(":memory:");
    const social = new SocialStorage(db);

    // Late at exact cutoff and after cutoff are rejected.
    expect(social.lockForecast(makeForecast({ beliefId: "b-exact", lockedAt: cutoff }))).toBe(false);
    expect(social.lockForecast(makeForecast({ beliefId: "b-late", lockedAt: cutoff + 1 }))).toBe(false);
    expect(social.forecast("b-exact")).toBeUndefined();

    // First valid pre-cutoff match succeeds after earlier rejected attempts.
    const first = makeForecast({ beliefId: "b-first", side: "yes", lockedAt: cutoff - 1 });
    expect(social.lockForecast(first)).toBe(true);

    // Duplicate beliefId is rejected even on a different market.
    expect(social.lockForecast(makeForecast({ beliefId: "b-first", marketId: "m-other", side: "no" }))).toBe(false);

    // Second ranked entry for the same (group, member, market) with a new beliefId and flipped side is rejected.
    expect(social.lockForecast(makeForecast({ beliefId: "b-flip", side: "no", messageId: "102" }))).toBe(false);
    expect(social.forecast("b-flip")).toBeUndefined();
    expect(social.forecast("b-first")?.side).toBe("yes");

    // Different member, different market, or different group are all allowed.
    expect(social.lockForecast(makeForecast({ beliefId: "b-other-member", memberId: "tg-maya" }))).toBe(true);
    expect(social.lockForecast(makeForecast({ beliefId: "b-other-market", marketId: "m-2" }))).toBe(true);
    expect(social.lockForecast(makeForecast({ beliefId: "b-other-group", groupId: "-1009999999999" }))).toBe(true);
  });

  it("records verdicts once only after cutoff and never mutates an existing verdict", () => {
    const db = new DatabaseSync(":memory:");
    const social = new SocialStorage(db);
    const call = makeForecast({ beliefId: "b-1", side: "yes", cutoffAt: cutoff, lockedAt: locked });
    expect(social.lockForecast(call)).toBe(true);

    // Unknown belief or pre-cutoff grading is rejected.
    expect(social.recordVerdict("missing", "yes", cutoff + 1000)).toBe(false);
    expect(social.recordVerdict("b-1", "yes", cutoff - 1)).toBe(false);
    expect(social.verdict("b-1")).toBeUndefined();
    expect(social.pendingForecasts()).toHaveLength(1);

    // First post-cutoff verdict sticks.
    expect(social.recordVerdict("b-1", "no", cutoff)).toBe(true);
    expect(social.pendingForecasts()).toEqual([]);
    const recorded = social.verdict("b-1");
    expect(recorded).toEqual({ ...call, result: "no", right: false, gradedAt: cutoff });

    // Re-grading with opposite result or later timestamp is ignored.
    expect(social.recordVerdict("b-1", "yes", cutoff + 5_000)).toBe(false);
    expect(social.verdict("b-1")).toEqual(recorded);

    // Winning verdict computes right = true.
    const winCall = makeForecast({ beliefId: "b-2", marketId: "m-2", side: "no", cutoffAt: cutoff, lockedAt: locked });
    expect(social.lockForecast(winCall)).toBe(true);
    expect(social.recordVerdict("b-2", "no", cutoff + 10)).toBe(true);
    expect(social.verdict("b-2")).toEqual({ ...winCall, result: "no", right: true, gradedAt: cutoff + 10 });

    // verdictsForGroup stays scoped to its group and ordered chronologically.
    const otherGroup = makeForecast({ beliefId: "b-other", groupId: "-1002222222222", marketId: "m-2" });
    expect(social.lockForecast(otherGroup)).toBe(true);
    expect(social.recordVerdict("b-other", "yes", cutoff + 1)).toBe(true);
    expect(social.verdictsForGroup(call.groupId).map((v) => v.beliefId)).toEqual(["b-1", "b-2"]);
  });

  it("keeps historical belief_snapshots readable without grading them as frozen forecasts", () => {
    const db = new DatabaseSync(":memory:");
    const social = new SocialStorage(db);
    const recorded = social.recordSnapshot({
      beliefId: "legacy-1",
      groupId: "g1",
      memberId: "sam",
      kind: "event",
      quote: "fed cuts",
      symbol: null,
      direction: null,
      claim: "fed cuts",
      stance: "yes",
      marketId: "jup-fed-dec",
      entryMarkMicros: null,
      horizon: "weeks",
      at: locked,
      deadlineAt: horizonDeadline(locked, "weeks"),
      called: false,
    });
    expect(recorded).toBe(true);
    expect(social.snapshotsForGroup("g1")).toHaveLength(1);
    expect(social.forecast("legacy-1")).toBeUndefined();
    expect(social.recordVerdict("legacy-1", "yes", cutoff + 1)).toBe(false);
    expect(social.verdictsForGroup("g1")).toEqual([]);
  });
});

describe("standings ranking, streaks, and GroupState integration", () => {
  it("ranks by accuracy DESC, sample size DESC, stable name/handle, ungraded last, with signed streaks", () => {
    const db = new DatabaseSync(":memory:");
    const social = new SocialStorage(db);
    const groupId = "-1001234567890";

    const add = (beliefId: string, memberId: string, marketId: string, side: "yes" | "no", result?: "yes" | "no", gradedAt?: number) => {
      expect(social.lockForecast(makeForecast({ beliefId, groupId, memberId, marketId, side }))).toBe(true);
      if (result !== undefined && gradedAt !== undefined) {
        expect(social.recordVerdict(beliefId, result, gradedAt)).toBe(true);
      }
    };

    // alice: 2/2 (100%, n=2, streak +2)
    add("a1", "u-alice", "m1", "yes", "yes", cutoff + 10);
    add("a2", "u-alice", "m2", "no", "no", cutoff + 20);
    // bob: 1/1 (100%, n=1, streak +1) -> below alice on sample size
    add("b1", "u-bob", "m1", "yes", "yes", cutoff + 15);
    // carol: 2/3 (66%, n=3, W -> L -> W, streak +1)
    add("c1", "u-carol", "m1", "yes", "yes", cutoff + 10);
    add("c2", "u-carol", "m2", "yes", "no", cutoff + 20);
    add("c3", "u-carol", "m3", "no", "no", cutoff + 30);
    // dave: 1/2 (50%, n=2, W -> L, streak -1)
    add("d1", "u-dave", "m1", "yes", "yes", cutoff + 10);
    add("d2", "u-dave", "m2", "yes", "no", cutoff + 20);
    // erin: 1/2 (50%, n=2, L -> W, streak +1) -> tied with dave, sorted by name ("dave" < "erin")
    add("e1", "u-erin", "m1", "yes", "no", cutoff + 10);
    add("e2", "u-erin", "m2", "yes", "yes", cutoff + 20);
    // frank: 0/2 (0%, n=2, L -> L, streak -2) -> still ahead of ungraded!
    add("f1", "u-frank", "m1", "yes", "no", cutoff + 10);
    add("f2", "u-frank", "m2", "yes", "no", cutoff + 20);
    // zoe & amy: pending only (ungraded -> last, sorted stably by name: amy before zoe)
    add("z1", "u-zoe", "m1", "yes");
    add("p1", "u-amy", "m1", "no");

    const members = [
      { handle: "u-zoe", name: "Zoe" },
      { handle: "u-frank", name: "Frank" },
      { handle: "u-erin", name: "Erin" },
      { handle: "u-dave", name: "Dave" },
      { handle: "u-carol", name: "Carol" },
      { handle: "u-bob", name: "Bob" },
      { handle: "u-alice", name: "Alice" },
      { handle: "u-amy", name: "Amy" },
    ];

    const standings = computeStandings({
      members,
      verdicts: social.verdictsForGroup(groupId),
      forecasts: social.forecastsForGroup(groupId),
      groupId,
    });

    expect(standings).toEqual([
      { handle: "u-alice", name: "Alice", wins: 2, losses: 0, accuracyPct: 100, streak: 2 },
      { handle: "u-bob", name: "Bob", wins: 1, losses: 0, accuracyPct: 100, streak: 1 },
      { handle: "u-carol", name: "Carol", wins: 2, losses: 1, accuracyPct: 66, streak: 1 },
      { handle: "u-dave", name: "Dave", wins: 1, losses: 1, accuracyPct: 50, streak: -1 },
      { handle: "u-erin", name: "Erin", wins: 1, losses: 1, accuracyPct: 50, streak: 1 },
      { handle: "u-frank", name: "Frank", wins: 0, losses: 2, accuracyPct: 0, streak: -2 },
      { handle: "u-amy", name: "Amy", wins: 0, losses: 0, accuracyPct: null, streak: 0 },
      { handle: "u-zoe", name: "Zoe", wins: 0, losses: 0, accuracyPct: null, streak: 0 },
    ]);
  });

  it("exposes walletless standings in GroupState and merges only established identity aliases", () => {
    const db = new DatabaseSync(":memory:");
    const wallets = new WalletStorage(db);
    const storage = new BotStorage(db);
    const identities = new ChatIdentities(db);
    const members = new ChatMembers(db, wallets, identities);
    new PaperExecutor(db);
    const social = new SocialStorage(db);
    const groupId = "-1001234567890";

    storage.recordRead(groupId, "telegram", locked);
    // Walletless member "tg-1" (no wallet, no identity alias)
    members.see(groupId, "tg-1", "sam", locked);
    // Linked member "tg-2" with established alias to phone "+15550002222"
    members.see(groupId, "tg-2", "maya", locked);
    wallets.saveMember({ handle: "+15550002222", privyUserId: "p-maya", walletId: "w-maya", address: "addr-maya" }, locked);
    wallets.setDisplayName("+15550002222", "maya", locked);
    identities.link(identities.issue("telegram", "tg-2", locked, "web"), "+15550002222", locked);
    // Legacy-only member with a snapshot (never locked a forecast): must not appear in standings.
    members.see(groupId, "tg-3", "dev", locked);
    social.recordSnapshot({
      beliefId: "snap-dev", groupId, memberId: "tg-3", kind: "event", quote: "old call", symbol: null, direction: null,
      claim: "old", stance: "yes", marketId: "m1", entryMarkMicros: null, horizon: "weeks", at: locked,
      deadlineAt: horizonDeadline(locked, "weeks"), called: false,
    });

    // Walletless sam wins 1/1; aliased maya wins 1 under tg-2 and loses 1 under phone -> merged to 1/2 (50%).
    expect(social.lockForecast(makeForecast({ beliefId: "b-sam", groupId, memberId: "tg-1", marketId: "m1", side: "yes" }))).toBe(true);
    expect(social.recordVerdict("b-sam", "yes", cutoff + 10)).toBe(true);

    expect(social.lockForecast(makeForecast({ beliefId: "b-maya-1", groupId, memberId: "tg-2", marketId: "m1", side: "yes" }))).toBe(true);
    expect(social.recordVerdict("b-maya-1", "yes", cutoff + 10)).toBe(true);
    expect(social.lockForecast(makeForecast({ beliefId: "b-maya-2", groupId, memberId: "+15550002222", marketId: "m2", side: "yes" }))).toBe(true);
    expect(social.recordVerdict("b-maya-2", "no", cutoff + 20)).toBe(true);

    const state = readGroupState({
      db, groupId, members, catalog: recordedCatalog().forTime(cutoff), now: cutoff + 30, identities, social,
    });

    expect(state.standings).toEqual([
      { handle: "tg-1", name: "sam", wins: 1, losses: 0, accuracyPct: 100, streak: 1 },
      { handle: "+15550002222", name: "maya", wins: 1, losses: 1, accuracyPct: 50, streak: -1 },
    ]);
  });
});
