// /api/dashboard: the demo account in the visitor's own /demo session (in sync with its chat both ways), and a
// signed-in member's summary, call and fold through the chat's own guards.
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardApi } from "../../src/http/dashboard-api.ts";
import { createDemoSessionPool } from "../../src/http/demo-sandbox.ts";
import { createPublicApi } from "../../src/http/public-api.ts";
import { createWebTrade } from "../../src/http/web-trade.ts";
import type { Identity } from "../../src/wallets/privy.ts";
import { postCard, serve, stack } from "./harness.ts";
import type { Stack } from "./harness.ts";

const sam = { handle: "+14155552671", name: "sam" };
const maya = { handle: "+14155550002", name: "maya" };
const outsider = { handle: "+14155550009", name: "zed" };
const tokens: Record<string, Identity> = Object.fromEntries([sam, maya, outsider].map(({ handle, name }) => [
  `token-${name}`, { privyUserId: `did:privy:${name}`, handle, wallet: { id: `wallet-${name}`, address: `addr-${name}` } },
]));
const bearer = (name: string) => ({ authorization: `Bearer token-${name}` });

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

function api(world: Stack, demo = createDemoSessionPool()) {
  cleanups.push(() => demo.stop());
  const { storage, members, identities, wallets, executor, catalog, social, execution } = world;
  return {
    demo,
    publicApi: createPublicApi({ ...world.source, demo, shareSecret: "s" }),
    dashboardApi: createDashboardApi({
      source: { ...world.source, storage, calls: members },
      trade: createWebTrade({ storage, members, identities, wallets, executor, catalog, social, execution }),
      wallets, identities, privy: null, live: false, demo,
      identify: async (token) => tokens[token] ?? null,
      balance: async () => 100_000_000n,
    }),
  };
}

async function open(world: Stack) {
  const server = await serve(api(world));
  cleanups.push(server.close);
  return server;
}

describe("the demo dashboard", () => {
  it("is the visitor's own /demo chat: a call here shows in the chat, and a fold settles it", async () => {
    const visitor = (await open(stack())).visitor();
    const first = await visitor("GET", "/api/dashboard/demo/summary");
    expect(first.status).toBe(200);
    expect(first.headers.get("set-cookie")).toMatch(/bluff_demo_sid=/);
    const summary = first.body;
    expect(summary).toMatchObject({ mode: "demo", member: { displayName: "sam" } });
    const [card] = summary.openCards;

    const called = await visitor("POST", "/api/dashboard/demo/action", { offerId: card.offerId, side: "call", amountUsd: 20 });
    expect(called.status).toBe(200);
    expect(called.body.summary.positions).toHaveLength(summary.positions.length + 1);
    expect(called.body.summary.openCards.some((offer: { offerId: string }) => offer.offerId === card.offerId)).toBe(false);
    expect(called.body.message).toMatch(/\S/);
    const chat = (await visitor("GET", "/api/demo/state")).body;
    expect(chat.messages.some(({ senderId, text, replyTo }: { senderId: string; text: string; replyTo?: string }) =>
      senderId === "sam" && text === "call 20" && replyTo === chat.messages.find(({ offerId }: { offerId?: string }) => offerId === card.offerId)?.id)).toBe(true);

    const again = await visitor("POST", "/api/dashboard/demo/action", { offerId: card.offerId, side: "fade", amountUsd: 20 });
    expect(again.status).toBe(409);

    const folded = await visitor("POST", "/api/dashboard/demo/fold", { positionId: called.body.positionId, confirm: true });
    expect(folded.status).toBe(200);
    expect(folded.body.summary.metrics.openCount).toBe(called.body.summary.metrics.openCount - 1);
    expect(folded.body.summary.metrics.closedCount).toBe(called.body.summary.metrics.closedCount + 1);
    expect(folded.body.summary.metrics.realizedPnlUsd).toBeCloseTo(summary.metrics.realizedPnlUsd + folded.body.realizedPnlUsd, 2);
    expect(folded.body.summary.settled[0]).toMatchObject({ outcome: "closed", side: "call" });
    expect((await visitor("POST", "/api/dashboard/demo/fold", { positionId: called.body.positionId, confirm: true })).status).toBe(404);
  });

  it("shows a call made in the chat", async () => {
    const visitor = (await open(stack())).visitor();
    const { openCards, positions } = (await visitor("GET", "/api/dashboard/demo/summary")).body;
    const state = (await visitor("GET", "/api/demo/state")).body;
    const cardMessage = state.messages.find(({ offerId }: { offerId?: string }) => offerId === openCards[0].offerId);
    await visitor("POST", "/api/demo/message", { memberId: "sam", text: "fade 15", replyTo: cardMessage.id });
    const after = (await visitor("GET", "/api/dashboard/demo/summary")).body;
    expect(after.positions).toHaveLength(positions.length + 1);
    expect(after.positions.some(({ side, cardOfferId }: { side: string; cardOfferId: string }) => side === "fade" && cardOfferId === openCards[0].offerId)).toBe(true);
  });

  it("refuses a bad body and an unknown route", async () => {
    const visitor = (await open(stack())).visitor();
    for (const body of [{ offerId: "x", side: "call", amountUsd: 0 }, { offerId: "x", side: "hold", amountUsd: 5 }, { offerId: "x", side: "call", amountUsd: 1.234 }]) {
      expect((await visitor("POST", "/api/dashboard/demo/action", body)).status).toBe(400);
    }
    expect((await visitor("POST", "/api/dashboard/demo/fold", { positionId: "1" })).status).toBe(400);
    expect((await visitor("GET", "/api/dashboard/demo/nope")).status).toBe(404);
  });
});

describe("the signed-in dashboard", () => {
  async function group() {
    const world = stack();
    const at = Date.now();
    for (const member of [sam, maya]) {
      world.wallets.saveMember({ handle: member.handle, privyUserId: `did:privy:${member.name}`, walletId: `wallet-${member.name}`, address: `addr-${member.name}` }, at);
      world.wallets.setSigner(member.handle, "active", at);
    }
    world.wallets.saveMember({ handle: outsider.handle, privyUserId: "did:privy:zed", walletId: "wallet-zed", address: "addr-zed" }, at);
    world.wallets.setSigner(outsider.handle, "active", at);
    world.members.see("g1", sam.handle, sam.name, at);
    const offerId = await postCard(world, "g1", maya, "btc hits 100k this month, easy", at);
    return { world, offerId, visitor: (await open(world)).visitor() };
  }

  it("needs a token", async () => {
    const { visitor } = await group();
    expect((await visitor("GET", "/api/dashboard/summary")).status).toBe(401);
    expect((await visitor("GET", "/api/dashboard/summary", undefined, bearer("nobody"))).status).toBe(401);
    expect((await visitor("POST", "/api/dashboard/action", { offerId: "x", side: "call", amountUsd: 5 })).status).toBe(401);
  });

  it("shows the member's groups, calls a card through the chat's guards and folds it", async () => {
    const { offerId, visitor } = await group();
    const summary = (await visitor("GET", "/api/dashboard/summary", undefined, bearer("sam"))).body;
    expect(summary).toMatchObject({ mode: "paper", member: { displayName: "sam", balanceUsd: 100, signer: "active" }, positions: [] });
    expect(summary.openCards).toMatchObject([{ offerId, authorName: "maya", quote: "btc hits 100k this month, easy" }]);

    expect((await visitor("POST", "/api/dashboard/action", { offerId, side: "call", amountUsd: 0.5 }, bearer("sam"))).status).toBe(409);
    const called = await visitor("POST", "/api/dashboard/action", { offerId, side: "call", amountUsd: 20 }, bearer("sam"));
    expect(called.status).toBe(200);
    expect(called.body.summary.positions).toMatchObject([{ id: called.body.positionId, cardOfferId: offerId, side: "call" }]);
    // The amount called is the cap: what the legs spent, never more.
    expect(called.body.summary.positions[0].amountUsd).toBeGreaterThan(0);
    expect(called.body.summary.positions[0].amountUsd).toBeLessThanOrEqual(20);
    expect(called.body.summary.openCards).toEqual([]);
    const twice = await visitor("POST", "/api/dashboard/action", { offerId, side: "fade", amountUsd: 20 }, bearer("sam"));
    expect([twice.status, twice.body.error]).toEqual([409, "you're already in."]);

    const folded = await visitor("POST", "/api/dashboard/fold", { positionId: called.body.positionId, confirm: true }, bearer("sam"));
    expect(folded.status).toBe(200);
    expect(folded.body.summary.positions).toEqual([]);
    expect(folded.body.summary.settled).toMatchObject([{ outcome: "closed", side: "call" }]);
  });

  it("lets a member fade a friend's card", async () => {
    const { offerId, visitor } = await group();
    const faded = await visitor("POST", "/api/dashboard/action", { offerId, side: "fade", amountUsd: 10 }, bearer("sam"));
    expect(faded.status).toBe(200);
    expect(faded.body.summary.positions).toMatchObject([{ side: "fade" }]);
  });

  it("refuses a card in a chat the member isn't in, and one that doesn't exist", async () => {
    const { offerId, visitor } = await group();
    expect((await visitor("POST", "/api/dashboard/action", { offerId, side: "call", amountUsd: 20 }, bearer("zed"))).status).toBe(403);
    expect((await visitor("POST", "/api/dashboard/action", { offerId: "nope", side: "call", amountUsd: 20 }, bearer("sam"))).status).toBe(404);
    expect((await visitor("POST", "/api/dashboard/fold", { positionId: "999", confirm: true }, bearer("sam"))).status).toBe(404);
  });

  it("says 503 when sign-in isn't set up", async () => {
    const world = stack();
    const demo = createDemoSessionPool();
    cleanups.push(() => demo.stop());
    const { storage, members, identities, wallets, executor, catalog } = world;
    const server = await serve({
      dashboardApi: createDashboardApi({
        source: { ...world.source, storage, calls: members }, trade: createWebTrade({ storage, members, identities, wallets, executor, catalog }),
        wallets, identities, privy: null, live: false, demo,
      }),
    });
    cleanups.push(server.close);
    expect((await server.visitor()("GET", "/api/dashboard/summary", undefined, bearer("sam"))).status).toBe(503);
  });
});
