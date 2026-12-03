// A fade: the other side of a card, quoted fresh. Every leg flips, by code alone: a perp long goes
// short (and short long), resized from the fresh mark inside what the card's perp had; an event leg
// takes the opposite outcome of the same market under the same rules, quoted from the fresh book.
// The belief flips with it (up/down, yes/no), so whatever reads the basket reads the side it holds.
//
// A faded basket carries no instrument. That's what lets execution's requote quote a template event
// leg's NO (requote quotes an instrument's template as YES only) while still repricing the perp from
// the flipped belief's direction. Nothing that needs an instrument (offer keys, a card's rendering)
// ever reads a faded basket.
import { config } from "./config.ts";
import { isOpenEvent, quoteClaim, rulesHash } from "./event.ts";
import { isEligiblePerp, sizePerp } from "./perp.ts";
import type { Basket, Belief, Catalog, Leg, RequoteDecision } from "./types.ts";

const spendOf = (leg: Leg) => (leg.kind === "perp" ? leg.collateral : leg.deposit);

function flipBelief(belief: Belief): Belief {
  return belief.kind === "price"
    ? { ...belief, direction: belief.direction === "up" ? "down" : "up" }
    : { ...belief, stance: belief.stance === "yes" ? "no" : "yes" };
}

export function fadeBasket(basket: Basket, freshCatalog: Catalog, now: number): RequoteDecision {
  if (now - freshCatalog.asOf > config.maxCatalogAgeMs) return { kind: "none", reason: "stale_prices" };
  const belief = flipBelief(basket.belief);
  const perpBudget = basket.legs.filter((leg) => leg.kind === "perp").reduce((sum, leg) => sum + spendOf(leg), 0n);
  const legs: Leg[] = [];
  for (const leg of basket.legs) {
    if (leg.kind === "perp") {
      const market = freshCatalog.perps.find((candidate) => candidate.symbol === leg.symbol);
      if (!market || !isEligiblePerp(market)) return { kind: "none", reason: "market_closed" };
      const flipped = sizePerp(market, leg.side === "long" ? "down" : "up", perpBudget);
      if (!flipped) return { kind: "none", reason: "too_small" };
      legs.push(flipped);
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
    legs.push({ ...quoted, condition: leg.condition, strike: leg.strike, description: leg.description });
  }
  const maxLoss = legs.reduce((sum, leg) => sum + spendOf(leg), 0n);
  return { kind: "basket", basket: { ...basket, belief, instrument: null, offeredAt: now, legs, maxLoss } };
}
