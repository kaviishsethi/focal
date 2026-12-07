// A fade: the other side of a card, quoted fresh. Every leg flips, by code alone: a perp long goes
// short (and short long), one lot at the fresh mark; an event leg takes the opposite outcome of the
// same market under the same rules, quoted from the fresh book. A call sizes it like any card.
// Every belief flips with it (up/down, yes/no), a thesis's parts too, and each leg keeps the part it
// backs, so whatever reads the basket reads the side it holds.
//
// A faded basket carries no instruments. Execution's requote then reprices each event leg as the
// card worded it, on its own outcome, and each perp from its flipped belief's direction. Nothing that
// needs an instrument (offer keys, a card's rendering) ever reads a faded basket.
//
// A spot buy can't be sold short, so its other side is a short of the same asset's Phoenix perp
// (spotPerpSymbol), one lot at the fresh mark. A spot token with no such perp, or one Phoenix isn't
// quoting, is left out; a part left with no legs at all means there's no other side to offer.
import { config } from "./config.ts";
import { isOpenEvent, quoteClaim, rulesHash } from "./event.ts";
import { isEligiblePerp, quotePerp } from "./perp.ts";
import { spotPerpSymbol } from "./spot.ts";
import { partOf } from "./thesis.ts";
import type { Basket, Belief, Catalog, Leg, RequoteDecision } from "./types.ts";

function flipBelief(belief: Belief): Belief {
  return belief.kind === "price"
    ? { ...belief, direction: belief.direction === "up" ? "down" : "up" }
    : { ...belief, stance: belief.stance === "yes" ? "no" : "yes" };
}

export function fadeBasket(basket: Basket, freshCatalog: Catalog, now: number): RequoteDecision {
  if (now - freshCatalog.asOf > config.maxCatalogAgeMs) return { kind: "none", reason: "stale_prices" };
  const legs: Leg[] = [];
  for (const leg of basket.legs) {
    if (leg.kind === "spot") {
      const symbol = spotPerpSymbol(leg.symbol);
      const market = symbol === undefined ? undefined : freshCatalog.perps.find((candidate) => candidate.symbol === symbol);
      const short = market && isEligiblePerp(market) ? quotePerp(market, "down") : null;
      if (short) legs.push(leg.beliefId === undefined ? short : { ...short, beliefId: leg.beliefId });
      continue;
    }
    if (leg.kind === "perp") {
      const market = freshCatalog.perps.find((candidate) => candidate.symbol === leg.symbol);
      if (!market || !isEligiblePerp(market)) return { kind: "none", reason: "market_closed" };
      const flipped = quotePerp(market, leg.side === "long" ? "down" : "up");
      if (!flipped) return { kind: "none", reason: "market_closed" };
      legs.push(leg.beliefId === undefined ? flipped : { ...flipped, beliefId: leg.beliefId });
      continue;
    }
    if (leg.rulesHash === undefined) return { kind: "none", reason: "market_changed" };
    const market = freshCatalog.events.find((candidate) => candidate.marketId === leg.marketId && candidate.eventId === leg.eventId);
    if (!market || !isOpenEvent(market, now)) return { kind: "none", reason: "market_closed" };
    // The same question under the same rules, or it's a different bet.
    if (market.eventTitle !== leg.eventTitle || market.title !== leg.title || rulesHash(market) !== leg.rulesHash) {
      return { kind: "none", reason: "market_changed" };
    }
    const quoted = quoteClaim(market, leg.outcome === "yes" ? "no" : "yes");
    if (!quoted) return { kind: "none", reason: "price_moved" };
    // The card's own words for the market, so "no on btc above $100k by fri" reads the way the card did.
    const worded: Leg = { ...quoted, condition: leg.condition, strike: leg.strike, description: leg.description };
    legs.push(leg.beliefId === undefined ? worded : { ...worded, beliefId: leg.beliefId });
  }
  // Every part keeps at least one leg, or the fade has nothing to say for it.
  const backed = new Set(legs.map((leg) => partOf(basket, leg).belief.id));
  if (basket.legs.some((leg) => !backed.has(partOf(basket, leg).belief.id))) return { kind: "none", reason: "market_closed" };
  const also = basket.also?.map(({ belief }) => ({ belief: flipBelief(belief), instrument: null }));
  return {
    kind: "basket",
    basket: { ...basket, belief: flipBelief(basket.belief), instrument: null, offeredAt: now, legs, ...also ? { also } : {} },
  };
}
