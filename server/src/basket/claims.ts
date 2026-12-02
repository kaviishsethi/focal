import { config } from "./config.ts";
import { bySidePrice, inWindow, isOpenEvent, quoteClaim, sidePrice } from "./event.ts";
import type { EventBelief, EventLeg, EventMarket, MarketRelation, Outcome } from "./types.ts";

const stopwords = new Set<string>(config.retrieval.stopwords);

// Lowercase words without punctuation or stopwords; a plural "s" is folded so "cuts" meets "cut".
export function words(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).flatMap((word) => {
    if (word === "" || stopwords.has(word) || (word.length === 1 && !/\d/.test(word))) return [];
    return [word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word];
  }));
}

export function retrieveMarkets(belief: EventBelief, events: readonly EventMarket[], now: number): EventMarket[] {
  const query = words([belief.claim, ...belief.topics].join(" "));
  return events.flatMap((market) => {
    if (!isOpenEvent(market, now)) return [];
    const text = words(`${market.eventTitle} ${market.title}`);
    const score = [...query].filter((word) => text.has(word)).length;
    return score > 0 ? [{ market, score }] : [];
  }).sort((a, b) => b.score - a.score
    || (a.market.marketId < b.market.marketId ? -1 : a.market.marketId > b.market.marketId ? 1 : 0))
    .slice(0, config.retrieval.candidates)
    .map(({ market }) => market);
}

export function claimWindow(belief: EventBelief): { min: number; max: number } {
  return belief.horizon === "unspecified" ? config.claimUnspecified : config.horizons[belief.horizon];
}

// Code turns the model's relations into one leg: exact relations only, inside the window, passing every check.
export function matchClaim(
  belief: EventBelief, events: readonly EventMarket[], relations: readonly MarketRelation[], now: number,
): EventLeg | null {
  const candidates = new Map(retrieveMarkets(belief, events, now).map((market) => [market.marketId, market]));
  const readings = new Map<string, MarketRelation["relation"][]>();
  for (const { marketId, relation } of relations) {
    if (candidates.has(marketId)) readings.set(marketId, [...readings.get(marketId) ?? [], relation]);
  }
  const exact = [...readings].flatMap(([marketId, read]) => {
    const market = candidates.get(marketId);
    const [relation] = read;
    // A market read two ways is a market the model was unsure of.
    if (!market || read.length !== 1 || (relation !== "yes_if_true" && relation !== "no_if_true")) return [];
    return [{ market, relation }];
  });
  // Two exact readings inside one event mean mutually exclusive outcomes were both read as the claim.
  const perEvent = new Map<string, number>();
  for (const { market } of exact) perEvent.set(market.eventId, (perEvent.get(market.eventId) ?? 0) + 1);

  const window = claimWindow(belief);
  const options = exact.flatMap(({ market, relation }) => {
    const outcome: Outcome = (relation === "yes_if_true") === (belief.stance === "yes") ? "yes" : "no";
    const price = sidePrice(market, outcome);
    return perEvent.get(market.eventId) === 1 && price !== null && inWindow(market, window, now)
      ? [{ market, outcome, price }] : [];
  }).sort(bySidePrice);

  for (const { market, outcome } of options) {
    const leg = quoteClaim(market, outcome);
    if (leg) return leg;
  }
  return null;
}
