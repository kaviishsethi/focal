import { config } from "./config.ts";
import { claimWindow, matchClaim } from "./claims.ts";
import { inWindow, isOpenEvent, matchEvent, parseEvent, quoteClaim, quoteEvent, rulesHash } from "./event.ts";
import { resolveInstrument } from "./instruments.ts";
import { isEligiblePerp, quotePerp } from "./perp.ts";
import { renderOffer } from "./render.ts";
import type {
  Basket, Belief, Catalog, EventBelief, EventLeg, Leg, MarketRelation, NoOfferReason, OfferDecision, OfferKey, PastOffer,
  PriceBelief, RequoteDecision,
} from "./types.ts";

function none(reason: NoOfferReason): OfferDecision {
  return { kind: "none", reason };
}

// A price basket keys on its asset and direction, and every event leg of any basket keys on its event and outcome.
export function offerKeys(basket: Basket): OfferKey[] {
  const { belief, instrument, legs } = basket;
  const events = legs.flatMap((leg): OfferKey[] =>
    leg.kind === "event" ? [{ kind: "event", eventId: leg.eventId, outcome: leg.outcome }] : []);
  if (belief.kind === "event") {
    if (legs.length !== 1 || events.length !== 1) throw new RangeError("An event belief's basket has one event leg");
    return events;
  }
  if (!instrument) throw new RangeError("A price belief's basket needs its instrument");
  return [{ kind: "price", symbol: instrument.symbol, direction: belief.direction }, ...events];
}

function offerExpired(offeredAt: number, now: number): boolean {
  return now - offeredAt >= config.offerLifetimeMs;
}

// Called, or open and not yet expired.
function isActive(offer: PastOffer, now: number): boolean {
  return offer.status === "called" || (offer.status === "open" && !offerExpired(offer.offeredAt, now));
}

// Keyed on the position, not the stance: "won't be 4.2%" and "different from 4.2%" can both be NO on one market.
// The same event and outcome is a repeat forever; either outcome is a repeat while an earlier offer on it is active.
function isEventRepeat(leg: EventLeg, history: readonly PastOffer[], now: number): boolean {
  return history.some((offer) => offer.keys.some((key) => key.kind === "event" && key.eventId === leg.eventId
    && (key.outcome === leg.outcome || isActive(offer, now))));
}

/**
 * What stops an event belief's offer before its markets are read, so callers can skip the model call.
 * decideOffer applies the same checks.
 */
export function eventBlock(
  belief: EventBelief, history: readonly PastOffer[], catalog: Catalog, now: number,
): NoOfferReason | null {
  if (history.filter((offer) => offer.offeredAt > now - config.dailyWindowMs).length >= config.dailyCap) {
    return "daily_cap";
  }
  if (now - catalog.asOf > config.maxCatalogAgeMs) return "stale_prices";
  return null;
}

// The eligible perp, if any, and the matched event leg, if any and not a repeat. Money never decides the legs.
function decidePrice(belief: PriceBelief, history: readonly PastOffer[], catalog: Catalog, now: number): OfferDecision {
  const instrument = resolveInstrument(belief, catalog.instruments);
  if (!instrument) return none("unknown_subject");
  const { symbol } = instrument;
  if (history.filter((offer) => offer.offeredAt > now - config.dailyWindowMs).length >= config.dailyCap) {
    return none("daily_cap");
  }
  // Phoenix keeps one isolated position per asset, so opposite legs would net against each other.
  if (history.some((offer) => offer.keys.some((key) => key.kind === "price" && key.symbol === symbol
    && (key.direction === belief.direction || isActive(offer, now))))) {
    return none("repeat");
  }
  if (now - catalog.asOf > config.maxCatalogAgeMs) return none("stale_prices");

  const perpMarket = catalog.perps.find((market) => market.symbol === symbol && isEligiblePerp(market));
  const perp = perpMarket && isEligiblePerp(perpMarket) ? quotePerp(perpMarket, belief.direction) : null;
  // A market the member was already offered, by either kind of basket, gets no second leg.
  const mark = catalog.perps.find((market) => market.symbol === symbol && market.mark !== null && market.mark > 0n)?.mark;
  const matched = matchEvent(catalog.events, instrument, belief.direction, belief.horizon, now, { mark, quote: belief.quote });
  const event = matched && !isEventRepeat(matched, history, now) ? matched : null;
  const legs: Leg[] = [...perp ? [perp] : [], ...event ? [event] : []];
  if (legs.length === 0) {
    if (matched) return none("repeat");
    return none(mark === undefined ? "no_price" : "no_market");
  }

  const basket = { belief, instrument, offeredAt: now, legs };
  return { kind: "offer", basket, text: renderOffer(basket) };
}

function decideEvent(
  belief: EventBelief, history: readonly PastOffer[], catalog: Catalog, now: number, relations: readonly MarketRelation[],
): OfferDecision {
  const blocked = eventBlock(belief, history, catalog, now);
  if (blocked) return none(blocked);
  const leg = matchClaim(belief, catalog.events, relations, now);
  if (!leg) return none("no_market");
  if (isEventRepeat(leg, history, now)) return none("repeat");
  const basket = { belief, instrument: null, offeredAt: now, legs: [leg] };
  return { kind: "offer", basket, text: renderOffer(basket) };
}

// relations is the model's reading of an event belief's candidate markets; price beliefs ignore it.
export function decideOffer(
  belief: Belief, history: readonly PastOffer[], catalog: Catalog, now: number, relations: readonly MarketRelation[] = [],
): OfferDecision {
  return belief.kind === "price"
    ? decidePrice(belief, history, catalog, now)
    : decideEvent(belief, history, catalog, now, relations);
}

/** The card's basket quoted fresh, each leg at the size a card offers it, for sizeBasket to size at the called amount. */
export function requote(basket: Basket, freshCatalog: Catalog, now: number): RequoteDecision {
  if (offerExpired(basket.offeredAt, now)) return { kind: "none", reason: "expired" };
  if (now - freshCatalog.asOf > config.maxCatalogAgeMs) return { kind: "none", reason: "stale_prices" };

  const { belief, instrument } = basket;
  const window = belief.kind === "price" ? config.horizons[belief.horizon] : claimWindow(belief);
  const legs: Leg[] = [];
  for (const leg of basket.legs) {
    if (leg.kind === "perp") {
      const market = freshCatalog.perps.find((market) => market.symbol === leg.symbol);
      if (!market || !isEligiblePerp(market) || belief.kind !== "price") {
        return { kind: "none", reason: "market_closed" };
      }
      const repriced = quotePerp(market, belief.direction);
      if (!repriced) return { kind: "none", reason: "market_closed" };
      legs.push(repriced);
    } else {
      // Storage expires legacy open offers without fingerprints during migration. Reject any that still reach requote.
      if (leg.rulesHash === undefined) return { kind: "none", reason: "market_changed" };
      const market = freshCatalog.events.find(
        (market) => market.marketId === leg.marketId && market.eventId === leg.eventId,
      );
      if (!market || !isOpenEvent(market, now)) return { kind: "none", reason: "market_closed" };
      // The market must still ask the same question under the same rules, on the same side, inside the belief's window.
      const parsed = instrument && parseEvent(market, instrument);
      const sameTemplate = !instrument || (parsed && belief.kind === "price" && parsed.direction === belief.direction
        && parsed.kind === leg.condition && parsed.strike === leg.strike);
      if (market.eventTitle !== leg.eventTitle || market.title !== leg.title || rulesHash(market) !== leg.rulesHash
        || !sameTemplate || !inWindow(market, window, now)) {
        return { kind: "none", reason: "market_changed" };
      }
      const repriced = instrument ? quoteEvent(market, instrument) : quoteClaim(market, leg.outcome);
      if (!repriced) return { kind: "none", reason: "price_moved" };
      if (repriced.outcome !== leg.outcome) return { kind: "none", reason: "market_changed" };
      legs.push(repriced);
    }
  }
  return { kind: "basket", basket: { ...basket, legs } };
}

export function dropLeg(basket: Basket, index: number): Basket {
  const dropped = basket.legs[index];
  if (!dropped) throw new RangeError("Invalid leg index");
  if (basket.legs.length === 1) throw new RangeError("Cannot drop the last leg");

  return { ...basket, legs: basket.legs.filter((_, legIndex) => legIndex !== index) };
}
