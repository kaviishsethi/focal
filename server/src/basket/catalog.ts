import { z } from "zod";
import { assets, MICRO_PER_USD } from "./config.ts";
import type { AssetSymbol } from "./config.ts";
import { decimalToMicro } from "./money.ts";
import type { EventMarket, PerpMarket, YesAsk } from "./types.ts";

const phoenixMarkets = z.array(z.object({
  symbol: z.string(),
  marketStatus: z.string(),
  baseLotsDecimals: z.int().nonnegative().max(255),
  tickSize: z.int().positive(),
  takerFee: z.number().nonnegative(),
  isolatedOnly: z.boolean(),
}));

const phoenixMarks = z.array(z.object({
  symbol: z.string(),
  markPrice: z.object({ price: z.number().nonnegative() }),
}));

export function parsePhoenixMarkets(markets: unknown, marks: unknown): PerpMarket[] {
  const markBySymbol = new Map(phoenixMarks.parse(marks).map(({ symbol, markPrice }) =>
    [symbol, decimalToMicro(markPrice.price)] as const));
  return phoenixMarkets.parse(markets).flatMap((market) => {
    if (!Object.hasOwn(assets, market.symbol)) return [];
    const symbol = market.symbol as AssetSymbol;
    return [{
      ...market,
      symbol,
      takerFee: decimalToMicro(market.takerFee),
      mark: markBySymbol.get(symbol) ?? null,
    }];
  });
}

const jupiterEvents = z.object({
  data: z.array(z.object({
    eventId: z.string(),
    metadata: z.object({ title: z.string() }),
    markets: z.array(z.object({
      marketId: z.string(),
      eventId: z.string(),
      title: z.string(),
      status: z.string(),
      closeTime: z.int().nonnegative().max(8_640_000_000_000),
      pricing: z.object({
        buyYesPriceUsd: z.int().nonnegative().nullable(),
        volume: z.number().nonnegative(),
      }),
    })),
  })),
});

const jupiterBook = z.object({
  no_dollars: z.array(z.tuple([z.string(), z.number().nonnegative()])),
});

export function parseJupiterYesAsks(book: unknown): YesAsk[] {
  // A resting NO bid at p is available to a YES buyer at $1 minus p.
  return jupiterBook.parse(book).no_dollars.flatMap(([bid, quantity]) => {
    const price = MICRO_PER_USD - decimalToMicro(bid);
    const contractsMicro = decimalToMicro(quantity);
    return price > 0n && price < MICRO_PER_USD && contractsMicro > 0n
      ? [{ price, contractsMicro }]
      : [];
  }).sort((a, b) => a.price < b.price ? -1 : a.price > b.price ? 1 : 0);
}

export function parseJupiterMarkets(events: unknown, books: ReadonlyMap<string, unknown>): EventMarket[] {
  return jupiterEvents.parse(events).data.flatMap((event) =>
    event.markets.filter((market) => market.eventId === event.eventId).map((market) => ({
      marketId: market.marketId,
      eventId: market.eventId,
      eventTitle: event.metadata.title,
      title: market.title,
      status: market.status,
      closesAt: market.closeTime * 1_000,
      buyYesPriceUsd: market.pricing.buyYesPriceUsd === null ? null : BigInt(market.pricing.buyYesPriceUsd),
      volume: market.pricing.volume,
      yesAsks: books.has(market.marketId) ? parseJupiterYesAsks(books.get(market.marketId)) : [],
    })));
}
