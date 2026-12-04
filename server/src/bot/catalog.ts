import type { Belief, Catalog, EventBelief, EventMarket, MarketRelation, OfferDecision, PastOffer } from "../basket/index.ts";
import { loadCatalog } from "../../test/fixtures/load.ts";

export type ReadMarkets = (belief: EventBelief, candidates: readonly EventMarket[], now: number) => Promise<MarketRelation[]>;

export type PreparedOffer = (history: readonly PastOffer[], now: number) => OfferDecision;

export interface CatalogProvider {
  forTime(now: number): Catalog;
  prepareBelief?(belief: Belief, readMarkets: ReadMarkets): Promise<PreparedOffer>;
}

export function recordedCatalog(): CatalogProvider {
  const { instruments, perps, events } = loadCatalog("quoted");
  return { forTime: (now) => ({ asOf: now, instruments, perps, events }) };
}
