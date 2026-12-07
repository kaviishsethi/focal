import { z } from "zod";
import { MICRO_PER_USD } from "./config.ts";
import { decimalToMicro } from "./money.ts";
import type { AssetClass, Ask, EventMarket, Instrument, PerpMarket } from "./types.ts";

const assetClasses: Record<string, AssetClass> = { equities: "equity", crypto: "crypto", commodities: "commodity" };

const phoenixIdentity = z.object({
  symbol: z.string().min(1),
  metadata: z.object({
    name: z.string().min(1).nullish(),
    // Phoenix leaves FX markets (EURUSD, GBPUSD, USDJPY) without a class.
    assetClass: z.string().nullish(),
    logoUri: z.string().url().nullish(),
    description: z.string().min(1).nullish(),
    displayColor: z.string().min(1).nullish(),
    earningsDates: z.array(z.string()).nullish(),
    circulatingSupply: z.number().nonnegative().nullish(),
  }),
});

const phoenixMarket = z.object({
  symbol: z.string(),
  marketStatus: z.string(),
  baseLotsDecimals: z.int().nonnegative().max(255),
  tickSize: z.int().positive(),
  takerFee: z.number().nonnegative(),
  isolatedOnly: z.boolean(),
  leverageTiers: z.array(z.object({ maxLeverage: z.number().int().positive() })).optional(),
});

const phoenixMarks = z.array(z.object({
  symbol: z.string(),
  markPrice: z.object({ price: z.number().nonnegative() }),
}));

// Rows are validated one at a time, so one bad row (PUMP's negative lot decimals) costs only that row.
export function parsePhoenixMarkets(
  markets: unknown, marks: unknown,
): { instruments: Instrument[]; perps: PerpMarket[] } {
  const markBySymbol = new Map(phoenixMarks.parse(marks).map(({ symbol, markPrice }) =>
    [symbol, decimalToMicro(markPrice.price)] as const));
  const instruments: Instrument[] = [];
  const perps: PerpMarket[] = [];
  for (const row of z.array(z.unknown()).parse(markets)) {
    const identity = phoenixIdentity.safeParse(row);
    if (!identity.success) continue;
    const { symbol, metadata } = identity.data;
    const assetClass = metadata.assetClass == null ? "fx" : assetClasses[metadata.assetClass];
    if (assetClass === undefined || instruments.some((instrument) => instrument.symbol === symbol)) continue;
    instruments.push({
      symbol,
      name: metadata.name ?? null,
      assetClass,
      ...(metadata.logoUri ? { logoUri: metadata.logoUri } : {}),
      ...(metadata.description ? { description: metadata.description } : {}),
      ...(metadata.displayColor ? { displayColor: metadata.displayColor } : {}),
      ...(metadata.earningsDates?.length ? { earningsDates: metadata.earningsDates } : {}),
      ...(metadata.circulatingSupply != null ? { circulatingSupply: metadata.circulatingSupply } : {}),
    });

    const market = phoenixMarket.safeParse(row);
    if (!market.success) continue;
    const { leverageTiers, ...rest } = market.data;
    const maxLeverage = leverageTiers?.[0]?.maxLeverage;
    perps.push({
      ...rest,
      ...(maxLeverage !== undefined ? { maxLeverage } : {}),
      takerFee: decimalToMicro(market.data.takerFee),
      mark: markBySymbol.get(symbol) ?? null,
    });
  }
  return { instruments, perps };
}

const price = z.int().nonnegative();
const jupiterEvents = z.object({
  data: z.array(z.object({
    eventId: z.string(),
    category: z.string().nullish(),
    metadata: z.object({ title: z.string() }),
    markets: z.array(z.object({
      marketId: z.string(),
      eventId: z.string().optional(),
      title: z.string(),
      status: z.string(),
      // Rules are flat in Get Market Details (prediction_events-and-markets.md) and under metadata in the app guide's
      // Market type (guides_how-to-build-a-prediction-market-app-on-solana.md); the flat field wins.
      rulesPrimary: z.string().nullish(),
      rulesSecondary: z.string().nullish(),
      metadata: z.object({ rulesPrimary: z.string().nullish(), rulesSecondary: z.string().nullish() }).nullish(),
      closeTime: z.int().nonnegative().max(8_640_000_000_000).nullish(),
      pricing: z.object({
        buyYesPriceUsd: price.nullable(),
        sellYesPriceUsd: price.nullish(),
        buyNoPriceUsd: price.nullish(),
        sellNoPriceUsd: price.nullish(),
        volume: z.number().nonnegative().default(0),
      }),
    })),
  })),
});

const level = z.tuple([z.string(), z.number().nonnegative()]);
const jupiterBook = z.object({
  yes_dollars: z.array(level).default([]),
  no_dollars: z.array(level).default([]),
});

// A resting bid on one outcome at p is available to a buyer of the other outcome at $1 minus p.
export function parseJupiterAsks(book: unknown): { yes: Ask[]; no: Ask[] } {
  const asks = (bids: readonly (readonly [string, number])[]) => bids.flatMap(([bid, quantity]) => {
    const price = MICRO_PER_USD - decimalToMicro(bid);
    const contractsMicro = decimalToMicro(quantity);
    return price > 0n && price < MICRO_PER_USD && contractsMicro > 0n ? [{ price, contractsMicro }] : [];
  }).sort((a, b) => a.price < b.price ? -1 : a.price > b.price ? 1 : 0);
  const parsed = jupiterBook.parse(book);
  return { yes: asks(parsed.no_dollars), no: asks(parsed.yes_dollars) };
}

// A marketId listed twice is ambiguous, so every row with it is dropped.
export function parseJupiterMarkets(events: unknown, books: ReadonlyMap<string, unknown>): EventMarket[] {
  const toPrice = (value: number | null | undefined) => value == null ? null : BigInt(value);
  const parsed = jupiterEvents.parse(events).data;
  const seen = new Map<string, number>();
  for (const { marketId } of parsed.flatMap((event) => event.markets)) seen.set(marketId, (seen.get(marketId) ?? 0) + 1);
  for (const [marketId, count] of seen) {
    if (count > 1) console.warn("jupiter market dropped: duplicate marketId", { marketId });
  }
  return parsed.flatMap((event) =>
    event.markets.flatMap((market) => {
      if (market.closeTime == null || seen.get(market.marketId) !== 1
        || (market.eventId !== undefined && market.eventId !== event.eventId)) return [];
      const asks = books.has(market.marketId) ? parseJupiterAsks(books.get(market.marketId)) : { yes: [], no: [] };
      const rulesPrimary = (market.rulesPrimary ?? market.metadata?.rulesPrimary)?.trim() ?? null;
      const rulesSecondary = (market.rulesSecondary ?? market.metadata?.rulesSecondary)?.trim() ?? null;
      return [{
        marketId: market.marketId,
        eventId: market.eventId ?? event.eventId,
        category: event.category ?? null,
        eventTitle: event.metadata.title,
        title: market.title,
        rules: [rulesPrimary, rulesSecondary].filter(Boolean).join("\n") || null,
        rulesPrimary,
        rulesSecondary,
        status: market.status,
        closesAt: market.closeTime * 1_000,
        buyYesPriceUsd: toPrice(market.pricing.buyYesPriceUsd),
        sellYesPriceUsd: toPrice(market.pricing.sellYesPriceUsd),
        buyNoPriceUsd: toPrice(market.pricing.buyNoPriceUsd),
        sellNoPriceUsd: toPrice(market.pricing.sellNoPriceUsd),
        volume: market.pricing.volume,
        yesAsks: asks.yes,
        noAsks: asks.no,
      }];
    }));
}
