// POST /api/portfolio/build: a belief to a researched, priced portfolio kept as a take, with no model key (the offline
// theme engine). /api/takes gains the portfolio for a broad belief and is unchanged for every other take.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { demoReader } from "../../src/http/demo-sandbox.ts";
import { createPublicApi } from "../../src/http/public-api.ts";
import { createTakeStudio } from "../../src/http/takes.ts";
import { serve, stack } from "../http/harness.ts";
import { fedHold, liveCatalog, now } from "./catalog.ts";

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function open() {
  const world = stack(now);
  const db = new DatabaseSync(":memory:");
  cleanups.push(async () => db.close());
  const base = liveCatalog();
  const takes = createTakeStudio({
    db, catalog: () => ({ forTime: (at) => ({ ...base, asOf: at }) }), now: () => now,
    readBeliefs: (window) => demoReader.readBeliefs(window), readMarkets: (belief, candidates) => demoReader.readMarkets(belief, candidates),
    receipts: world.receipts, members: world.members, logger: { warn: () => {} },
  });
  const server = await serve({ publicApi: createPublicApi({ ...world.source, takes, shareSecret: "s" }) });
  cleanups.push(server.close);
  return server.visitor();
}

interface Holding { symbol: string; venueKind: string; side: string; targetBps: number; allocationPct: number; rationale: string; leg: { kind: string } | null }

describe("POST /api/portfolio/build", () => {
  it("returns a researched portfolio priced at the amount, with legs, payoff, left-out items and a receipt", async () => {
    const client = await open();
    const reply = await client("POST", "/api/portfolio/build", { belief: "Hedge a hawkish Fed with gold, energy, and rate markets", amountUsd: 50 });
    expect(reply.status).toBe(201);
    expect(reply.headers.get("access-control-allow-origin")).toBe("*");
    const take = reply.body;
    const { portfolio } = take;
    expect(portfolio).toMatchObject({ name: "Hawkish Fed Hedge + Energy & Commodities", engine: "deterministic", shortfall: null });
    const holdings = portfolio.holdings as Holding[];
    expect(holdings.map(({ symbol, side }) => `${symbol} ${side}`)).toEqual(["GOLD long", "WTIOIL long", "TLT short", "USDJPY long", `${fedHold.marketId} yes`]);
    expect(holdings.reduce((sum, { allocationPct }) => sum + allocationPct, 0)).toBe(100);
    expect(holdings.every(({ rationale, leg }) => rationale.length > 0 && leg !== null)).toBe(true);
    expect(portfolio.leftOut).toContainEqual({ ticker: "XOM", name: "Exxon Mobil", reason: "not listed on Solana venues" });
    expect(portfolio.coverage).toMatch(/^Looked at \d+ assets/);
    expect(portfolio.cardText).toMatch(/^Hawkish Fed Hedge \+ Energy & Commodities · 5 holdings/);
    expect(portfolio.cardText).toContain("at $50:");

    // The take's own shape is the portfolio basket's: five legs, previewed at $50, a payoff and a receipt.
    expect(take.legs.map(({ kind }: { kind: string }) => kind)).toEqual(["perp", "perp", "perp", "perp", "event"]);
    expect(take.previewUsd).toBe(50);
    expect(take.minCallUsd).toBeGreaterThan(0);
    expect(take.minCallUsd).toBeLessThanOrEqual(50);
    expect(take.payoff.scenarios.map(({ kind }: { kind: string }) => kind)).toEqual(["against", "flat", "thesis_hits"]);
    expect(take.payoff.totalCostUsd).toBeLessThanOrEqual(50);
    expect(take.receiptId).toMatch(/\S/);
    expect(take.noOfferReason).toBeUndefined();
    expect((await client("GET", `/api/takes/${take.id}`)).body).toEqual(take);
    expect((await client("GET", `/api/receipts/${take.receiptId}`)).status).toBe(200);

    // A call on it checks against the guards like any take's.
    const verified = await client("POST", `/api/takes/${take.id}/verify`, { side: "call", amountUsd: 50 });
    expect(verified.status).toBe(200);
  });

  it("previews at the least call when the amount is under it, and at $20 without one", async () => {
    const client = await open();
    const small = (await client("POST", "/api/portfolio/build", { belief: "Crypto majors for the next cycle", amountUsd: 1 })).body;
    expect(small.portfolio.holdings.map(({ symbol }: Holding) => symbol)).toEqual(["BTC", "ETH", "SOL", "XRP"]);
    expect(small.previewUsd).toBe(Math.max(20, Math.ceil(small.minCallUsd)));
    const none = (await client("POST", "/api/portfolio/build", { belief: "AI infrastructure is going to dominate the next 12 months" })).body;
    expect(none.previewUsd).toBe(20);
  });

  it("builds whatever the words, and says why when nothing can be held", async () => {
    const client = await open();
    const reply = await client("POST", "/api/portfolio/build", { belief: "lockheed, boeing and chevron" });
    expect(reply.status).toBe(201);
    expect(reply.body.portfolio).toMatchObject({ holdings: [], shortfall: "Nothing that fits can be held on Solana venues right now." });
    expect(reply.body.portfolio.leftOut.map(({ ticker }: { ticker: string }) => ticker)).toEqual(["LMT", "BA", "CVX"]);
    expect([reply.body.legs, reply.body.payoff]).toEqual([[], null]);
  });

  it("refuses a bad body, another method or another path", async () => {
    const client = await open();
    expect((await client("POST", "/api/portfolio/build", { belief: "ai" })).status).toBe(400);
    expect((await client("POST", "/api/portfolio/build", { belief: "AI infrastructure wins", amountUsd: -5 })).status).toBe(400);
    expect((await client("POST", "/api/portfolio/build", { belief: "AI infrastructure wins", extra: true })).status).toBe(400);
    expect((await client("GET", "/api/portfolio/build")).status).toBe(404);
    expect((await client("POST", "/api/portfolio/other", { belief: "AI infrastructure wins" })).status).toBe(404);
  });
});

describe("/api/takes with a portfolio", () => {
  it("researches a broad belief into the take, and leaves every other take as it was", async () => {
    const client = await open();
    const broad = (await client("POST", "/api/takes", { text: "Solana ecosystem recovery, no memecoins" })).body;
    expect(broad.portfolio.holdings.map(({ symbol }: Holding) => symbol)).toEqual(["SOL", "JUP", "JTO", "RAY"]);
    expect(broad.portfolio.leftOut).toContainEqual({ ticker: "kBONK", name: "Bonk", reason: "excluded by your rule" });
    expect(broad.legs.length).toBe(4);

    const single = (await client("POST", "/api/takes", { text: "nvda rips this week" })).body;
    expect(single).not.toHaveProperty("portfolio");
    expect(single.legs.length).toBeGreaterThan(0);
  });
});
