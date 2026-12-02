import { BPS, config, MICRO_PER_CENT } from "./config.ts";
import { claimWindow, matchClaim } from "./claims.ts";
import { inWindow, isOpenEvent, matchEvent, parseEvent, quoteClaim, quoteEvent } from "./event.ts";
import { resolveInstrument } from "./instruments.ts";
import { isEligiblePerp, sizePerp } from "./perp.ts";
import { cleanChatText, renderOffer } from "./render.ts";
import type {
  Basket, Belief, Catalog, EventBelief, Leg, MarketRelation, Member, NoOfferReason, OfferDecision, OfferKey,
  PastOffer, PriceBelief, RequoteDecision,
} from "./types.ts";

function maxLossOf(legs: readonly Leg[]): bigint {
  return legs.reduce((total, leg) => total + (leg.kind === "perp" ? leg.collateral : leg.deposit), 0n);
}

export function budgetOf(belief: Belief, member: Member): bigint {
  const maxLoss = member.maxLossMicro ?? config.defaultMaxLossMicro;
  const tellBps = cleanChatText(belief.tell ?? "") ? config.tellBps : BPS;
  return maxLoss * config.confidenceBps[belief.confidence] * tellBps / (BPS * BPS * MICRO_PER_CENT) * MICRO_PER_CENT;
}

function none(reason: NoOfferReason): OfferDecision {
  return { kind: "none", reason };
}

export function offerKey(basket: Basket): OfferKey {
  const { belief, instrument, legs } = basket;
  if (belief.kind === "price") {
    if (!instrument) throw new RangeError("A price belief's basket needs its instrument");
    return { kind: "price", symbol: instrument.symbol, direction: belief.direction };
  }
  const [leg] = legs;
  if (leg?.kind !== "event") throw new RangeError("An event belief's basket has one event leg");
  return { kind: "event", eventId: leg.eventId, outcome: leg.outcome };
}

/**
 * What stops an event belief's offer before its markets are read, so callers can skip the model call.
 * decideOffer applies the same checks.
 */
export function eventBlock(
  belief: EventBelief, member: Member, history: readonly PastOffer[], catalog: Catalog, now: number,
): NoOfferReason | null {
  if (history.filter((offer) => offer.offeredAt > now - config.dailyWindowMs).length >= config.dailyCap) {
    return "daily_cap";
  }
  if (now - catalog.asOf > config.maxCatalogAgeMs) return "stale_prices";
  if (budgetOf(belief, member) < config.event.deposit) return "too_small";
  return null;
}

function decidePrice(
  belief: PriceBelief, member: Member, history: readonly PastOffer[], catalog: Catalog, now: number,
): OfferDecision {
  const instrument = resolveInstrument(belief, catalog.instruments);
  if (!instrument) return none("unknown_subject");
  const { symbol } = instrument;
  if (history.filter((offer) => offer.offeredAt > now - config.dailyWindowMs).length >= config.dailyCap) {
    return none("daily_cap");
  }
  // Phoenix keeps one isolated position per asset, so opposite legs would net against each other.
  if (history.some((offer) => offer.kind === "price" && offer.symbol === symbol
    && (offer.direction === belief.direction || offer.status === "called"
      || (offer.status === "open" && offer.offeredAt > now - config.offerLifetimeMs)))) {
    return none("repeat");
  }
  if (now - catalog.asOf > config.maxCatalogAgeMs) return none("stale_prices");

  const budget = budgetOf(belief, member);
  const perpMarket = catalog.perps.find((market) => market.symbol === symbol && isEligiblePerp(market));
  const event = matchEvent(catalog.events, instrument, belief.direction, belief.horizon, now);
  const legs: Leg[] = [];
  if (perpMarket && isEligiblePerp(perpMarket)) {
    const pairedPerp = event && sizePerp(perpMarket, belief.direction, budget - event.deposit);
    if (pairedPerp && event) {
      legs.push(pairedPerp, event);
    } else {
      const perp = sizePerp(perpMarket, belief.direction, budget);
      if (perp) legs.push(perp);
    }
  }
  if (legs.length === 0 && event && budget >= event.deposit) legs.push(event);
  if (legs.length === 0) {
    if (perpMarket || event) return none("too_small");
    const priced = catalog.perps.some((market) => market.symbol === symbol && market.mark !== null && market.mark > 0n);
    return none(priced ? "no_market" : "no_price");
  }

  const basket = { belief, instrument, offeredAt: now, legs, budget, maxLoss: maxLossOf(legs) };
  return { kind: "offer", basket, text: renderOffer(basket) };
}

function decideEvent(
  belief: EventBelief, member: Member, history: readonly PastOffer[], catalog: Catalog, now: number,
  relations: readonly MarketRelation[],
): OfferDecision {
  const blocked = eventBlock(belief, member, history, catalog, now);
  if (blocked) return none(blocked);
  const leg = matchClaim(belief, catalog.events, relations, now);
  if (!leg) return none("no_market");
  // Keyed on the position, not the stance: "won't be 4.2%" and "different from 4.2%" can both be NO on one market.
  // Either outcome on the event is a repeat while an earlier offer on it is called or still open.
  if (history.some((offer) => offer.kind === "event" && offer.eventId === leg.eventId
    && (offer.outcome === leg.outcome || offer.status === "called"
      || (offer.status === "open" && offer.offeredAt > now - config.offerLifetimeMs)))) {
    return none("repeat");
  }
  const basket = { belief, instrument: null, offeredAt: now, legs: [leg], budget: budgetOf(belief, member), maxLoss: leg.deposit };
  return { kind: "offer", basket, text: renderOffer(basket) };
}

// relations is the model's reading of an event belief's candidate markets; price beliefs ignore it.
export function decideOffer(
  belief: Belief, member: Member, history: readonly PastOffer[], catalog: Catalog, now: number,
  relations: readonly MarketRelation[] = [],
): OfferDecision {
  return belief.kind === "price"
    ? decidePrice(belief, member, history, catalog, now)
    : decideEvent(belief, member, history, catalog, now, relations);
}

export function requote(basket: Basket, freshCatalog: Catalog, now: number): RequoteDecision {
  if (now - basket.offeredAt > config.offerLifetimeMs) return { kind: "none", reason: "expired" };
  if (now - freshCatalog.asOf > config.maxCatalogAgeMs) return { kind: "none", reason: "stale_prices" };

  const { belief, instrument } = basket;
  const window = belief.kind === "price" ? config.horizons[belief.horizon] : claimWindow(belief);
  const event = basket.legs.find((leg) => leg.kind === "event");
  const perpBudget = basket.budget - (event?.deposit ?? 0n);
  const legs: Leg[] = [];
  for (const leg of basket.legs) {
    if (leg.kind === "perp") {
      const market = freshCatalog.perps.find((market) => market.symbol === leg.symbol);
      if (!market || !isEligiblePerp(market) || belief.kind !== "price") {
        return { kind: "none", reason: "market_closed" };
      }
      const repriced = sizePerp(market, belief.direction, perpBudget);
      if (!repriced) return { kind: "none", reason: "too_small" };
      legs.push(repriced);
    } else {
      const market = freshCatalog.events.find(
        (market) => market.marketId === leg.marketId && market.eventId === leg.eventId,
      );
      if (!market || !isOpenEvent(market, now)) return { kind: "none", reason: "market_closed" };
      // The market must still ask the same question, on the same side, inside the belief's window.
      const parsed = instrument && parseEvent(market, instrument);
      const sameTemplate = !instrument || (parsed && belief.kind === "price" && parsed.direction === belief.direction
        && parsed.kind === leg.condition && parsed.strike === leg.strike);
      if (market.eventTitle !== leg.eventTitle || market.title !== leg.title || !sameTemplate
        || !inWindow(market, window, now)) {
        return { kind: "none", reason: "market_changed" };
      }
      const repriced = instrument ? quoteEvent(market, instrument) : quoteClaim(market, leg.outcome);
      if (!repriced) return { kind: "none", reason: "price_moved" };
      if (repriced.outcome !== leg.outcome) return { kind: "none", reason: "market_changed" };
      legs.push(repriced);
    }
  }
  return { kind: "basket", basket: { ...basket, legs, maxLoss: maxLossOf(legs) } };
}

export function dropLeg(basket: Basket, index: number): Basket {
  const dropped = basket.legs[index];
  if (!dropped) throw new RangeError("Invalid leg index");
  if (basket.legs.length === 1) throw new RangeError("Cannot drop the last leg");

  const legs = basket.legs.filter((_, legIndex) => legIndex !== index);
  const maxLoss = maxLossOf(legs);
  const budget = dropped.kind === "event" ? basket.budget - dropped.deposit : maxLoss;
  return { ...basket, legs, budget, maxLoss };
}
