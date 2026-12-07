import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { config, retrieveMarkets } from "../../src/basket/index.ts";
import type { Belief, EventMarket, MarketRelation } from "../../src/basket/index.ts";
import { matchEvent } from "../../src/basket/event.ts";
import { LiveCatalogProvider } from "../../src/venues/catalog.ts";
import { JupiterClient, jupiterCategories, jupiterCrawlIntervalMs } from "../../src/venues/jupiter.ts";
import { PhoenixClient } from "../../src/venues/phoenix.ts";
import { SpotPriceClient } from "../../src/venues/spot.ts";
import { loadCatalog, now, readFixture } from "../fixtures/load.ts";

interface FixtureEvent {
  eventId: string;
  category: string;
  metadata: { title: string };
  markets: { marketId: string }[];
}

const phoenixMarkets = readFixture("phoenix-markets.json");
const marks = readFixture("phoenix-marks.json") as { symbol: string; markPrice: { price: number } }[];
const fixtureEvents = (readFixture("jupiter-catalog.json") as { data: FixtureEvent[] }).data;
const thinBooks = readFixture("jupiter-thin-book.json") as Record<string, unknown>;
const btc = { kind: "price", subject: "bitcoin", ticker: "BTC", assetClass: "crypto", direction: "up" } as const;
const base = {
  id: "belief", memberId: "1", groupId: "group", messageIds: ["1"], quote: "quote",
  at: now, confidence: "high", horizon: "week", tell: null,
} as const;
const page = (data: readonly unknown[], hasNext = false) => Response.json({ data, pagination: { hasNext } });

beforeEach(() => vi.stubEnv("JUPITER_API_KEY", ""));
afterEach(() => vi.unstubAllEnvs());

function makeClock() {
  let time = now;
  const advance = (ms: number) => { time += ms; };
  return { advance, now: () => time, sleep: async (ms: number) => { advance(ms); } };
}

function phoenixBody(path: string, at: number) {
  if (path === "/v1/view/exchange/markets") return Response.json(phoenixMarkets);
  if (path === "/v1/markets/stats/latest") return Response.json({
    markets: [
      ...marks.map(({ symbol, markPrice }) => ({ symbol, mark_price: markPrice.price, timestamp_ms: String(at) })),
      { symbol: "ETH", mark_price: "bad", timestamp_ms: at },
    ],
  });
  return Response.json(readFixture("phoenix-ob_NVDA.json"));
}

function jupiterBody(url: URL) {
  const { pathname, searchParams } = url;
  const id = decodeURIComponent(pathname.split("/").at(-1) ?? "");
  if (pathname === "/price/v3") return Response.json({});
  if (pathname.endsWith("/events")) {
    return page(fixtureEvents.filter(({ category }) => category === searchParams.get("category")));
  }
  if (pathname.includes("/markets/")) {
    for (const event of fixtureEvents) {
      const market = event.markets.find(({ marketId }) => marketId === id);
      if (market) return Response.json({ ...market, eventId: event.eventId });
    }
  }
  if (id === "POLY-6937481" && pathname.includes("/orderbook/")) {
    return Response.json({ yes_dollars: [["0.35", 100]], no_dollars: [["0.63", 100]] });
  }
  if (pathname.includes("/orderbook/")) return Response.json(thinBooks[id] ?? {
    yes_dollars: [["0.4", 100]], no_dollars: [["0.4", 100]],
  });
  return new Response(null, { status: 404 });
}

it("uses recorded market specs, marks and book shapes through the live adapters", async () => {
  const clock = makeClock();
  const phoenix = new PhoenixClient({ ...clock, fetch: async (input, init) => {
    expect(init?.method).toBe("GET");
    return phoenixBody(new URL(String(input)).pathname, clock.now());
  } });
  await phoenix.refreshMarkets();
  await phoenix.refreshMarks();
  const actual = phoenix.forTime(now);
  const expected = loadCatalog("recorded");
  expect(actual.instruments).toEqual(expected.instruments);
  expect(actual.perps).toEqual(expected.perps.filter(({ mark }) => mark !== null));
  expect(phoenix.mark("BTC")).toMatchObject({ fetchedAt: now });
  expect(await phoenix.orderbook("NVDA")).toEqual(readFixture("phoenix-ob_NVDA.json"));

  const jupiter = new JupiterClient(undefined, { ...clock, fetch: async (input) => jupiterBody(new URL(String(input))) });
  await jupiter.crawl();
  const expectedOpen = expected.events.filter(({ status, closesAt, category }) => status === "open"
    && closesAt > now && category !== "sports").map((market) => ({ ...market, yesAsks: [], noAsks: [] }));
  expect(new Map(jupiter.events().map((market) => [market.marketId, market])))
    .toEqual(new Map(expectedOpen.map((market) => [market.marketId, market])));
  const id = Object.keys(thinBooks)[0]!;
  const quote = (await jupiter.refreshMarkets([id])).get(id);
  expect(quote?.market).toEqual(expected.events.find(({ marketId }) => marketId === id));
});

it("paces crawl, event details and quotes through the same limiter and honors Retry-After", async () => {
  const clock = makeClock();
  const calls: number[] = [];
  const jupiter = new JupiterClient(undefined, { ...clock, fetch: async (input) => {
    calls.push(clock.now() - now);
    if (calls.length === 2) return new Response(null, { status: 429, headers: { "retry-after": "20" } });
    return jupiterBody(new URL(String(input)));
  } });
  await Promise.all([jupiter.page("crypto"), jupiter.page("tech"), jupiter.page("finance")]);
  expect(calls).toEqual([0, 2_100]);
  clock.advance(19_999);
  await jupiter.page("crypto");
  expect(calls).toHaveLength(2);
  clock.advance(1);
  const first = await jupiter.page("crypto");
  const candidate = first?.markets.find(({ closesAt, status }) => closesAt > clock.now() && status === "open");
  expect(candidate).toBeDefined();
  await jupiter.refreshMarkets([candidate!.marketId], [candidate!]);
  expect(calls).toEqual([0, 2_100, 22_100, 24_200, 26_300]);
});

it("uses the keyed pacing when the environment has a key and backs off on 5xx", async () => {
  vi.stubEnv("JUPITER_API_KEY", "mock-key");
  const clock = makeClock();
  const calls: number[] = [];
  const jupiter = new JupiterClient(undefined, { ...clock, fetch: async (_input, init) => {
    expect(new Headers(init?.headers).get("x-api-key")).toBe("mock-key");
    calls.push(clock.now() - now);
    return calls.length === 2 ? new Response(null, { status: 503 }) : page([]);
  } });
  await jupiter.page("crypto");
  await jupiter.page("finance");
  await jupiter.page("sports");
  clock.advance(5_000);
  await jupiter.page("sports");
  expect(calls).toEqual([0, 1_000, 6_000]);
});

it("removes stale marks while preserving Phoenix instruments", async () => {
  const clock = makeClock();
  const phoenix = new PhoenixClient({ ...clock, fetch: async (input) => {
    return phoenixBody(new URL(String(input)).pathname, now);
  } });
  await phoenix.refreshMarkets();
  clock.advance(config.maxCatalogAgeMs);
  await phoenix.refreshMarks();
  expect(phoenix.forTime(clock.now()).perps.find(({ symbol }) => symbol === "BTC")?.mark).toBe(59_859_000_000n);
  expect(phoenix.forTime(clock.now()).asOf).toBe(now);
  clock.advance(1);
  expect(phoenix.forTime(clock.now()).perps).toEqual([]);
  expect(phoenix.forTime(clock.now()).instruments.some(({ symbol }) => symbol === "BTC")).toBe(true);
});

it.each([403, 451, 400])("latches a refusal (%i) for the process and suppresses cached legs", async (status) => {
  const clock = makeClock();
  const warnings = vi.fn();
  const db = new DatabaseSync(":memory:");
  let blocked = false;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (blocked) return status === 400
      ? Response.json({ error: { code: "GEO_BLOCKED" } }, { status })
      : new Response(null, { status });
    return url.hostname === "api.jup.ag" ? jupiterBody(url) : phoenixBody(url.pathname, now);
  });
  const options = { ...clock, fetch: fetcher, warn: warnings };
  const jupiter = new JupiterClient(db, options);
  const live = new LiveCatalogProvider(db, options);
  try {
    await jupiter.crawl();
    expect(jupiter.events().length).toBeGreaterThan(0);
    live.start();
    await vi.waitFor(() => expect(live.forTime(clock.now()).perps.length).toBeGreaterThan(0));
    blocked = true;
    const persisted = new LiveCatalogProvider(db, options);
    try {
      expect(persisted.forTime(clock.now()).events.length).toBeGreaterThan(0);
      const id = persisted.forTime(clock.now()).events[0]!.marketId;
      await persisted.refreshMarkets([id]);
      expect(persisted.forTime(clock.now()).events).toEqual([]);
      const before = fetcher.mock.calls.length;
      await persisted.refreshMarkets([id]);
      expect(fetcher.mock.calls).toHaveLength(before);
    } finally {
      await persisted.stop();
    }
    // A Phoenix refusal also discards previously usable marks.
    const phoenix = new PhoenixClient(options);
    blocked = false;
    await phoenix.refreshMarkets();
    await phoenix.refreshMarks();
    expect(phoenix.forTime(clock.now()).perps.length).toBeGreaterThan(0);
    blocked = true;
    await phoenix.orderbook("NVDA");
    await phoenix.refreshMarks();
    expect(phoenix.forTime(clock.now()).perps).toEqual([]);
    expect(warnings.mock.calls).toEqual([
      ["jupiter refused requests from this location"], ["phoenix refused requests from this location"],
    ]);
  } finally {
    await live.stop();
    db.close();
  }
});

it("walks offsets and preserves the last complete category after a failed page and restart", async () => {
  const clock = makeClock();
  const dir = mkdtempSync(join(tmpdir(), "focal-venues-"));
  const path = join(dir, "focal.sqlite");
  let db = new DatabaseSync(path);
  let broken = false;
  const offsets: string[] = [];
  const rows = fixtureEvents.filter(({ category, markets }) => category === "crypto" && markets.length);
  const opts = { ...clock, fetch: async (input: string | URL | Request) => {
    const query = new URL(String(input)).searchParams;
    if (query.get("category") !== "crypto") return page([]);
    const start = query.get("start")!;
    offsets.push(start);
    if (start === "0") return page(broken ? rows.slice(1, 2) : rows.slice(0, 1).concat({
      ...rows[0]!, eventId: "bad", markets: [{ marketId: "bad" }],
    }), true);
    return broken ? new Response(null, { status: 500 }) : page(rows.slice(1));
  } };
  try {
    const jupiter = new JupiterClient(db, opts);
    await jupiter.crawl();
    const original = jupiter.events();
    expect(original.length).toBeGreaterThan(0);
    expect(offsets).toEqual(["0", "100"]);
    clock.advance(jupiterCrawlIntervalMs);
    broken = true;
    await jupiter.crawl();
    expect(jupiter.events()).toEqual(original);
    expect(offsets).toEqual(["0", "100", "0", "100"]);
    expect(statSync(path).size).toBeLessThan(512 * 1_024);
    db.close();
    db = new DatabaseSync(path);
    expect(new LiveCatalogProvider(db, opts).forTime(clock.now()).events).toEqual(original);
  } finally {
    db.close();
    rmSync(dir, { recursive: true });
  }
});

it("preserves fixture offers while refreshing only the exact event market and three price templates", async () => {
  const clock = makeClock();
  const db = new DatabaseSync(":memory:");
  const calls: string[] = [];
  const opts = { ...clock, fetch: async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname !== "api.jup.ag") return phoenixBody(url.pathname, clock.now());
    if (/\/(markets|orderbook)\//.test(url.pathname)) {
      calls.push(url.pathname.replace("/prediction/v1", ""));
    }
    return jupiterBody(url);
  } };
  await new JupiterClient(db, opts).crawl();
  const provider = new LiveCatalogProvider(db, opts);
  const eventBelief: Belief = {
    ...base, messageIds: ["1"], kind: "event", claim: "November Unemployment Rate is 4.1%", topics: ["unemployment"], stance: "yes",
  };
  const priceBelief: Belief = { ...base, messageIds: ["1"], ...btc };
  const read = vi.fn(async (_belief, candidates: readonly EventMarket[]): Promise<MarketRelation[]> =>
    candidates.map(({ marketId, eventTitle, title }) => ({
      marketId, relation: eventTitle === "November Unemployment Rate" && title === "4.1%" ? "yes_if_true" : "unrelated",
    })));
  const roundTrips = (candidates: readonly string[]) =>
    candidates.flatMap((id) => [`/markets/${encodeURIComponent(id)}`, `/orderbook/${encodeURIComponent(id)}`]);
  try {
    provider.start();
    await vi.waitFor(() => expect(provider.forTime(clock.now()).perps.length).toBeGreaterThan(0));
    const retrieved = retrieveMarkets(eventBelief, provider.forTime(clock.now()).events, clock.now());
    expect(retrieved.length).toBeGreaterThan(1);
    const decideEvent = await provider.prepareBelief(eventBelief, read);
    expect(read).toHaveBeenCalledWith(eventBelief, retrieved, expect.any(Number));
    expect(calls).toEqual(roundTrips(["POLY-6937481"]));
    expect(decideEvent([], clock.now())).toMatchObject({
      kind: "offer", basket: { legs: [{ kind: "event", marketId: "POLY-6937481", outcome: "yes" }] },
    });
    expect(decideEvent([], clock.now() + config.maxCatalogAgeMs + 1)).toEqual({ kind: "none", reason: "no_market" });

    calls.length = 0;
    const decidePrice = await provider.prepareBelief(priceBelief, read);
    expect(calls).toEqual(roundTrips(["POLY-7425153", "POLY-7425155", "POLY-7425157"]));
    expect(decidePrice([], clock.now())).toMatchObject({
      kind: "offer", basket: { legs: [{ kind: "perp", symbol: "BTC" }] },
    });
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    await provider.stop();
    db.close();
  }
});

it("caps a complete event reading at four markets and skips conflicting events", async () => {
  const clock = makeClock();
  const db = new DatabaseSync(":memory:");
  const calls: string[] = [];
  const rows = ([
    ["conflict-a", "conflict", 500_000], ["conflict-b", "conflict", 500_000],
    ["partial", "partial", 500_000], ["fifth", "fifth", 550_000], ["fourth", "fourth", 540_000],
    ["third", "third", 530_000], ["second", "second", 520_000], ["first", "first", 510_000],
  ] as const).map(([marketId, eventId, price]) => ({
    marketId, eventId, title: marketId, status: "open",
    closeTime: now / 1_000 + 86_400,
    pricing: { buyYesPriceUsd: price, buyNoPriceUsd: price, sellNoPriceUsd: 500_000 },
  }));
  const events = [...new Set(rows.map(({ eventId }) => eventId))].map((eventId) => ({
    eventId, metadata: { title: "Inflation forecast" }, markets: rows.filter((row) => row.eventId === eventId),
  }));
  const opts = { ...clock, fetch: async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/events")) return page(url.searchParams.get("category") === "economics" ? events : []);
    const id = url.pathname.split("/").at(-1);
    if (url.pathname.includes("/orderbook/")) return Response.json({ yes_dollars: [["0.49", 100]] });
    const market = rows.find(({ marketId }) => marketId === id);
    if (!market) return new Response(null, { status: 404 });
    calls.push(market.marketId);
    return Response.json(market);
  } };
  const belief: Belief = {
    ...base, messageIds: ["1"], kind: "event", claim: "Inflation forecast", topics: ["inflation"], stance: "yes",
  };
  try {
    await new JupiterClient(db, opts).crawl();
    const live = new LiveCatalogProvider(db, opts);
    try {
      const decide = await live.prepareBelief(belief, async (_belief, candidates) => {
        expect(candidates).toHaveLength(rows.length);
        return candidates.map(({ marketId }) => ({
          marketId, relation: marketId === "partial" ? "partial" : marketId === "first" ? "no_if_true" : "yes_if_true",
        }));
      });
      expect(calls).toEqual(["first", "second", "third", "fourth"]);
      expect(decide([], clock.now())).toMatchObject({
        kind: "offer", basket: { legs: [{ marketId: "first", outcome: "no" }] },
      });

      calls.length = 0;
      const incomplete = await live.prepareBelief(belief, async () => [{ marketId: "first", relation: "no_if_true" }]);
      expect(calls).toEqual([]);
      expect(incomplete([], clock.now())).toEqual({ kind: "none", reason: "no_market" });
    } finally {
      await live.stop();
    }
  } finally {
    db.close();
  }
});

it("orders price refreshes by cached price, close, volume and market ID", async () => {
  const clock = makeClock();
  const db = new DatabaseSync(":memory:");
  const calls: string[] = [];
  const eventId = "btc-strikes";
  const rows = [
    { marketId: "charlie", price: 490_000, days: 3, volume: 20 },
    { marketId: "high-volume-earlier", price: 510_000, days: 2, volume: 100 },
    { marketId: "low-volume", price: 510_000, days: 3, volume: 10 },
    { marketId: "far-from-target", price: 550_000, days: 5, volume: 100 },
    { marketId: "bravo", price: 510_000, days: 3, volume: 20 },
    { marketId: "closest", price: 500_000, days: 1, volume: 1 },
  ].map(({ marketId, price, days, volume }, i) => ({
    marketId, eventId, title: String(60_000 + i), status: "open", closeTime: now / 1_000 + days * 86_400,
    pricing: { buyYesPriceUsd: price, sellYesPriceUsd: price - 10_000, volume },
  }));
  const event = {
    eventId, metadata: { title: "Will Bitcoin close above ___ end of December?" }, markets: rows,
  };
  const opts = { ...clock, fetch: async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname !== "api.jup.ag") return phoenixBody(url.pathname, clock.now());
    if (url.pathname.endsWith("/events")) return page(url.searchParams.get("category") === "crypto" ? [event] : []);
    if (url.pathname.includes("/orderbook/")) return Response.json({ no_dollars: [["0.5", 100]] });
    const market = rows.find(({ marketId }) => url.pathname.endsWith(`/${marketId}`));
    if (!market) return new Response(null, { status: 404 });
    calls.push(market.marketId);
    return Response.json(market);
  } };
  const provider = new LiveCatalogProvider(db, opts);
  try {
    provider.start();
    await vi.waitFor(() => {
      const snapshot = provider.forTime(clock.now());
      expect(snapshot.perps.length).toBeGreaterThan(0);
      expect(snapshot.events).toHaveLength(rows.length);
    });
    const read = vi.fn(async () => []);
    const belief: Belief = { ...base, messageIds: ["1"], ...btc };
    const decide = await provider.prepareBelief(belief, read);
    expect(calls).toEqual(["closest", "bravo", "charlie"]);
    expect(read).not.toHaveBeenCalled();
    const snapshot = provider.forTime(clock.now());
    const instrument = snapshot.instruments.find(({ symbol }) => symbol === "BTC")!;
    let fillable = snapshot.events.map((market) => ({ ...market, yesAsks: [{ price: 500_000n, contractsMicro: 100_000_000n }] }));
    for (const marketId of calls) {
      expect(matchEvent(fillable, instrument, belief.direction, belief.horizon, clock.now())?.marketId).toBe(marketId);
      fillable = fillable.filter((market) => market.marketId !== marketId);
    }
    expect(decide([], clock.now())).toMatchObject({
      kind: "offer", basket: { legs: [{ kind: "perp" }, { marketId: "closest" }] },
    });
  } finally {
    await provider.stop();
    db.close();
  }
});

it("hydrates only relevant sports events and makes their markets eligible for quote reads", async () => {
  const db = new DatabaseSync(":memory:");
  const clock = makeClock();
  const calls: string[] = [];
  const game = { eventId: "sport-1", category: "sports", metadata: { title: "Celtics vs. Knicks" } };
  const market = {
    marketId: "winner-1", eventId: game.eventId, title: "Celtics win", closeTime: (now + 86_400_000) / 1_000,
    pricing: { buyYesPriceUsd: 600_000, sellYesPriceUsd: 590_000 }, status: "open",
  };
  const opts = { ...clock, fetch: async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/prediction/v1", "");
    if (path === "/events") {
      if (url.searchParams.get("category") !== "sports") return page([]);
      expect(url.searchParams.get("includeMarkets")).toBe("false");
      return page([game, { ...game, eventId: "sport-2", metadata: { title: "Hawks vs. Lakers" } }]);
    }
    calls.push(path);
    if (path === "/events/sport-1") return Response.json({ ...game, markets: [market] });
    if (path === "/markets/winner-1") return Response.json(market);
    if (path === "/orderbook/winner-1") return Response.json({ no_dollars: [["invalid", 99], ["0.4", 200]] });
    return new Response(null, { status: 404 });
  } };
  try {
    await new JupiterClient(db, opts).crawl();
    const provider = new LiveCatalogProvider(db, opts);
    const belief: Belief = { ...base, messageIds: ["1"], kind: "event", claim: "Celtics win", topics: ["celtics"], stance: "yes" };
    const decide = await provider.prepareBelief(belief, async (_belief, [{ marketId } = { marketId: "" }]) =>
      [{ marketId, relation: "yes_if_true" }]);
    expect(decide([], clock.now()).kind).toBe("offer");
    expect(calls).toEqual(["/events/sport-1", "/markets/winner-1", "/orderbook/winner-1"]);
    await provider.stop();
  } finally {
    db.close();
  }
});

it("includes every Jupiter category in crawl requests", async () => {
  const clock = makeClock();
  const categories: string[] = [];
  const jupiter = new JupiterClient(undefined, { ...clock, fetch: async (input) => {
    const query = new URL(String(input)).searchParams;
    const category = query.get("category")!;
    expect(query.get("includeMarkets")).toBe(String(category !== "sports"));
    categories.push(category);
    return page([]);
  } });
  await jupiter.crawl();
  expect(categories).toEqual([...jupiterCategories]);
});

it("carries the curated spot tokens' fresh prices into the catalog and the offer", async () => {
  const db = new DatabaseSync(":memory:");
  const clock = makeClock();
  const wif = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
  const options = { ...clock, fetch: async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname !== "api.jup.ag") return phoenixBody(url.pathname, clock.now());
    if (url.pathname === "/price/v3") return Response.json({ [wif]: { usdPrice: 1.2345, decimals: 6 } });
    return jupiterBody(url);
  } };
  const provider = new LiveCatalogProvider(db, options, {
    phoenix: new PhoenixClient(options), events: new JupiterClient(db, options), spot: new SpotPriceClient(options),
  });
  try {
    provider.start();
    await vi.waitFor(() => expect(provider.forTime(clock.now()).spots?.find(({ mint }) => mint === wif)?.priceMicros).toBe(1_234_500n));
    const belief: Belief = {
      ...base, messageIds: ["1"], kind: "price", subject: "dogwifhat", ticker: "WIF", assetClass: "crypto", direction: "up",
    };
    const decide = await provider.prepareBelief(belief, async () => []);
    expect(decide([], clock.now())).toMatchObject({
      kind: "offer", basket: { legs: [{ kind: "spot", symbol: "WIF", mint: wif, entryPriceMicros: 1_234_500n, usdcMicros: 1_000_000n }] },
    });
  } finally {
    await provider.stop();
    db.close();
  }
  // A provider wired without the spot venue offers no spot tokens at all.
  const bare = new LiveCatalogProvider(undefined, options, { phoenix: new PhoenixClient(options), events: new JupiterClient(undefined, options) });
  expect(bare.forTime(clock.now())).not.toHaveProperty("spots");
  await bare.stop();
});
