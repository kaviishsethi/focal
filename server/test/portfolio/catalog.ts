// The recorded Phoenix and Jupiter catalog with constructed marks: the recording has marks for six symbols only
// (fixtures/README.md), so every other perp gets a constructed mark here, as the live venues would give it one: a
// dollar per lot (Phoenix sizes a market's lots to its price, so $1 a unit at 0 lot decimals, $100,000 at 5).
// fedHold is a constructed Jupiter market priced inside the event band, for event hedges.
import type { Catalog, EventMarket } from "../../src/basket/index.ts";
import { MICRO_PER_CENT, MICRO_PER_USD } from "../../src/basket/config.ts";
import type { BeliefClient } from "../../src/reader/reader.ts";
import { loadCatalog, now } from "../fixtures/load.ts";

export { now };

const day = 24 * 60 * 60 * 1_000;

/** A priceable claim market: YES at `yesCents`, NO at the rest, a cent of spread and $500 of depth each side. */
export function claimMarket(override: Partial<EventMarket> & Pick<EventMarket, "marketId" | "eventTitle" | "title">, yesCents = 40n): EventMarket {
  const yes = yesCents * MICRO_PER_CENT;
  const no = 100n * MICRO_PER_CENT - yes;
  return {
    eventId: `${override.marketId}-event`, category: "economics", rules: "Resolves on the official announcement.",
    rulesPrimary: "Resolves on the official announcement.", rulesSecondary: null, status: "open", closesAt: now + 20 * day,
    buyYesPriceUsd: yes, sellYesPriceUsd: yes - MICRO_PER_CENT, buyNoPriceUsd: no + MICRO_PER_CENT, sellNoPriceUsd: no,
    volume: 10_000,
    yesAsks: [{ price: yes, contractsMicro: 500n * MICRO_PER_USD }],
    noAsks: [{ price: no + MICRO_PER_CENT, contractsMicro: 500n * MICRO_PER_USD }],
    ...override,
  };
}

export const fedHold = claimMarket({ marketId: "fed-dec-hold", eventId: "fed-dec", eventTitle: "Fed Decision in December?", title: "No change" });

/** The recorded catalog, every perp marked, plus the constructed Fed market. */
export function liveCatalog(override: (catalog: Catalog) => Catalog = (catalog) => catalog): Catalog {
  const recorded = loadCatalog("quoted");
  return override({
    ...recorded,
    perps: recorded.perps.map((perp) => (perp.mark === null ? { ...perp, mark: 10n ** BigInt(perp.baseLotsDecimals) * MICRO_PER_USD } : perp)),
    events: [...recorded.events, fedHold],
  });
}

/** A model client that answers once with `output` as its JSON, recording what it was asked. */
export function modelReturning(output: unknown) {
  const calls: { body: Record<string, unknown>; options: Record<string, unknown> }[] = [];
  const create = async (body: Record<string, unknown>, options: Record<string, unknown>) => {
    calls.push({ body, options });
    return { status: "completed", output: [], output_text: JSON.stringify(output), usage: null };
  };
  return { client: { responses: { create } } as unknown as BeliefClient, calls };
}

/** A model client whose call fails, as a timeout would. */
export function modelFailing(message = "Request timed out.") {
  const create = async () => {
    throw new Error(message);
  };
  return { responses: { create } } as unknown as BeliefClient;
}
