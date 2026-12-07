import { config } from "./config.ts";
import { bySidePrice, inWindow, isOpenEvent, quoteClaim, sidePrice } from "./event.ts";
import type { EventBelief, EventLeg, EventMarket, MarketRelation, Outcome } from "./types.ts";

const stopwords = new Set<string>(config.retrieval.stopwords);

// Lowercase words without punctuation or stopwords; a plural "s" is folded so "cuts" meets "cut". Decimals stay whole,
// so "4.4%" is "4.4" and never meets "4.2".
export function words(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/\p{Nd}+(?:\.\p{Nd}+)+|[\p{L}\p{N}]+/gu) ?? []).flatMap((word) => {
    if (stopwords.has(word) || (word.length === 1 && !/\d/.test(word))) return [];
    return [word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word];
  }));
}

// The best-scoring open markets, at most a few per event so one big event can't crowd out the rest.
export function retrieveMarkets(belief: EventBelief, events: readonly EventMarket[], now: number): EventMarket[] {
  const query = words([belief.claim, ...belief.topics].join(" "));
  const scored = events.flatMap((market) => {
    if (!isOpenEvent(market, now)) return [];
    const text = words(`${market.eventTitle} ${market.title}`);
    const score = [...query].filter((word) => text.has(word)).length;
    return score > 0 ? [{ market, score }] : [];
  }).sort((a, b) => b.score - a.score
    || b.market.volume - a.market.volume
    || (a.market.marketId < b.market.marketId ? -1 : a.market.marketId > b.market.marketId ? 1 : 0));
  const perEvent = new Map<string, number>();
  const candidates: EventMarket[] = [];
  for (const { market } of scored) {
    if (candidates.length === config.retrieval.candidates) break;
    const taken = perEvent.get(market.eventId) ?? 0;
    if (taken === config.retrieval.perEvent) continue;
    perEvent.set(market.eventId, taken + 1);
    candidates.push(market);
  }
  return candidates;
}

// A complete reading gives exactly one relation for every candidate and nothing else.
export function isCompleteReading(candidates: readonly EventMarket[], relations: readonly MarketRelation[]): boolean {
  const ids = new Set(candidates.map((market) => market.marketId));
  const read = new Set(relations.map((relation) => relation.marketId));
  return ids.size === candidates.length && relations.length === candidates.length && read.size === relations.length
    && [...read].every((marketId) => ids.has(marketId));
}

// A year after the one the belief was said in, named in its claim or quote.
function namesLaterYear({ claim, quote, at }: EventBelief): boolean {
  const said = new Date(at).getUTCFullYear();
  return [...`${claim} ${quote}`.matchAll(/(?<!\d)20\d\d(?!\d)/g)].some(([year]) => Number(year) > said);
}

export function claimWindow(belief: EventBelief): { min: number; max: number } {
  const { min, max } = belief.horizon === "unspecified" ? config.claimUnspecified : config.horizons[belief.horizon];
  const longDated = belief.horizon === "months" || namesLaterYear(belief);
  return { min, max: longDated ? Math.max(max, config.claimLongDatedMax) : max };
}

export function rankClaimMarkets(
  belief: EventBelief, candidates: readonly EventMarket[], relations: readonly MarketRelation[], now: number,
): { market: EventMarket; outcome: Outcome; price: bigint | null }[] {
  if (!isCompleteReading(candidates, relations)) return [];
  const byId = new Map(candidates.map((market) => [market.marketId, market]));
  const exact = relations.flatMap(({ marketId, relation }) => {
    const market = byId.get(marketId);
    return market && (relation === "yes_if_true" || relation === "no_if_true") ? [{ market, relation }] : [];
  });
  // Two exact readings inside one event mean mutually exclusive outcomes were both read as the claim: drop the event.
  const perEvent = new Map<string, number>();
  for (const { market } of exact) perEvent.set(market.eventId, (perEvent.get(market.eventId) ?? 0) + 1);

  const window = claimWindow(belief);
  return exact.flatMap(({ market, relation }) => {
    const outcome: Outcome = (relation === "yes_if_true") === (belief.stance === "yes") ? "yes" : "no";
    return perEvent.get(market.eventId) === 1 && inWindow(market, window, now)
      ? [{ market, outcome, price: sidePrice(market, outcome) }] : [];
  }).sort(bySidePrice);
}

// A missing, extra or repeated relation means the read failed, so there is no leg.
export function matchClaim(
  belief: EventBelief, events: readonly EventMarket[], relations: readonly MarketRelation[], now: number,
): EventLeg | null {
  const candidates = retrieveMarkets(belief, events, now);
  for (const { market, outcome } of rankClaimMarkets(belief, candidates, relations, now)) {
    const leg = quoteClaim(market, outcome);
    if (leg) return leg;
  }
  return null;
}
