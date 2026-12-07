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
// Requires at least one direct word overlap in the title/eventTitle; also rewards monetary/rate synonyms
// (e.g. "holds rates" ↔ "Fed Decision ... No change") and bounded primary-rules overlap so high-volume
// decision markets aren't crowded out by lower-volume derivative markets.
export function retrieveMarkets(belief: EventBelief, events: readonly EventMarket[], now: number): EventMarket[] {
  const query = words([belief.claim, ...belief.topics].join(" "));
  const expanded = new Set(query);
  if (query.has("hold") || query.has("unchanged") || query.has("pause") || query.has("keep")) {
    expanded.add("change");
    expanded.add("decision");
  }
  if (query.has("rate") || query.has("fomc") || query.has("meeting")) {
    expanded.add("decision");
  }
  const scored = events.flatMap((market) => {
    if (!isOpenEvent(market, now)) return [];
    const text = words(`${market.eventTitle} ${market.title}`);
    const titleExact = [...query].filter((word) => text.has(word)).length;
    if (titleExact === 0) return [];
    const titleExpanded = [...expanded].filter((word) => text.has(word)).length;
    const ruleWords = market.rulesPrimary ? words(market.rulesPrimary) : null;
    const ruleExtra = ruleWords ? [...query].filter((word) => !text.has(word) && ruleWords.has(word)).length : 0;
    const score = titleExact * 4 + (titleExpanded - titleExact) * 3 + Math.min(ruleExtra, 2);
    return [{ market, score }];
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

const monthName = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/i;

export function claimWindow(belief: EventBelief): { min: number; max: number } {
  const { min, max } = belief.horizon === "unspecified" ? config.claimUnspecified : config.horizons[belief.horizon];
  const longDated = belief.horizon === "months" || namesLaterYear(belief);
  const namedMonth = belief.horizon === "weeks" && monthName.test(`${belief.claim} ${belief.quote}`);
  return {
    min,
    max: longDated ? Math.max(max, config.claimLongDatedMax) : namedMonth ? Math.max(max, config.claimUnspecified.max) : max,
  };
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
