// /api/dashboard: a signed-in member's summary, call and fold through the chat's own guards.
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardApi } from "../../src/http/dashboard-api.ts";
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

function api(world: Stack) {
  const { storage, members, identities, wallets, executor, catalog, social, execution } = world;
  return {
    publicApi: createPublicApi({ ...world.source, shareSecret: "s" }),
    dashboardApi: createDashboardApi({
      source: { ...world.source, storage, calls: members },
      trade: createWebTrade({ storage, members, identities, wallets, executor, catalog, social, execution }),
      wallets, identities, privy: null, live: false,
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
    const { storage, members, identities, wallets, executor, catalog } = world;
    const server = await serve({
      dashboardApi: createDashboardApi({
        source: { ...world.source, storage, calls: members }, trade: createWebTrade({ storage, members, identities, wallets, executor, catalog }),
        wallets, identities, privy: null, live: false,
      }),
    });
    cleanups.push(server.close);
    expect((await server.visitor()("GET", "/api/dashboard/summary", undefined, bearer("sam"))).status).toBe(503);
  });
});
