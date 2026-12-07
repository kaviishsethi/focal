// The routes the browser extension and the landing page read: the live markets strip with the policy's own facts, a
// post on X read through oEmbed into the Take Studio, CORS for the read and preview routes only, a wallet's balance
// (never naming the RPC's key), and a guard preview of a call on a take.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { SpotMarket } from "../../src/basket/index.ts";
import { DemoCatalog, demoReader } from "../fixtures/catalog.ts";
import { createPublicApi } from "../../src/http/public-api.ts";
import { createTakeStudio } from "../../src/http/takes.ts";
import { postText } from "../../src/http/x-post.ts";
import { MEMO_V2_PROGRAM } from "../../src/receipts/memo.ts";
import { SPOT_TOKENS } from "../../src/venues/spot.ts";
import { PHOENIX_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../../src/wallets/policy.ts";
import { serve, stack } from "./harness.ts";

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

const wallet = "FgS4EEu5fnxaPjgbk3sKUaHA2BQTZDard645L5jLHifs";
const rpcUrl = "https://ny.rpc.orbitflare.com/?api_key=sekrit-key";

/** A Solana RPC that answers getBalance and getTokenAccountsByOwner with these amounts (base units). */
function fakeRpc(lamports: number, usdc: string[], calls: { method: string; params: unknown[] }[] = []): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: unknown[] };
    calls.push({ method, params });
    const result = method === "getBalance" ? { value: lamports }
      : { value: usdc.map((amount) => ({ account: { data: { parsed: { info: { tokenAmount: { amount } } } } } })) };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  }) as typeof fetch;
}

const oembed = {
  author_name: "Jensen Maxi",
  author_url: "https://twitter.com/jensenmaxi",
  html: "<blockquote class=\"twitter-tweet\"><p lang=\"en\" dir=\"ltr\">nvda rips into earnings &amp; i&#39;m not selling<br>lol "
    + "<a href=\"https://t.co/abc\">pic.twitter.com/abc</a></p>&mdash; Jensen Maxi (@jensenmaxi) "
    + "<a href=\"https://twitter.com/jensenmaxi/status/123?ref_src=twsrc\">December 3, 2026</a></blockquote>",
};

async function open({
  postFetch, rpcFetch = fakeRpc(0, []), seeded = false, marketsAvailable = true, spots,
}: { postFetch?: typeof fetch; rpcFetch?: typeof fetch; seeded?: boolean; marketsAvailable?: boolean; spots?: SpotMarket[] } = {}) {
  const world = stack();
  const db = new DatabaseSync(":memory:");
  cleanups.push(async () => db.close());
  const catalog = new DemoCatalog(Date.now());
  const takes = createTakeStudio({
    db, includeSeeded: seeded, catalog: () => catalog, readBeliefs: (window) => demoReader.readBeliefs(window),
    readMarkets: (belief, candidates) => demoReader.readMarkets(belief, candidates), receipts: world.receipts, members: world.members,
    fetch: postFetch ?? (async () => { throw new Error("no network in tests"); }),
  });
  const server = await serve({
    publicApi: createPublicApi({
      ...world.source, takes, shareSecret: "s", rpcUrl, rpcFetch,
      liveMarkets: () => marketsAvailable ? { catalog: { ...catalog.forTime(Date.now()), ...spots ? { spots } : {} }, source: "live" } : undefined,
    }),
  });
  cleanups.push(server.close);
  return server.visitor();
}

describe("GET /api/markets/live", () => {
  it("lists the venues' markets, recognizable ones first, with the signing policy's facts from code", async () => {
    const client = await open();
    const reply = await client("GET", "/api/markets/live");
    expect(reply.status).toBe(200);
    expect(reply.headers.get("access-control-allow-origin")).toBe("*");
    const markets = reply.body;
    expect(markets).toMatchObject({ source: "live", perpCount: 6, eventCount: 8, spotCount: 0, featuredSpots: [], asOf: expect.any(Number) });
    expect(markets.featuredPerps.map(({ symbol }: { symbol: string }) => symbol)).toEqual(["NVDA", "BTC", "SOL", "ETH", "TSLA", "XAU"]);
    expect(markets.featuredPerps[0]).toEqual({ symbol: "NVDA", name: "NVIDIA", assetClass: "equity", markUsd: 142, tickSize: 10, isolatedOnly: true, maxLeverage: 20 });
    expect(markets.featuredEvents).toHaveLength(6);
    for (const event of markets.featuredEvents) {
      expect(event.yesCents + event.noCents).toBeGreaterThanOrEqual(100);
      expect(event.closesAt).toBeGreaterThan(Date.now());
    }
    // Unified Privy policy: no SOL transfers, isolated perps up to 20x, and narrow legacy SPL USDC TransferChecked for confirmed payments.
    expect(markets.policySummary).toMatchObject({ systemTransferAllowed: false, maxLeverage: 20 });
    expect(markets.policySummary.transferRulesCount).toBeGreaterThan(0);
    const allowedIds = markets.policySummary.allowedPrograms.map(({ programId }: { programId: string }) => programId);
    expect(markets.policySummary.allowedPrograms).toContainEqual({ name: "phoenix", programId: PHOENIX_PROGRAM });
    expect(markets.policySummary.allowedPrograms).toContainEqual({ name: "SPL Token", programId: TOKEN_PROGRAM });
    expect(markets.policySummary.allowedPrograms).toContainEqual({ name: "SPL Memo", programId: MEMO_V2_PROGRAM });
    expect(markets.policySummary.allowedPrograms.map(({ name }: { name: string }) => name)).not.toContain("program");
    expect(allowedIds).toContain(TOKEN_PROGRAM);
    expect(allowedIds).toContain(MEMO_V2_PROGRAM);
    expect(allowedIds).not.toContain(SYSTEM_PROGRAM);
    expect(allowedIds).not.toContain(TOKEN_2022_PROGRAM);
    expect((await client("GET", "/api/markets/nope")).status).toBe(404);
  });
});

it("lists every priced Solana spot token with its mint, leaving unpriced ones out", async () => {
  const spots = SPOT_TOKENS.map((token) => ({ ...token, priceMicros: token.symbol === "BONK" ? null : token.symbol === "SOL" ? 218_500_000n : 1_000_000n }));
  const markets = (await (await open({ spots }))("GET", "/api/markets/live")).body;
  expect(markets.spotCount).toBe(SPOT_TOKENS.length - 1);
  expect(markets.featuredSpots.map(({ symbol }: { symbol: string }) => symbol)).not.toContain("BONK");
  expect(markets.featuredSpots[0]).toEqual({ symbol: "SOL", name: "Solana", mint: "So11111111111111111111111111111111111111112", markUsd: 218.5, assetClass: "crypto" });
  expect(markets.featuredSpots.map(({ symbol }: { symbol: string }) => symbol)).toEqual(expect.arrayContaining(["JUP", "JITOSOL", "WBTC", "WETH", "WIF"]));
  // Everything the page already read is still there.
  expect(markets).toMatchObject({ perpCount: 6, eventCount: 8, featuredEvents: expect.any(Array), policySummary: expect.any(Object) });
});

it("reports unavailable prices without substituting quotes", async () => {
  const client = await open({ marketsAvailable: false });
  const reply = await client("GET", "/api/markets/live");
  expect(reply.status).toBe(503);
  expect(reply.body).toEqual({ error: "market prices are unavailable right now." });
});

it("serves only submitted takes and leaves call and fade to the group chat", async () => {
  const client = await open();
  expect((await client("GET", "/api/takes")).body).toEqual({ takes: [] });
  const posted = await client("POST", "/api/takes", { text: "sol mooning to 300" });
  expect(posted.status).toBe(201);
  expect((await client("GET", "/api/takes")).body.takes).toEqual([posted.body]);
  expect((await client("POST", `/api/takes/${posted.body.id}/act`, { side: "call", amountUsd: 20 })).status).toBe(404);
  expect((await client("GET", "/api/groups/nope/board")).status).toBe(404);
});

describe("CORS", () => {
  it("answers a preflight on the read and preview routes, and not on act or anything else", async () => {
    const client = await open();
    const preflight = await client("OPTIONS", "/api/takes", undefined, { origin: "https://x.com", "access-control-request-method": "POST" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("content-type");
    expect((await client("OPTIONS", "/api/takes/abc/verify")).status).toBe(204);
    expect((await client("OPTIONS", "/api/markets/live")).status).toBe(204);
    const act = await client("OPTIONS", "/api/takes/abc/act");
    expect([act.status, act.headers.get("access-control-allow-origin")]).toEqual([404, null]);
    expect((await client("OPTIONS", "/api/receipts/abc")).status).toBe(404);
    const posted = await client("POST", "/api/takes", { text: "sol mooning to 300" }, { origin: "https://x.com" });
    expect([posted.status, posted.headers.get("access-control-allow-origin")]).toEqual([201, "*"]);
  });
});

describe("a post on X", () => {
  it("strips oEmbed's html to the post's own words", () => {
    expect(postText(oembed.html)).toBe("nvda rips into earnings & i'm not selling lol");
  });

  it("is read through oEmbed when a link is all there is, and goes through the same intake", async () => {
    const asked: string[] = [];
    const client = await open({
      postFetch: (async (url: string) => {
        asked.push(url);
        return new Response(JSON.stringify(oembed));
      }) as typeof fetch,
    });
    const reply = await client("POST", "/api/takes", { text: "https://x.com/jensenmaxi/status/123?s=20" });
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({
      source: "x", authorName: "@jensenmaxi", quote: "nvda rips into earnings & i'm not selling lol", url: "https://x.com/jensenmaxi/status/123",
    });
    expect(reply.body.legs.map(({ kind }: { kind: string }) => kind)).toEqual(["perp", "event"]);
    const [called] = asked;
    expect(called).toMatch(/^https:\/\/publish\.twitter\.com\/oembed\?/);
    expect(new URL(called!).searchParams.get("omit_script")).toBe("true");
    expect(new URL(called!).searchParams.get("url")).toBe("https://twitter.com/jensenmaxi/status/123");

    // A link in `url` alone works the same.
    expect((await client("POST", "/api/takes", { url: "https://twitter.com/jensenmaxi/status/123" })).body.authorName).toBe("@jensenmaxi");
  });

  it("takes words given with the link as they are, with no fetch", async () => {
    const client = await open();
    const reply = await client("POST", "/api/takes", { text: "btc hits 100k this month, easy", url: "https://x.com/satsstacker/status/9" });
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ source: "x", authorName: "@satsstacker", url: "https://x.com/satsstacker/status/9" });
  });

  it("refuses a private or deleted post, and says so when X can't be reached", async () => {
    const gone = await open({ postFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
    const refused = await gone("POST", "/api/takes", { text: "https://x.com/someone/status/1" });
    expect([refused.status, refused.body.error]).toEqual([422, "couldn't read that post. it may be private or deleted."]);
    const down = await open();
    expect((await down("POST", "/api/takes", { text: "https://x.com/someone/status/1" })).status).toBe(502);
    expect((await down("POST", "/api/takes", { url: "https://example.com/not-a-post" })).status).toBe(400);
  });
});

describe("GET /api/wallet/balance", () => {
  it("reads SOL and USDC and names only the RPC's host", async () => {
    const calls: { method: string; params: unknown[] }[] = [];
    const client = await open({ rpcFetch: fakeRpc(1_500_000_000, ["12500000", "250000"], calls) });
    const reply = await client("GET", `/api/wallet/balance?address=${wallet}`);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      address: wallet, cluster: "mainnet-beta", solBalance: 1.5, usdcBalance: 12.75, rpcHost: "ny.rpc.orbitflare.com",
    });
    expect(reply.text).not.toContain("sekrit");
    expect(calls.find(({ method }) => method === "getTokenAccountsByOwner")?.params[1]).toEqual({ mint: USDC_MINT });
  });

  it("refuses anything that isn't a Solana address, and says so when the RPC is down", async () => {
    const client = await open({ rpcFetch: (async () => new Response("", { status: 503 })) as typeof fetch });
    for (const address of ["", "nope", "0x1234", `${wallet}x`]) {
      expect((await client("GET", `/api/wallet/balance?address=${encodeURIComponent(address)}`)).status).toBe(400);
    }
    const down = await client("GET", `/api/wallet/balance?address=${wallet}`);
    expect([down.status, down.body.error]).toEqual([502, "couldn't reach solana right now."]);
  });
});

describe("POST /api/takes/:id/verify", () => {
  async function btcTake(rpcFetch?: typeof fetch) {
    const client = await open({ rpcFetch });
    const take = (await client("POST", "/api/takes", { text: "btc hits 100k this month, easy" })).body;
    return { client, take };
  }

  it("sizes the card's own basket and passes every guard", async () => {
    const { client, take } = await btcTake();
    const reply = await client("POST", `/api/takes/${take.id}/verify`, { side: "call", amountUsd: 20 });
    expect(reply.status).toBe(200);
    const plan = reply.body;
    expect(plan).toMatchObject({ allowed: true, refusalReason: null, side: "call", requestedUsd: 20, minimumUsd: take.minCallUsd });
    expect(plan.legs.map(({ venue, label }: { venue: string; label: string }) => [venue, label.split(" on ")[0]]))
      .toEqual([["phoenix", "long btc"], ["jupiter", "yes"]]);
    const [perp, event] = plan.legs;
    expect(perp).toMatchObject({ kind: "perp", symbol: "BTC", side: "long", leverage: 1, markUsd: 96_500 });
    expect(perp.lots).toBeGreaterThan(0);
    expect(event).toMatchObject({ kind: "event", marketId: "jup-btc-100k", outcome: "yes" });
    expect(event.estimatedContracts).toBeGreaterThan(0);
    const legSpend = perp.collateralUsd + event.depositUsd;
    expect(plan.spendUsd).toBeCloseTo(legSpend, 2);
    expect(plan.spendUsd).toBeLessThanOrEqual(20);
    expect(plan.remainderUsd).toBeCloseTo(20 - plan.spendUsd, 2);
    expect(plan.maxLossUsd).toBeLessThanOrEqual(plan.spendUsd);
    expect(plan.checks.length).toBeGreaterThanOrEqual(8);
    expect(plan.checks.every(({ passed }: { passed: boolean }) => passed)).toBe(true);
    expect(plan.checks).toContainEqual({
      label: "scoped usdc transfers only",
      passed: true,
      detail: expect.stringMatching(/baskets allow no transfers.*1 transfer rule.*legacy spl usdc TransferChecked.*no other mints/i),
    });
    expect(plan.checks).toContainEqual({
      label: "no token-2022",
      passed: true,
      detail: "token-2022 isn't in the policy, so no token-2022 mint can move.",
    });
    expect(plan.checks).toContainEqual({
      label: "no sol transfers",
      passed: true,
      detail: "the system program isn't in the policy, so no sol can move.",
    });
  });

  it("refuses under the card's minimum, with nothing to put in", async () => {
    const { client, take } = await btcTake();
    const plan = (await client("POST", `/api/takes/${take.id}/verify`, { side: "call", amountUsd: 0.5 })).body;
    expect(plan).toMatchObject({ allowed: false, spendUsd: 0, maxLossUsd: 0, remainderUsd: 0.5, legs: [] });
    expect(plan.refusalReason).toMatch(/^the least this takes is \$/);
    expect(plan.checks[0]).toMatchObject({ label: "at or above the card's minimum", passed: false });
  });

  it("previews a fade and a dropped leg, and refuses a fade that drops one", async () => {
    const { client, take } = await btcTake();
    const fade = (await client("POST", `/api/takes/${take.id}/verify`, { side: "fade", amountUsd: 20 })).body;
    expect(fade.legs.map(({ label }: { label: string }) => label.split(" on ")[0])).toEqual(["short btc", "no"]);
    const perpOnly = (await client("POST", `/api/takes/${take.id}/verify`, { side: "call", amountUsd: 20, dropLeg: "event" })).body;
    expect(perpOnly.legs.map(({ kind }: { kind: string }) => kind)).toEqual(["perp"]);
    expect((await client("POST", `/api/takes/${take.id}/verify`, { side: "fade", amountUsd: 20, dropLeg: "perp" })).status).toBe(400);
    expect((await client("POST", `/api/takes/${take.id}/verify`, { side: "call", amountUsd: -1 })).status).toBe(400);
  });

  it("checks a named wallet's USDC against the spend", async () => {
    const { client, take } = await btcTake(fakeRpc(0, ["3000000"]));
    const plan = (await client("POST", `/api/takes/${take.id}/verify`, { side: "call", amountUsd: 20, walletAddress: wallet })).body;
    expect(plan.allowed).toBe(false);
    expect(plan.refusalReason).toMatch(/^the wallet has \$3 usdc for \$/);
    expect((await client("POST", `/api/takes/${take.id}/verify`, { side: "call", amountUsd: 20, walletAddress: "nope" })).status).toBe(400);
  });

  it("is a 409 on a take with no basket and a 404 on none at all", async () => {
    const client = await open();
    const none = (await client("POST", "/api/takes", { text: "pizza is the best food" })).body;
    expect((await client("POST", `/api/takes/${none.id}/verify`, { side: "call", amountUsd: 20 })).status).toBe(409);
    expect((await client("POST", "/api/takes/nope/verify", { side: "call", amountUsd: 20 })).status).toBe(404);
  });
});

describe("the arena's curated takes", () => {
  it("open with seeded call and fade counts, marked demo; a submitted take starts at zero", async () => {
    const client = await open({ seeded: true });
    const mine = (await client("POST", "/api/takes", { text: "sol mooning to 300" })).body;
    expect([mine.callersCount, mine.fadersCount, mine.demo]).toEqual([0, 0, undefined]);
    const curated = (await client("GET", "/api/takes")).body.takes.filter(({ id }: { id: string }) => id !== mine.id);
    expect(curated).toHaveLength(6);
    for (const take of curated) {
      expect(take.demo).toBe(true);
      expect(take.callersCount + take.fadersCount).toBeGreaterThan(0);
    }
    expect(curated.find(({ quote }: { quote: string }) => quote.startsWith("fed cuts"))).toMatchObject({ callersCount: 22, fadersCount: 8 });
  });
});
