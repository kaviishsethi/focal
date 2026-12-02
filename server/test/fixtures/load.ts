import { readFileSync } from "node:fs";
import { parseJupiterMarkets, parsePhoenixMarkets } from "../../src/basket/index.ts";
import type { Catalog } from "../../src/basket/index.ts";

export const now = Date.parse("2026-12-02T01:00:00Z");

export function readFixture(file: string): unknown {
  return JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
}

export function loadCatalog(includeConstructedBooks: boolean): Catalog {
  const thin = readFixture("jupiter-thin-book.json") as Record<string, unknown>;
  const constructed = includeConstructedBooks
    ? readFixture("jupiter-demo-books.constructed.json") as Record<string, unknown>
    : {};
  return {
    asOf: now,
    perps: parsePhoenixMarkets(readFixture("phoenix-markets.json"), readFixture("phoenix-marks.json")),
    events: parseJupiterMarkets(
      readFixture("jupiter-events.json"),
      new Map(Object.entries({ ...thin, ...constructed })),
    ),
  };
}
