// A group's board is public to anyone with its link, and on iMessage a member's handle is their phone number: the
// board names members by display name only, never by a handle or a hash anyone could match by hashing phone numbers.
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { Belief, EventBelief } from "../../src/basket/index.ts";
import {
  buildReceiptCard, createPublicApi, groupShareToken, publicMemberId, shortHash, telegramMessageUrl,
} from "../../src/http/public-api.ts";
import { createWebTrade } from "../../src/http/web-trade.ts";
import { horizonDeadline } from "../../src/social/index.ts";
import type { FrozenForecast } from "../../src/social/index.ts";
import { postCard, serve, stack } from "./harness.ts";

const sam = { handle: "+15555550123", name: "sam" };
const maya = { handle: "+15555550124", name: "maya" };
const jo = { handle: "+15555550125", name: "jo" };
const dev = { handle: "+15555550126", name: "dev" };

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

describe("a group's board", () => {
  it("never carries a member's phone number, or the fixed-prefix hash a sweep of phone numbers would match", async () => {
    const world = stack();
    const at = Date.now();
    for (const member of [sam, jo]) {
      world.wallets.saveMember({ handle: member.handle, privyUserId: `did:privy:${member.name}`, walletId: `wallet-${member.name}`, address: `addr-${member.name}` }, at);
      world.wallets.setSigner(member.handle, "active", at);
    }
    for (const member of [sam, jo, dev]) world.members.see("g1", member.handle, member.name, at);
    // maya's card, called by sam and faded by jo: the leaderboard and a rivalry.
    const offerId = await postCard(world, "g1", maya, "btc hits 100k this month, easy", at);
    const { storage, members, identities, wallets, executor, catalog, social, execution } = world;
    const trade = createWebTrade({ storage, members, identities, wallets, executor, catalog, social, execution });
    await trade.act(sam.handle, [sam.handle], { offerId, side: "call", amountMicros: 20_000_000n });
    await trade.act(jo.handle, [jo.handle], { offerId, side: "fade", amountMicros: 20_000_000n });
    // dev's take with nothing on it, and its receipt: all talk and the receipts.
    const take: Belief = {
      kind: "price", id: "b-dev", groupId: "g1", memberId: dev.handle, messageIds: ["m-dev"], quote: "eth rips this month",
      subject: "Ethereum", ticker: "ETH", assetClass: "crypto", direction: "up", horizon: "weeks", confidence: "medium", tell: null, at,
    };
    social.recordSnapshot({
      beliefId: take.id, groupId: "g1", memberId: dev.handle, kind: "price", quote: take.quote, symbol: "ETH", direction: "up",
      claim: null, stance: null, marketId: null, entryMarkMicros: null, horizon: "weeks", at, deadlineAt: horizonDeadline(at, "weeks"),
      called: false,
    });
    await world.receipts.stamp(take);

    const server = await serve({ publicApi: createPublicApi({ ...world.source, shareSecret: "s" }) });
    close = server.close;
    const board = await server.visitor()("GET", `/api/groups/g1/board?k=${groupShareToken("g1", "s")}`);
    expect(board.status).toBe(200);
    // Every section has someone in it, by name.
    expect(board.body.leaderboard.map(({ name }: { name: string }) => name).sort()).toEqual(["jo", "sam"]);
    expect(board.body.allTalk).toMatchObject([{ name: "dev" }]);
    expect(board.body.rivalries).toMatchObject([{ callers: [{ name: "sam" }], faders: [{ name: "jo" }] }]);
    expect(board.body.receipts).toMatchObject([{ memberName: "dev" }]);
    for (const { handle } of [sam, maya, jo, dev]) {
      expect(board.text).not.toContain(handle);
      expect(board.text).not.toContain(handle.slice(1));
      expect(board.text).not.toContain(createHash("sha256").update(`bluff:member:${handle}`).digest("hex").slice(0, 16));
    }
  });

  it("serves walletless standings, matching group-scoped HMAC memberIds, immutable verdicts, trade.paper, and supergroup t.me/c links", async () => {
    const world = stack();
    const at = Date.parse("2026-12-02T12:00:00Z");
    const cutoff = Date.parse("2026-12-16T19:00:00Z");
    const groupId = "-1001234567890";
    const otherGroupId = "-1009876543210";
    const shareSecret = "secret-key";

    // Telegram supergroup: sam is walletless, maya has an established alias to her phone handle.
    world.storage.recordRead(groupId, "telegram", at);
    world.storage.recordRead(otherGroupId, "telegram", at);
    world.members.see(groupId, "tg-1001", "sam", at);
    world.members.see(groupId, "tg-1002", "maya", at);
    world.members.see(otherGroupId, "tg-1001", "sam", at);
    world.wallets.saveMember({ handle: maya.handle, privyUserId: "did:privy:maya", walletId: "w-maya", address: "addr-maya" }, at);
    world.wallets.setDisplayName(maya.handle, "maya", at);
    world.identities.link(world.identities.issue("telegram", "tg-1002", at, "web"), maya.handle, at);

    const makeBelief = (id: string, g: string, memberId: string, msgId: string, quote: string): EventBelief => ({
      kind: "event", id, groupId: g, memberId, messageIds: [msgId], quote, claim: quote, stance: "yes",
      topics: ["fed"], horizon: "weeks", confidence: "high", tell: null, at,
    });

    const samBelief = makeBelief("b-sam-1", groupId, "tg-1001", "55", "fed cuts in dec");
    const mayaBelief = makeBelief("b-maya-1", groupId, "tg-1002", "88", "cpi prints hot");
    const samOtherGroup = makeBelief("b-sam-other", otherGroupId, "tg-1001", "99", "fed cuts in dec");

    const samForecast: FrozenForecast = {
      beliefId: samBelief.id, groupId, memberId: "tg-1001", marketId: "jup-fed-dec",
      marketTitle: "Fed cuts rates in December", side: "yes", cutoffAt: cutoff, ruleVersion: 1,
      lockedAt: at, messageId: "55",
    };
    const mayaForecast: FrozenForecast = {
      beliefId: mayaBelief.id, groupId, memberId: "tg-1002", marketId: "jup-cpi-nov",
      marketTitle: "November CPI above 2.8%?", side: "yes", cutoffAt: cutoff, ruleVersion: 1,
      lockedAt: at + 1_000, messageId: "88", topicId: 12,
    };
    const otherForecast: FrozenForecast = {
      beliefId: samOtherGroup.id, groupId: otherGroupId, memberId: "tg-1001", marketId: "jup-fed-dec",
      marketTitle: "Fed cuts rates in December", side: "yes", cutoffAt: cutoff, ruleVersion: 1,
      lockedAt: at, messageId: "99",
    };

    expect(world.social.lockForecast(samForecast)).toBe(true);
    expect(world.social.lockForecast(mayaForecast)).toBe(true);
    expect(world.social.lockForecast(otherForecast)).toBe(true);
    // Grade sam's call right; leave maya's pending.
    expect(world.social.recordVerdict(samBelief.id, "yes", cutoff + 1_000)).toBe(true);

    const samReceipt = await world.receipts.stamp(samBelief, samForecast);
    const mayaReceipt = await world.receipts.stamp(mayaBelief, mayaForecast);
    await world.receipts.stamp(samOtherGroup, otherForecast);

    const server = await serve({ publicApi: createPublicApi({ ...world.source, shareSecret }) });
    close = server.close;
    const visit = server.visitor();

    // Keyed real group access stays enforced.
    expect((await visit("GET", `/api/groups/${groupId}/board`)).status).toBe(404);
    expect((await visit("GET", `/api/groups/${groupId}/board?k=wrongkey00000000`)).status).toBe(404);

    const key = groupShareToken(groupId, shareSecret);
    const board = await visit("GET", `/api/groups/${groupId}/board?k=${key}`);
    expect(board.status).toBe(200);

    const expectedSamId = publicMemberId(groupId, "tg-1001", shareSecret);
    const expectedMayaId = publicMemberId(groupId, "tg-1002", shareSecret);
    expect(board.body.standings).toEqual([
      { memberId: expectedSamId, name: "sam", wins: 1, losses: 0, accuracyPct: 100, streak: 1 },
      { memberId: expectedMayaId, name: "maya", wins: 0, losses: 0, accuracyPct: null, streak: 0 },
    ]);
    // Board CTA links to the newest actual original supergroup message (maya's topic message).
    expect(board.body.telegramUrl).toBe("https://t.me/c/1234567890/12/88");

    const expectedSamVerdict = {
      status: "right",
      marketId: "jup-fed-dec",
      title: "Fed cuts rates in December",
      side: "yes",
      cutoffAt: cutoff,
      ruleVersion: 1,
      result: "yes",
      gradedAt: cutoff + 1_000,
    };
    const expectedMayaVerdict = {
      status: "pending",
      marketId: "jup-cpi-nov",
      title: "November CPI above 2.8%?",
      side: "yes",
      cutoffAt: cutoff,
      ruleVersion: 1,
    };

    // Board receipts carry matching opaque memberIds and identical verdict shapes.
    const byBelief = new Map(board.body.receipts.map((r: { beliefId: string }) => [r.beliefId, r]));
    expect(byBelief.get(samBelief.id)).toMatchObject({ memberId: expectedSamId, memberName: "sam", verdict: expectedSamVerdict });
    expect(byBelief.get(mayaBelief.id)).toMatchObject({ memberId: expectedMayaId, memberName: "maya", verdict: expectedMayaVerdict });

    // Single receipt responses match board memberId, verdict, canonical v3 payload, telegramUrl, and trade.paper.
    const samPage = await visit("GET", `/api/receipts/${shortHash(samReceipt)}`);
    expect(samPage.status).toBe(200);
    expect(samPage.body).toMatchObject({
      memberId: expectedSamId,
      memberName: "sam",
      hashValid: true,
      verdict: expectedSamVerdict,
      telegramUrl: "https://t.me/c/1234567890/55",
      trade: { status: "all_talk", paper: false },
    });
    expect(JSON.parse(samPage.body.canonicalPayloadJson)).toMatchObject({
      version: 3,
      forecast: { marketId: "jup-fed-dec", side: "yes", cutoffAt: cutoff, ruleVersion: 1 },
    });

    const mayaPage = await visit("GET", `/api/receipts/${shortHash(mayaReceipt)}`);
    expect(mayaPage.status).toBe(200);
    expect(mayaPage.body).toMatchObject({
      memberId: expectedMayaId,
      memberName: "maya",
      verdict: expectedMayaVerdict,
      telegramUrl: "https://t.me/c/1234567890/12/88",
    });

    // ReceiptCardData carries the exact same verdict shape without mutating cards module.
    expect(buildReceiptCard({ ...world.source, shareSecret }, shortHash(samReceipt))?.verdict).toEqual(expectedSamVerdict);
    expect(buildReceiptCard({ ...world.source, shareSecret }, shortHash(mayaReceipt))?.verdict).toEqual(expectedMayaVerdict);

    // Same member in another group gets a different group-scoped opaque HMAC ID.
    const otherBoard = await visit("GET", `/api/groups/${otherGroupId}/board?k=${groupShareToken(otherGroupId, shareSecret)}`);
    expect(otherBoard.status).toBe(200);
    expect(otherBoard.body.standings[0].memberId).not.toBe(expectedSamId);

    // A busy group can push Sam's receipt off its recent board. His profile still loads it.
    for (let index = 0; index < 51; index += 1) {
      await world.receipts.stamp(makeBelief(`busy-${index}`, groupId, "tg-1002", String(index + 100), "another take"));
    }
    const latestBoard = await visit("GET", `/api/groups/${groupId}/board?k=${key}`);
    expect(latestBoard.body.receipts.some((item: { memberId: string }) => item.memberId === expectedSamId)).toBe(false);
    const profilePath = `/api/groups/${groupId}/board?member=${expectedSamId}`;
    expect((await visit("GET", profilePath)).status).toBe(404);
    expect((await visit("GET", `${profilePath}&k=${key}`)).body.receipts.map((item: { beliefId: string }) => item.beliefId))
      .toEqual([samBelief.id]);

    // Neither raw handles, phones, nor unsalted hashes leak in board or receipt JSON.
    for (const payload of [board.text, samPage.text, mayaPage.text]) {
      for (const secret of [maya.handle, maya.handle.slice(1), "tg-1001", "tg-1002"]) {
        expect(payload).not.toContain(secret);
      }
      expect(payload).not.toContain(createHash("sha256").update(`bluff:member:${maya.handle}`).digest("hex").slice(0, 16));
      expect(payload).not.toContain(createHash("sha256").update("bluff:member:tg-1001").digest("hex").slice(0, 16));
    }
  });

  it("emits t.me/c deep links only for valid Telegram supergroups with actual numeric message IDs", () => {
    expect(telegramMessageUrl("telegram", "-1001234567890", "42")).toBe("https://t.me/c/1234567890/42");
    expect(telegramMessageUrl("telegram", "-1001234567890", "42", 7)).toBe("https://t.me/c/1234567890/7/42");
    expect(telegramMessageUrl("telegram", "-1000000012345", "42")).toBe("https://t.me/c/12345/42");
    // Basic group, short -100 ID, zero channel ID, private chat, iMessage, non-numeric or missing messageId -> undefined.
    expect(telegramMessageUrl("telegram", "-123456789", "42")).toBeUndefined();
    expect(telegramMessageUrl("telegram", "-100123", "42")).toBeUndefined();
    expect(telegramMessageUrl("telegram", "-1000000000000", "42")).toBeUndefined();
    expect(telegramMessageUrl("telegram", "1234567890", "42")).toBeUndefined();
    expect(telegramMessageUrl("imessage", "-1001234567890", "42")).toBeUndefined();
    expect(telegramMessageUrl(undefined, "-1001234567890", "42")).toBeUndefined();
    expect(telegramMessageUrl("telegram", "-1001234567890", "msg-42")).toBeUndefined();
    expect(telegramMessageUrl("telegram", "-1001234567890", "")).toBeUndefined();
    expect(telegramMessageUrl("telegram", "-1001234567890", undefined)).toBeUndefined();
  });
});
