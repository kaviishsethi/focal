// Public pages never carry a member's phone number, or anything a sweep of phone numbers could match. Members whose names
// read the same are told apart by number ("sam", "sam 2") on every page and card, never by their handles' last four
// digits, and each keeps their label everywhere. An old (v1) receipt, whose member hash has only a fixed prefix, is never
// served: its other fields and its commitment are all a sweep needs.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderBoardCardSvg, renderReceiptCardSvg, renderRivalryCardSvg } from "../../src/cards/index.ts";
import { createPageMeta } from "../../src/http/og.ts";
import {
  buildBoardCard, buildReceiptCard, buildRivalryCard, createPublicApi, groupShareToken, publicNames, shortHash,
} from "../../src/http/public-api.ts";
import { createWebTrade } from "../../src/http/web-trade.ts";
import { canonicalPayload, commitmentHash, formatMemo } from "../../src/receipts/index.ts";
import { postCard, serve, stack } from "./harness.ts";
import type { Stack } from "./harness.ts";

// The sam who goes on the record first has the higher number, so an order read off the handles gets them backwards.
const sam = { handle: "+15555550199", name: "sam" };
const otherSam = { handle: "+15555550123", name: "sam" };
const boardKey = groupShareToken("g1", "s");
const shell = "<!doctype html><html><head><title>bluff</title></head><body></body></html>";
const tag = (html: string, key: string) => new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)" />`).exec(html)?.[1];
const title = (html: string) => /<title>([^<]*)<\/title>/.exec(html)?.[1];

let cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

/**
 * Both sams set up under the name sam. sam's take goes on the record first, then the other sam's; sam calls their own
 * card and the other sam fades it, so both are on the leaderboard and in its rivalry.
 */
async function twoSams(world: Stack) {
  const at = Date.now();
  for (const member of [sam, otherSam]) {
    const { handle } = member;
    world.wallets.saveMember({ handle, privyUserId: `did:privy:${handle}`, walletId: `wallet-${handle}`, address: `addr-${handle}` }, at);
    world.wallets.setSigner(handle, "active", at);
    world.wallets.setDisplayName(handle, member.name, at);
  }
  const card = await postCard(world, "g1", sam, "btc hits 100k this month, easy", at);
  const other = await postCard(world, "g1", otherSam, "sol mooning to 300", at + 1);
  const { storage, members, identities, wallets, executor, catalog, social, execution } = world;
  const trade = createWebTrade({ storage, members, identities, wallets, executor, catalog, social, execution });
  await trade.act(sam.handle, [sam.handle], { offerId: card, side: "call", amountMicros: 20_000_000n });
  await trade.act(otherSam.handle, [otherSam.handle], { offerId: card, side: "fade", amountMicros: 20_000_000n });
  return { card, other, beliefOf: (offerId: string) => storage.basket(offerId)!.belief };
}

/** The public API and the web app's index.html with its link previews, on one server. */
async function open(world: Stack) {
  const root = mkdtempSync(join(tmpdir(), "bluff-privacy-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "index.html"), shell);
  const server = await serve({
    webRoot: root, publicApi: createPublicApi({ ...world.source, shareSecret: "s" }), pageMeta: createPageMeta({ source: world.source }),
  });
  cleanups.push(server.close);
  return server.visitor();
}

/** A card's words, without its markup. */
const svgText = (svg: string) => svg.replace(/<[^>]*>/g, " ");

/** Neither sam's handle, nor its last four digits, anywhere in it, once hashes, IDs and timestamps are left out. */
function expectNoHandle(text: string) {
  for (const { handle } of [sam, otherSam]) {
    expect(text).not.toContain(handle);
    expect(text).not.toContain(handle.slice(1));
  }
  const words = text.replace(/[0-9a-f]{6}\.\.\.[0-9a-f]{4}/g, "").replace(/[0-9a-f]{12,}/g, "").replace(/\d{10,}/g, "");
  expect(words).not.toMatch(/0123|0199/);
}

describe("two members named sam", () => {
  it("are sam and sam 2 on the board, their receipts, every card and the link preview, and never their digits", async () => {
    const world = stack();
    const { card, other, beliefOf } = await twoSams(world);
    const receipts = await Promise.all([card, other].map((offerId) => world.receipts.stamp(beliefOf(offerId))));
    const get = await open(world);

    const board = await get("GET", `/api/groups/g1/board?k=${boardKey}`);
    expect(board.status).toBe(200);
    expect(board.body.leaderboard.map(({ name }: { name: string }) => name).sort()).toEqual(["sam", "sam 2"]);
    expect(board.body.rivalries).toMatchObject([{ callers: [{ name: "sam" }], faders: [{ name: "sam 2" }] }]);
    expect(Object.fromEntries(board.body.receipts.map(({ quote, memberName }: { quote: string; memberName: string }) => [quote, memberName])))
      .toEqual({ "btc hits 100k this month, easy": "sam", "sol mooning to 300": "sam 2" });

    const ids = receipts.map(shortHash);
    const pages = await Promise.all(ids.map((id) => get("GET", `/api/receipts/${id}`)));
    expect(pages.map(({ status, body }) => [status, body.memberName])).toEqual([[200, "sam"], [200, "sam 2"]]);
    const previews = await Promise.all(ids.map((id) => get("GET", `/r/${id}`)));
    expect(previews.map(({ text }) => title(text))).toEqual(["sam said “btc hits 100k this month, easy”", "sam 2 said “sol mooning to 300”"]);

    const receiptCards = ids.map((id) => buildReceiptCard(world.source, id)!);
    const boardCard = buildBoardCard(world.source, "g1")!;
    const rivalryCard = buildRivalryCard(world.source, card)!;
    expect(receiptCards.map(({ memberName }) => memberName)).toEqual(["sam", "sam 2"]);
    expect(boardCard.topCallers.map(({ name }) => name).sort()).toEqual(["sam", "sam 2"]);
    expect([rivalryCard.callers, rivalryCard.faders].map((side) => side.map(({ name }) => name))).toEqual([["sam"], ["sam 2"]]);
    const cards = [...receiptCards.map(renderReceiptCardSvg), renderBoardCardSvg(boardCard), renderRivalryCardSvg(rivalryCard)].map(svgText);
    expect(cards.map((text) => text.includes("sam 2"))).toEqual([false, true, true, true]);
    for (const path of [`/api/receipts/${ids[1]}/card.png`, `/api/groups/g1/card.png?k=${boardKey}`, `/api/rivalries/${card}/card.png`]) {
      expect((await get("GET", path)).status).toBe(200);
    }

    for (const text of [board.text, ...pages.map((page) => page.text), ...previews.map((page) => page.text), ...cards]) expectNoHandle(text);
    expectNoHandle(JSON.stringify([receiptCards, boardCard, rivalryCard]));

    // The other sam speaking again and sam leaving the group change nobody's label: the order is the record's.
    world.members.see("g1", otherSam.handle, otherSam.name, Date.now());
    world.members.leave("g1", sam.handle);
    const again = await get("GET", `/api/groups/g1/board?k=${boardKey}`);
    expect(again.body.rivalries).toMatchObject([{ callers: [{ name: "sam" }], faders: [{ name: "sam 2" }] }]);
    expect((await Promise.all(ids.map((id) => get("GET", `/api/receipts/${id}`)))).map(({ body }) => body.memberName)).toEqual(["sam", "sam 2"]);
  });

  it("skip a number another member's name already has, and number members known only by their digits as member", () => {
    const world = stack();
    const at = Date.now();
    // Nobody here is on the record yet, so they're numbered in the order focal first saw them.
    const members: [string, string | null][] = [
      ["+15555550105", "sam"], ["+15555550104", "sam 2"], ["+15555550103", "sam"], ["+15555550102", null], ["+15555550101", null],
    ];
    members.forEach(([handle, called], index) => {
      world.members.see("g2", handle, `…${handle.slice(-4)}`, at + index);
      if (called) world.members.setName("imessage", handle, called, at);
    });
    const name = publicNames(world.source, { app: "imessage", groupId: "g2" });
    expect(members.map(([handle]) => name(handle))).toEqual(["sam", "sam 2", "sam 3", "member", "member 2"]);
  });
});

describe("an old (v1) receipt", () => {
  it("is never served: a 404 for itself and its card, the home preview for its page, and left off the board and rivalry card", async () => {
    const world = stack();
    const { card, other, beliefOf } = await twoSams(world);
    // sam's take kept as a v1 receipt, stamped on-chain; the other sam's kept as every new receipt is, v2.
    const belief = beliefOf(card);
    const payload = canonicalPayload(belief, null);
    const hash = commitmentHash(payload);
    world.receipts.storage.record({ belief, payload, salt: null, commitmentHash: hash, memoText: formatMemo(payload, hash), at: Date.now() });
    const signature = "5".repeat(88);
    world.receipts.storage.markStamped(belief.id, {
      signature, signerAddress: "signer", explorerUrl: `https://explorer.solana.com/tx/${signature}`, at: Date.now(),
    });
    const v2 = await world.receipts.stamp(beliefOf(other));
    const get = await open(world);

    const v1 = hash.slice(0, 12);
    for (const id of [v1, hash, belief.id]) {
      expect((await get("GET", `/api/receipts/${id}`)).status).toBe(404);
      expect((await get("GET", `/api/receipts/${id}/card.png`)).status).toBe(404);
    }
    // Its page unfurls as an unknown receipt's does: the home preview, nobody named.
    const [page, unknown] = await Promise.all([get("GET", `/r/${v1}`), get("GET", "/r/nope")]);
    expect([title(page.text), tag(page.text, "og:image")]).toEqual([title(unknown.text), tag(unknown.text, "og:image")]);
    expect(tag(page.text, "og:image")).toBe("/og-cover.png");

    const board = await get("GET", `/api/groups/g1/board?k=${boardKey}`);
    expect(board.body.receipts.map((receipt: { shortHash: string }) => receipt.shortHash)).toEqual([shortHash(v2)]);
    for (const secret of [v1, signature]) expect(board.text).not.toContain(secret);
    const rivalry = buildRivalryCard(world.source, card)!;
    expect([rivalry.receiptHash, rivalry.onChainSignature]).toEqual([null, null]);
    expect((await get("GET", `/api/rivalries/${card}/card.png`)).status).toBe(200);

    // The v2 receipt beside it is served, and focal itself still keeps and checks the v1 one.
    expect((await get("GET", `/api/receipts/${shortHash(v2)}`)).body.memberName).toBe("sam 2");
    expect(title((await get("GET", `/r/${shortHash(v2)}`)).text)).toBe("sam 2 said “sol mooning to 300”");
    expect(await world.receipts.verify(v1)).toMatchObject({ found: true, commitment: true, receipt: { payload: { version: 1 } } });
  });

  it("serves v3 forecast receipts publicly with anchored terms and no raw handle, digits, or message ID, while keeping v1 blocked", async () => {
    const world = stack();
    const { card, other, beliefOf } = await twoSams(world);
    const v1Belief = beliefOf(card);
    const v1Payload = canonicalPayload(v1Belief, null);
    const v1Hash = commitmentHash(v1Payload);
    world.receipts.storage.record({
      belief: v1Belief, payload: v1Payload, salt: null, commitmentHash: v1Hash, memoText: formatMemo(v1Payload, v1Hash), at: Date.now(),
    });

    const v3Belief = beliefOf(other);
    const cutoffAt = v3Belief.at + 86_400_000;
    const forecast = {
      beliefId: v3Belief.id,
      groupId: v3Belief.groupId,
      memberId: v3Belief.memberId,
      marketId: "jup-sol-300",
      marketTitle: "Solana hits $300 in December",
      side: "yes" as const,
      cutoffAt,
      ruleVersion: 1 as const,
      lockedAt: v3Belief.at,
      messageId: "998877",
      topicId: 33,
    };
    expect(world.social.lockForecast(forecast)).toBe(true);
    const v3 = await world.receipts.stamp(v3Belief, forecast);
    expect(v3.payload.version).toBe(3);

    const get = await open(world);
    // v1 stays 404 everywhere.
    expect((await get("GET", `/api/receipts/${v1Hash.slice(0, 12)}`)).status).toBe(404);
    expect((await get("GET", `/api/receipts/${v1Hash.slice(0, 12)}/card.png`)).status).toBe(404);

    // v3 is served on receipt, card.png, and board, with non-null canonicalPayloadJson and no leaks.
    const page = await get("GET", `/api/receipts/${shortHash(v3)}`);
    expect(page.status).toBe(200);
    expect(page.body.memberName).toBe("sam 2");
    expect(page.body.hashValid).toBe(true);
    expect(page.body.canonicalPayloadJson).not.toBeNull();
    expect(page.body.verdict).toEqual({
      status: "pending",
      marketId: "jup-sol-300",
      title: "Solana hits $300 in December",
      side: "yes",
      cutoffAt,
      ruleVersion: 1,
    });
    expect(page.body.canonicalPayloadJson).not.toContain("998877");
    expect(page.body.canonicalPayloadJson).not.toContain("topicId");
    expect(page.body.telegramUrl).toBeUndefined();
    expect((await get("GET", `/api/receipts/${shortHash(v3)}/card.png`)).status).toBe(200);

    const board = await get("GET", `/api/groups/g1/board?k=${boardKey}`);
    expect(board.status).toBe(200);
    expect(board.body.receipts.map((r: { shortHash: string }) => r.shortHash)).toEqual([shortHash(v3)]);
    expect(board.body.standings).toHaveLength(1);
    expect(board.body.standings[0].memberId).toBe(board.body.receipts[0].memberId);
    expect(board.body.standings[0].memberId).toBe(page.body.memberId);
    expectNoHandle(page.text);
    expectNoHandle(board.text);
  });
});
