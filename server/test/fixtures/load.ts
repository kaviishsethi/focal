import { readFileSync } from "node:fs";
import { parseJupiterMarkets, parsePhoenixMarkets } from "../../src/basket/index.ts";
import type { Catalog } from "../../src/basket/index.ts";

export const now = Date.parse("2026-12-02T01:00:00Z");

// Constructed depth for the demo catalog: this many contracts at each quoted buy price.
const quotedDepth = 100;

export function readFixture(file: string): unknown {
  return JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
}

interface FixtureEvents {
  data: { markets: { marketId: string; pricing: { buyYesPriceUsd: number | null; buyNoPriceUsd?: number | null } }[] }[];
}

function quotedBooks(events: FixtureEvents): Record<string, unknown> {
  const decimal = (micro: number) => `0.${String(micro).padStart(6, "0")}`;
  return Object.fromEntries(events.data.flatMap((event) => event.markets.map(({ marketId, pricing }) => {
    const { buyYesPriceUsd: yes, buyNoPriceUsd: no } = pricing;
    // A YES ask at p is a resting NO bid at $1 minus p, and the other way round.
    return [marketId, {
      no_dollars: yes ? [[decimal(1_000_000 - yes), quotedDepth]] : [],
      yes_dollars: no ? [[decimal(1_000_000 - no), quotedDepth]] : [],
    }];
  })));
}

/**
 * Books: "recorded" uses only the recorded thin NVDA book; "explicit" adds the hand-built test books;
 * "quoted" gives every other market constructed depth at its quoted prices, for the bot and CLI demo only.
 */
export function loadCatalog(books: "recorded" | "explicit" | "quoted"): Catalog {
  const events = readFixture("jupiter-catalog.json") as FixtureEvents;
  const thin = readFixture("jupiter-thin-book.json") as Record<string, unknown>;
  const constructed = books === "explicit"
    ? readFixture("jupiter-demo-books.constructed.json") as Record<string, unknown>
    : books === "quoted" ? quotedBooks(events) : {};
  return {
    asOf: now,
    ...parsePhoenixMarkets(readFixture("phoenix-markets.json"), readFixture("phoenix-marks.json")),
    events: parseJupiterMarkets(events, new Map(Object.entries({ ...constructed, ...thin }))),
  };
}
