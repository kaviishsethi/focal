// Jupiter's spot prices for the curated tokens: parsed strictly, served fresh, never past the catalog's age.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../src/basket/index.ts";
import { parseJupiterPrices, SPOT_TOKENS, spotToken, SpotPriceClient } from "../../src/venues/spot.ts";
import { now } from "../fixtures/load.ts";

const SOL = "So11111111111111111111111111111111111111112";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

beforeEach(() => vi.stubEnv("JUPITER_API_KEY", ""));
afterEach(() => vi.unstubAllEnvs());

function makeClock() {
  let time = now;
  return { advance: (ms: number) => { time += ms; }, now: () => time, sleep: async () => undefined };
}

describe("spotToken", () => {
  it("finds an allowlisted mint and nothing else", () => {
    expect(spotToken(SOL)?.symbol).toBe("SOL");
    expect(spotToken(USDC)).toBeUndefined();
    expect(spotToken("not a mint")).toBeUndefined();
  });
});

describe("parseJupiterPrices", () => {
  it("reads Price API v2's data map, in micro-USD rounded down", () => {
    expect(parseJupiterPrices({
      data: { [SOL]: { id: SOL, type: "derivedPrice", price: "72.5412349" }, [BONK]: { price: "0.0000219" } },
      timeTaken: 0.01,
    })).toEqual(new Map([[SOL, 72_541_234n], [BONK, 21n]]));
  });

  it("reads v3's top-level usdPrice rows too", () => {
    expect(parseJupiterPrices({ [WIF]: { usdPrice: 1.2345, priceChange24h: -3.1 } })).toEqual(new Map([[WIF, 1_234_500n]]));
  });

  it("leaves out any mint off the list and any price that isn't a positive decimal", () => {
    expect(parseJupiterPrices({
      data: {
        [USDC]: { price: "1" }, [SOL]: { price: "-1" }, [BONK]: { price: "0" }, [WIF]: { price: "abc" },
        [SPOT_TOKENS[1]!.mint]: { price: null }, [SPOT_TOKENS[2]!.mint]: null, [SPOT_TOKENS[3]!.mint]: { price: "0.0000001" },
      },
    })).toEqual(new Map());
    for (const body of [null, undefined, "prices", 7, [], { data: [] }]) expect(parseJupiterPrices(body)).toEqual(new Map());
  });
});

describe("SpotPriceClient", () => {
  const body = { data: { [SOL]: { price: "72.54" }, [WIF]: { price: "1.2345" } } };

  it("asks for every allowlisted mint once, keyed when the environment has a key", async () => {
    vi.stubEnv("JUPITER_API_KEY", "mock-key");
    const clock = makeClock();
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(body));
    const client = new SpotPriceClient({ ...clock, fetch: fetcher });
    await client.refresh();
    const [input, init] = fetcher.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe("https://api.jup.ag/price/v3");
    expect(url.searchParams.get("ids")?.split(",")).toEqual(SPOT_TOKENS.map(({ mint }) => mint));
    expect(new Headers(init?.headers).get("x-api-key")).toBe("mock-key");
    expect(client.forTime(now).map(({ symbol, priceMicros }) => [symbol, priceMicros]).filter(([, price]) => price !== null))
      .toEqual([["SOL", 72_540_000n], ["WIF", 1_234_500n]]);
  });

  it("sends no key header without one", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(body));
    await new SpotPriceClient({ ...makeClock(), fetch: fetcher }).refresh();
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).has("x-api-key")).toBe(false);
  });

  it("lists every token unpriced before its first read", () => {
    const client = new SpotPriceClient({ ...makeClock(), fetch: async () => Response.json(body) });
    expect(client.forTime(now)).toEqual(SPOT_TOKENS.map((token) => ({ ...token, priceMicros: null })));
  });

  it("keeps the last good price through a failed read, then lets it age out", async () => {
    const clock = makeClock();
    let failing = false;
    const client = new SpotPriceClient({
      ...clock, warn: () => undefined,
      fetch: async () => (failing ? new Response(null, { status: 503 }) : Response.json(body)),
    });
    await client.refresh();
    failing = true;
    clock.advance(config.maxCatalogAgeMs);
    await client.refresh();
    expect(client.forTime(clock.now()).find(({ symbol }) => symbol === "SOL")?.priceMicros).toBe(72_540_000n);
    clock.advance(1);
    expect(client.forTime(clock.now()).every(({ priceMicros }) => priceMicros === null)).toBe(true);
  });

  it("updates only the tokens a read prices", async () => {
    const clock = makeClock();
    let reply: unknown = body;
    const client = new SpotPriceClient({ ...clock, fetch: async () => Response.json(reply) });
    await client.refresh();
    clock.advance(config.maxCatalogAgeMs);
    reply = { data: { [SOL]: { price: "80" } } };
    await client.refresh();
    clock.advance(1);
    const prices = new Map(client.forTime(clock.now()).map(({ symbol, priceMicros }) => [symbol, priceMicros]));
    expect(prices.get("SOL")).toBe(80_000_000n);
    expect(prices.get("WIF")).toBeNull();
  });

  it("serves no price once Jupiter refuses this location", async () => {
    const clock = makeClock();
    let blocked = false;
    const warn = vi.fn();
    const client = new SpotPriceClient({
      ...clock, warn, fetch: async () => (blocked ? new Response(null, { status: 451 }) : Response.json(body)),
    });
    await client.refresh();
    blocked = true;
    await client.refresh();
    expect(client.refused).toBe(true);
    expect(client.forTime(clock.now()).every(({ priceMicros }) => priceMicros === null)).toBe(true);
    expect(warn).toHaveBeenCalledWith("jupiter price refused requests from this location");
  });

  it("sends nothing once stopped", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(body));
    const client = new SpotPriceClient({ ...makeClock(), fetch: fetcher });
    client.stop();
    await client.refresh();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
