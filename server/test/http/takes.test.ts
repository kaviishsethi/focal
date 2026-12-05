// /api/takes: the Take Studio reads and prices a take with no model key (the demo's catalog and reader), the arena
// lists curated and submitted takes and nothing from a private chat, a take's card is a PNG, and acting on a take
// calls it in the visitor's own demo session; a signed-in member's money only moves from their chat.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoSessionPool, DemoCatalog, demoReader } from "../../src/http/demo-sandbox.ts";
import { createDashboardApi } from "../../src/http/dashboard-api.ts";
import { createPublicApi } from "../../src/http/public-api.ts";
import { createTakeStudio } from "../../src/http/takes.ts";
import { createWebTrade } from "../../src/http/web-trade.ts";
import { pngSize, postCard, serve, stack } from "./harness.ts";

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function open({ now = Date.now }: { now?: () => number } = {}) {
  const world = stack();
  const demo = createDemoSessionPool();
  const db = new DatabaseSync(":memory:");
  cleanups.push(() => demo.stop(), async () => db.close());
  const takes = createTakeStudio({
    db, includeSeeded: true, catalog: () => new DemoCatalog(Date.now()), readBeliefs: (window) => demoReader.readBeliefs(window),
    readMarkets: (belief, candidates) => demoReader.readMarkets(belief, candidates), receipts: world.receipts, members: world.members, now,
  });
  const { storage, members, identities, wallets, executor, catalog } = world;
  const server = await serve({
    publicApi: createPublicApi({ ...world.source, demo, takes, shareSecret: "s" }),
    dashboardApi: createDashboardApi({
      source: { ...world.source, storage, calls: members }, trade: createWebTrade({ storage, members, identities, wallets, executor, catalog }),
      wallets, identities, privy: null, live: false, demo,
    }),
  });
  cleanups.push(server.close);
  return { world, ...server };
}

describe("the take studio", () => {
  it("reads and prices a take into a paired basket with a payoff and a receipt", async () => {
    const { visitor } = await open();
    const client = visitor();
    const posted = await client("POST", "/api/takes", { text: "btc hits 100k this month, easy", source: "x", authorName: "@me", url: "https://x.com/me/status/1" });
    expect(posted.status).toBe(201);
    const take = posted.body;
    expect(take).toMatchObject({ source: "x", authorName: "@me", quote: "btc hits 100k this month, easy", callersCount: 0, cardPngUrl: `/api/takes/${take.id}/card.png` });
    expect(take.legs.map(({ kind }: { kind: string }) => kind)).toEqual(["perp", "event"]);
    expect(take.beliefs).toMatchObject([{ kind: "price", direction: "up" }]);
    expect(take.minCallUsd).toBeGreaterThan(0);
    expect(take.payoff.scenarios.length).toBeGreaterThan(0);
    expect(take.receiptId).toMatch(/\S/);
    expect((await client("GET", `/api/takes/${take.id}`)).body).toEqual(take);
    expect((await client("GET", `/api/receipts/${take.receiptId}`)).status).toBe(200);

    const none = (await client("POST", "/api/takes", { text: "pizza is the best food" })).body;
    expect([none.legs, none.minCallUsd, none.payoff, none.noOfferReason]).toEqual([[], null, null, "no_take"]);
  });

  it("lists curated takes and submitted ones, newest first, and never a private chat's", async () => {
    const { visitor, world } = await open();
    await postCard(world, "private-group", { handle: "+14155550001", name: "sam" }, "nvda rips, secret alpha from the group chat");
    const client = visitor();
    const mine = (await client("POST", "/api/takes", { text: "sol mooning to 300" })).body;
    const { takes } = (await client("GET", "/api/takes")).body;
    expect(takes[0].id).toBe(mine.id);
    expect(takes.length).toBe(7);
    expect(takes.filter(({ legs }: { legs: unknown[] }) => legs.length).length).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(takes)).not.toContain("secret alpha");
  });

  it("draws a take's card as a 1200×630 PNG", async () => {
    const { visitor } = await open();
    const client = visitor();
    const take = (await client("POST", "/api/takes", { text: "lol jensen's cooking again, i'm not selling" })).body;
    const card = await client("GET", take.cardPngUrl);
    expect([card.status, card.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(pngSize(card.bytes)).toEqual({ width: 1200, height: 630 });
    expect((await client("GET", "/api/takes/nope/card.png")).status).toBe(404);
  });

  it("refuses a bad take and holds the line at 20 a minute", async () => {
    let at = Date.parse("2026-12-04T12:00:00Z");
    const { visitor } = await open({ now: () => at });
    const client = visitor();
    for (const body of [{ text: "hi" }, { text: "x".repeat(281) }, { text: "eth rips", url: "javascript:alert(1)" }, { text: "eth rips", source: "myspace" }, { text: "eth rips", extra: 1 }]) {
      expect((await client("POST", "/api/takes", body)).status).toBe(400);
    }
    for (let index = 0; index < 20; index += 1) expect((await client("POST", "/api/takes", { text: `eth rips ${index}` })).status).toBe(201);
    expect((await client("POST", "/api/takes", { text: "eth rips again" })).status).toBe(429);
    at += 60_001;
    expect((await client("POST", "/api/takes", { text: "eth rips again" })).status).toBe(201);
  });
});

describe("acting on a take", () => {
  it("calls it in the visitor's own demo session and counts the caller", async () => {
    const { visitor } = await open();
    const client = visitor();
    const take = (await client("POST", "/api/takes", { text: "sol mooning to 300", authorName: "solana sally" })).body;
    const acted = await client("POST", `/api/takes/${take.id}/act`, { side: "call", amountUsd: 20 });
    expect(acted.status).toBe(200);
    expect(acted.body).toMatchObject({ takeId: take.id, positionId: expect.any(String), message: expect.any(String) });
    const position = acted.body.summary.positions.find(({ id }: { id: string }) => id === acted.body.positionId);
    expect(position).toMatchObject({ side: "call", quote: "sol mooning to 300", authorName: "solana sally" });
    expect((await client("GET", "/api/dashboard/demo/summary")).body.positions).toContainEqual(position);
    expect((await client("GET", `/api/takes/${take.id}`)).body.callersCount).toBe(1);
    // Someone else's session is their own.
    expect((await visitor()("GET", "/api/dashboard/demo/summary")).body.positions).not.toContainEqual(position);
  });

  it("leaves a signed-in member's money to their chat, and refuses a take with no basket", async () => {
    const { visitor } = await open();
    const client = visitor();
    const take = (await client("POST", "/api/takes", { text: "sol mooning to 300" })).body;
    const signed = await client("POST", `/api/takes/${take.id}/act`, { side: "call", amountUsd: 20 }, { authorization: "Bearer t" });
    expect(signed.status).toBe(409);
    expect(signed.body.error).toMatch(/group chat/);
    const none = (await client("POST", "/api/takes", { text: "pizza is the best food" })).body;
    expect((await client("POST", `/api/takes/${none.id}/act`, { side: "call", amountUsd: 20 })).status).toBe(409);
    expect((await client("POST", "/api/takes/nope/act", { side: "call", amountUsd: 20 })).status).toBe(404);
    expect((await client("POST", `/api/takes/${take.id}/act`, { side: "call", amountUsd: -1 })).status).toBe(400);
  });
});
