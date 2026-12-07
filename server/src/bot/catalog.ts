import { config } from "../basket/config.ts";
import type { Basket, Belief, Catalog, EventBelief, EventMarket, MarketRelation, OfferDecision, PastOffer } from "../basket/index.ts";
import { loadCatalog } from "../../test/fixtures/load.ts";

export type ReadMarkets = (belief: EventBelief, candidates: readonly EventMarket[], now: number) => Promise<MarketRelation[]>;

export type PreparedOffer = (history: readonly PastOffer[], now: number) => OfferDecision;

export interface CatalogProvider {
  forTime(now: number): Catalog;
  prepareBelief?(belief: Belief, readMarkets: ReadMarkets): Promise<PreparedOffer>;
  refreshMarkets?(marketIds: readonly string[], candidates?: readonly EventMarket[]): Promise<Map<string, { market: EventMarket; asOf: number }>>;
}

/**
 * Returns a catalog snapshot with live orderbook depth refreshed for any event legs in `basket`
 * (e.g. before quoting a fade), falling back cleanly to `catalog.forTime(now)` when no refresh is needed.
 */
export async function catalogWithFreshEvents(
  catalog: CatalogProvider,
  basket: Basket,
  now: number,
): Promise<{ catalog: Catalog; now: number }> {
  const base = catalog.forTime(now);
  const eventIds = [...new Set(basket.legs.flatMap((leg) => (leg.kind === "event" ? [leg.marketId] : [])))];
  if (!eventIds.length || !catalog.refreshMarkets) return { catalog: base, now };
  const candidates = eventIds.flatMap((id) => {
    const market = base.events.find((candidate) => candidate.marketId === id);
    return market ? [market] : [];
  });
  let quotes: Map<string, { market: EventMarket; asOf: number }>;
  try {
    quotes = await catalog.refreshMarkets(eventIds, candidates);
  } catch {
    return { catalog: base, now };
  }
  const at = quotes.size ? Math.max(now, ...[...quotes.values()].map((quote) => quote.asOf)) : now;
  const latest = catalog.forTime(at);
  let asOf = latest.asOf;
  const events = latest.events.map((market) => {
    const quote = quotes.get(market.marketId);
    if (!quote || at - quote.asOf > config.maxCatalogAgeMs) return market;
    asOf = Math.min(asOf, quote.asOf);
    return quote.market;
  });
  return { catalog: { ...latest, asOf, events }, now: at };
}

export function recordedCatalog(): CatalogProvider {
  const { instruments, perps, events } = loadCatalog("quoted");
  return { forTime: (now) => ({ asOf: now, instruments, perps, events }) };
}
