// /api/dashboard: a signed-in member's summary, call, fold and manual buy through the chat's own guards.
import { afterEach, describe, expect, it } from "vitest";
import { isOpenEvent, quoteClaim } from "../../src/basket/event.ts";
import type { CatalogProvider } from "../../src/bot/catalog.ts";
import { createDashboardApi } from "../../src/http/dashboard-api.ts";
import { createPublicApi, groupShareToken } from "../../src/http/public-api.ts";
import { createWebTrade } from "../../src/http/web-trade.ts";
import { SPOT_TOKENS } from "../../src/venues/spot.ts";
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

function api(world: Stack, catalog: CatalogProvider = world.catalog) {
  const { storage, members, identities, wallets, executor, social, execution } = world;
  return {
    publicApi: createPublicApi({ ...world.source, catalog, shareSecret: "s" }),
    dashboardApi: createDashboardApi({
      source: { ...world.source, catalog, storage, calls: members },
      trade: createWebTrade({ storage, members, identities, wallets, executor, catalog, social, execution }),
      wallets, identities, privy: null, live: false,
      identify: async (token) => tokens[token] ?? null,
      balance: async () => 100_000_000n,
    }),
  };
}

async function open(world: Stack, catalog?: CatalogProvider) {
  const server = await serve(api(world, catalog));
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

describe("a manual buy from the dashboard", () => {
  /** The fixture venues with the curated spot tokens priced, as the live catalog serves them. */
  const withSpots = (world: Stack): CatalogProvider => ({
    forTime: (at) => ({
      ...world.catalog.forTime(at),
      spots: SPOT_TOKENS.map((token) => ({ ...token, priceMicros: token.symbol === "SOL" ? 218_000_000n : 2_000_000n })),
    }),
  });

  async function member(options: { signer?: "active" | "none"; paused?: boolean } = {}) {
    const world = stack();
    const at = Date.now();
    world.wallets.saveMember({ handle: sam.handle, privyUserId: "did:privy:sam", walletId: "wallet-sam", address: "addr-sam" }, at);
    if (options.signer !== "none") world.wallets.setSigner(sam.handle, "active", at);
    if (options.paused) world.wallets.setPaused(sam.handle, true, at);
    world.members.see("g1", sam.handle, sam.name, at);
    await postCard(world, "g1", maya, "btc hits 100k this month, easy", at);
    const catalog = withSpots(world);
    return { world, catalog, visitor: (await open(world, catalog)).visitor() };
  }

  /** An open event market both sides of which focal buys, closing inside a window it trades. */
  function tradableEvent(catalog: CatalogProvider): string {
    const now = Date.now();
    const market = catalog.forTime(now).events.find((event) => isOpenEvent(event, now) && quoteClaim(event, "yes") && quoteClaim(event, "no")
      && event.closesAt - now > 3 * 3_600_000);
    if (!market) throw new Error("no tradable event in the fixture");
    return market.marketId;
  }

  const buy = (visitor: Awaited<ReturnType<typeof member>>["visitor"], body: Record<string, unknown>, name = "sam") =>
    visitor("POST", "/api/dashboard/buy", body, bearer(name));

  /** The confirmation recorded for a position: the amount named is its cap. */
  const confirmed = (world: Stack, positionId: string) =>
    world.db.prepare("SELECT kind, amount_micros FROM money_confirmations WHERE id = ?").get(Number(positionId));

  it("buys a Solana spot token, recorded under the member's own cap, on their dashboard only", async () => {
    const { world, visitor } = await member();
    const bought = await buy(visitor, { kind: "spot", symbol: "sol", side: "buy", amountUsd: 50 });
    expect(bought.status).toBe(200);
    expect(bought.body.message).toEqual(expect.any(String));
    const [position] = bought.body.summary.positions;
    expect(bought.body.summary.positions).toHaveLength(1);
    expect(position).toMatchObject({ id: bought.body.positionId, side: "call", groupId: `dm:imessage:${sam.handle}`, quote: "buy sol" });
    expect(position.legs).toMatchObject([{ kind: "spot", symbol: "SOL", side: "buy" }]);
    expect(position.amountUsd).toBeGreaterThan(0);
    expect(position.amountUsd).toBeLessThanOrEqual(50);
    expect(confirmed(world, bought.body.positionId)).toMatchObject({ kind: "basket", amount_micros: 50_000_000 });
    // It's no card anyone can call: not on the dashboard's open cards, not on the group's board, and a DM has no board.
    expect(bought.body.summary.openCards.map((card: { groupId: string }) => card.groupId)).not.toContain(`dm:imessage:${sam.handle}`);
    const board = await visitor("GET", `/api/groups/g1/board?k=${groupShareToken("g1", "s")}`);
    expect(board.status).toBe(200);
    expect(board.text).not.toContain(position.offerId);
    expect(board.text).not.toContain("buy sol");
    const dm = encodeURIComponent(`dm:imessage:${sam.handle}`);
    expect((await visitor("GET", `/api/groups/${dm}/board?k=${groupShareToken(`dm:imessage:${sam.handle}`, "s")}`)).status).toBe(404);
  });

  it("goes long or short a perp, and won't open a second one on the same asset", async () => {
    const { world, visitor } = await member();
    const long = await buy(visitor, { kind: "perp", symbol: "NVDA", side: "long", amountUsd: 20 });
    expect(long.status).toBe(200);
    expect(long.body.summary.positions).toMatchObject([{ id: long.body.positionId, quote: "long nvda", legs: [{ kind: "perp", symbol: "NVDA", side: "long" }] }]);
    expect(confirmed(world, long.body.positionId)).toMatchObject({ kind: "basket", amount_micros: 20_000_000 });
    // A short beside the long would net against it on Phoenix.
    const short = await buy(visitor, { kind: "perp", symbol: "nvda", side: "short", amountUsd: 20 });
    expect([short.status, short.body.error]).toEqual([409, "you already hold nvda. close it first."]);

    const folded = await visitor("POST", "/api/dashboard/fold", { positionId: long.body.positionId, confirm: true }, bearer("sam"));
    expect(folded.status).toBe(200);
    const shorted = await buy(visitor, { kind: "perp", symbol: "NVDA", side: "short", amountUsd: 20 });
    expect(shorted.status).toBe(200);
    expect(shorted.body.summary.positions).toMatchObject([{ quote: "short nvda", legs: [{ kind: "perp", symbol: "NVDA", side: "short", leverage: 1 }] }]);
  });

  it("supports higher isolated leverage on long and short perps up to the market cap, and refuses leverage on spot or events", async () => {
    const { world, catalog, visitor } = await member();
    // Short NVDA at 5x isolated leverage: collateral stays capped at $20 while exposure scales ~5x.
    const short5x = await buy(visitor, { kind: "perp", symbol: "NVDA", side: "short", amountUsd: 20, leverage: 5 });
    expect(short5x.status).toBe(200);
    expect(confirmed(world, short5x.body.positionId)).toMatchObject({ kind: "basket", amount_micros: 20_000_000 });
    const [pos] = short5x.body.summary.positions;
    expect(pos).toMatchObject({ quote: "short nvda 5x", legs: [{ kind: "perp", symbol: "NVDA", side: "short", leverage: 5 }] });
    expect(pos.amountUsd).toBeLessThanOrEqual(20);
    // Payoff reflects ~5x sensitivity while max loss stays bounded by isolated collateral.
    expect(pos.payoff.maxLossUsd).toBeCloseTo(pos.amountUsd, 2);
    const up10 = pos.payoff.curve.points.find((p: { movePct: number }) => p.movePct === 10);
    const down30 = pos.payoff.curve.points.find((p: { movePct: number }) => p.movePct === -30);
    expect(up10.pnlUsd).toBeGreaterThan(8); // ~5x on $20 for a +10% move is ~$10
    expect(down30.pnlUsd).toBeCloseTo(-pos.amountUsd, 1); // isolated floor at -collateral

    // Leverage on spot or event is refused with 400.
    expect((await buy(visitor, { kind: "spot", symbol: "SOL", side: "buy", amountUsd: 20, leverage: 3 })).status).toBe(400);
    expect((await buy(visitor, { kind: "event", symbol: tradableEvent(catalog), side: "yes", amountUsd: 10, leverage: 2 })).status).toBe(400);
    // Leverage above global cap (20) is refused with 400.
    expect((await buy(visitor, { kind: "perp", symbol: "BTC", side: "long", amountUsd: 20, leverage: 25 })).status).toBe(400);
  });

  it("buys yes or no on an event market by its ID", async () => {
    const { world, catalog, visitor } = await member();
    const marketId = tradableEvent(catalog);
    const yes = await buy(visitor, { kind: "event", symbol: marketId, side: "yes", amountUsd: 10 });
    expect(yes.status).toBe(200);
    expect(yes.body.summary.positions).toMatchObject([{ id: yes.body.positionId, legs: [{ kind: "event", side: "yes" }] }]);
    expect(confirmed(world, yes.body.positionId)).toMatchObject({ kind: "basket", amount_micros: 10_000_000 });
    const no = await buy(visitor, { kind: "event", symbol: marketId, side: "no", amountUsd: 10 });
    expect([no.status, no.body.error]).toEqual([409, "you already hold that market. close it first."]);

    const other = await member();
    const bought = await buy(other.visitor, { kind: "event", symbol: tradableEvent(other.catalog), side: "no", amountUsd: 10 });
    expect(bought.status).toBe(200);
    expect(bought.body.summary.positions).toMatchObject([{ legs: [{ kind: "event", side: "no" }] }]);
  });

  it("refuses without an active, unpaused signer, under the minimum, an unknown asset or the wrong side", async () => {
    const none = await member({ signer: "none" });
    const setup = await buy(none.visitor, { kind: "spot", symbol: "SOL", side: "buy", amountUsd: 20 });
    expect([setup.status, setup.body.error]).toEqual([409, "one link, once. then it's all in here."]);

    const paused = await member({ paused: true });
    const stopped = await buy(paused.visitor, { kind: "spot", symbol: "SOL", side: "buy", amountUsd: 20 });
    expect([stopped.status, stopped.body.error]).toEqual([409, "you paused me. /access to turn me back on."]);

    const { world, visitor } = await member();
    const under = await buy(visitor, { kind: "spot", symbol: "SOL", side: "buy", amountUsd: 0.5 });
    expect(under.status).toBe(409);
    expect(under.body.error).toContain("under the minimum");
    expect((await buy(visitor, { kind: "spot", symbol: "DOGE", side: "buy", amountUsd: 20 })).status).toBe(404);
    expect((await buy(visitor, { kind: "perp", symbol: "NOPE", side: "long", amountUsd: 20 })).status).toBe(404);
    expect((await buy(visitor, { kind: "event", symbol: "no-such-market", side: "yes", amountUsd: 20 })).status).toBe(404);
    expect((await buy(visitor, { kind: "spot", symbol: "SOL", side: "short", amountUsd: 20 })).status).toBe(400);
    expect((await buy(visitor, { kind: "perp", symbol: "NVDA", side: "buy", amountUsd: 20 })).status).toBe(400);
    expect((await buy(visitor, { kind: "event", symbol: "x", side: "long", amountUsd: 20 })).status).toBe(400);
    expect((await buy(visitor, { kind: "spot", symbol: "SOL", side: "buy", amountUsd: -5 })).status).toBe(400);
    expect((await buy(visitor, { kind: "spot", symbol: "SOL", side: "buy", amountUsd: 20, extra: 1 })).status).toBe(400);
    // Nothing refused was recorded: no confirmation, no private card.
    expect(world.db.prepare("SELECT count(*) AS n FROM money_confirmations").get()).toEqual({ n: 0 });
    expect(world.db.prepare("SELECT count(*) AS n FROM offers WHERE groupId LIKE 'dm:%'").get()).toEqual({ n: 0 });

    expect((await visitor("POST", "/api/dashboard/buy", { kind: "spot", symbol: "SOL", side: "buy", amountUsd: 20 })).status).toBe(401);
    expect((await buy(visitor, { kind: "spot", symbol: "SOL", side: "buy", amountUsd: 20 }, "nobody")).status).toBe(401);
  });
});

describe("a member's agents on the dashboard", () => {
  async function agents() {
    const world = stack();
    const at = Date.now();
    world.wallets.saveMember({ handle: sam.handle, privyUserId: "did:privy:sam", walletId: "wallet-sam", address: "addr-sam" }, at);
    return { world, visitor: (await open(world)).visitor() };
  }

  it("needs a token, and a valid body", async () => {
    const { visitor } = await agents();
    expect((await visitor("GET", "/api/dashboard/agents")).status).toBe(401);
    expect((await visitor("POST", "/api/dashboard/agents", { focus: "watch nvda" })).status).toBe(401);
    expect((await visitor("POST", "/api/dashboard/agents/status", { id: "x", status: "paused" }, bearer("nobody"))).status).toBe(401);
    expect((await visitor("POST", "/api/dashboard/agents/delete", { id: "x" })).status).toBe(401);
    for (const body of [{ focus: "x" }, { focus: "watch nvda", extra: 1 }, { focus: "y".repeat(281) }, { focus: "watch nvda", name: "" }, {}]) {
      expect((await visitor("POST", "/api/dashboard/agents", body, bearer("sam"))).status).toBe(400);
    }
    expect((await visitor("POST", "/api/dashboard/agents/status", { id: "x", status: "triggered" }, bearer("sam"))).status).toBe(400);
    expect((await visitor("POST", "/api/dashboard/agents/delete", { id: "" }, bearer("sam"))).status).toBe(400);
    expect((await visitor("GET", "/api/dashboard/agent", undefined, bearer("sam"))).status).toBe(404);
  });

  it("makes, lists, pauses and deletes the member's own agents", async () => {
    const { visitor } = await agents();
    expect((await visitor("GET", "/api/dashboard/agents", undefined, bearer("sam"))).body).toEqual({ agents: [] });

    const analyst = await visitor("POST", "/api/dashboard/agents", { focus: "cover everything on nvidia" }, bearer("sam"));
    expect(analyst.status).toBe(200);
    expect(analyst.body.agent).toEqual({
      id: expect.any(String), name: "Nvidia Analyst", focus: "cover everything on nvidia", kind: "analyst", symbols: ["NVDA"],
      status: "live", trigger: null, lastCheckedAt: null, lastAlertAt: null, lastAlertText: null, createdAt: expect.any(Number),
    });

    const watcher = await visitor("POST", "/api/dashboard/agents", { focus: "if sol drops below $190, text me to buy $50", name: "Dip buyer" }, bearer("sam"));
    expect(watcher.status).toBe(200);
    expect(watcher.body.agent).toMatchObject({
      name: "Dip buyer", kind: "trigger", symbols: ["SOL"],
      trigger: { kind: "price", symbol: "SOL", direction: "below", targetValue: 190, currentValue: 218, action: { side: "buy", amountUsd: 50 } },
    });
    expect(watcher.body.agents.map((agent: { name: string }) => agent.name)).toEqual(["Dip buyer", "Nvidia Analyst"]);

    const paused = await visitor("POST", "/api/dashboard/agents/status", { id: analyst.body.agent.id, status: "paused" }, bearer("sam"));
    expect(paused.status).toBe(200);
    expect(paused.body.agent).toMatchObject({ id: analyst.body.agent.id, status: "paused" });
    const resumed = await visitor("POST", "/api/dashboard/agents/status", { id: analyst.body.agent.id, status: "live" }, bearer("sam"));
    expect(resumed.body.agent.status).toBe("live");

    const deleted = await visitor("POST", "/api/dashboard/agents/delete", { id: watcher.body.agent.id }, bearer("sam"));
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ agents: [expect.objectContaining({ id: analyst.body.agent.id })] });
    expect((await visitor("POST", "/api/dashboard/agents/delete", { id: watcher.body.agent.id }, bearer("sam"))).status).toBe(404);
  });

  it("never shows or changes another member's agents", async () => {
    const { world, visitor } = await agents();
    const mine = (await visitor("POST", "/api/dashboard/agents", { focus: "watch nvda" }, bearer("sam"))).body.agent;
    expect((await visitor("GET", "/api/dashboard/agents", undefined, bearer("maya"))).body).toEqual({ agents: [] });
    expect((await visitor("POST", "/api/dashboard/agents/status", { id: mine.id, status: "paused" }, bearer("maya"))).status).toBe(404);
    expect((await visitor("POST", "/api/dashboard/agents/delete", { id: mine.id }, bearer("maya"))).status).toBe(404);
    expect((await visitor("GET", "/api/dashboard/agents", undefined, bearer("sam"))).body.agents).toEqual([
      expect.objectContaining({ id: mine.id, status: "live" }),
    ]);
    expect(world.db.prepare("SELECT handle FROM member_agents").all()).toEqual([{ handle: sam.handle }]);
  });
});
