// A group's board is public to anyone with its link, and on iMessage a member's handle is their phone number: the
// board names members by display name only, never by a handle or a hash anyone could match by hashing phone numbers.
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { Belief } from "../../src/basket/index.ts";
import { createPublicApi, groupShareToken } from "../../src/http/public-api.ts";
import { createWebTrade } from "../../src/http/web-trade.ts";
import { horizonDeadline } from "../../src/social/index.ts";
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
});
