import { config } from "./config.ts";
import { claimWindow, matchClaim } from "./claims.ts";
import { inWindow, isOpenEvent, matchEvent, parseEvent, quoteClaim, quoteEvent, rulesHash } from "./event.ts";
import { resolveInstrument, resolveSpot } from "./instruments.ts";
import { isEligiblePerp, marketMaxLeverage, quotePerp } from "./perp.ts";
import { renderOffer } from "./render.ts";
import { isPricedSpot, quoteSpot, spotPerpSymbol } from "./spot.ts";
import { partOf, partsOf } from "./thesis.ts";
import type {
  Basket, Belief, Catalog, EventBelief, EventLeg, Instrument, Leg, MarketRelation, NoOfferReason, OfferDecision, OfferKey,
  PastOffer, PerpMarket, PriceBelief, RequoteDecision, SpotMarket,
} from "./types.ts";

export interface OfferOptions {
  /**
   * A portfolio build: a bullish belief on a curated spot token gets the spot buy even where Phoenix lists a perp.
   * Without it, a spot buy backs only a bullish belief Phoenix has no perp to trade.
   */
  preferSpot?: boolean;
}

function none(reason: NoOfferReason): OfferDecision {
  return { kind: "none", reason };
}

// Each price belief on a basket (a thesis has several) keys on its asset and direction, and every event leg of any
// basket keys on its event and outcome.
export function offerKeys(basket: Basket): OfferKey[] {
  const prices = partsOf(basket).flatMap(({ belief, instrument }): OfferKey[] => {
    if (belief.kind !== "price") return [];
    if (!instrument) throw new RangeError("A price belief's basket needs its instrument");
    return [{ kind: "price", symbol: instrument.symbol, direction: belief.direction }];
  });
  const events = basket.legs.flatMap((leg): OfferKey[] =>
    leg.kind === "event" ? [{ kind: "event", eventId: leg.eventId, outcome: leg.outcome }] : []);
  if (basket.legs.some((leg) => leg.kind !== "event" && partOf(basket, leg).belief.kind === "event")) {
    throw new RangeError("An event belief is backed by event legs only");
  }
  return [...prices, ...events];
}

/** The catalog's fresh marks by symbol, for an event leg's underlying (a card's preview reads them). */
export function marksOf(catalog: Pick<Catalog, "perps">): Map<string, bigint> {
  return new Map(catalog.perps.flatMap(({ symbol, mark }) => (mark !== null && mark > 0n ? [[symbol, mark] as const] : [])));
}

/** The catalog's fresh spot prices by mint, for a spot holding's close. */
export function spotPricesOf(catalog: Pick<Catalog, "spots">): Map<string, bigint> {
  return new Map((catalog.spots ?? []).flatMap(({ mint, priceMicros }) => (priceMicros !== null && priceMicros > 0n ? [[mint, priceMicros] as const] : [])));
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

/** A spot token as the instrument a basket names, for a token Phoenix doesn't list. */
const spotInstrument = (spot: SpotMarket): Instrument => ({ symbol: spot.symbol, name: spot.name, assetClass: "crypto" });

/** Explicit whole-number leverage asked for in the take ("2x", "5x"), clamped to the market's max, else default 1x. */
function requestedLeverage(quote: string, market: PerpMarket): number {
  const match = /\b([2-9]|1\d|20)x\b/i.exec(quote);
  if (!match) return config.perp.leverage;
  return Math.min(Number(match[1]), marketMaxLeverage(market));
}

// The eligible perp, if any, and the matched event leg, if any and not a repeat. A bullish belief on a curated spot
// token with no eligible perp (or any, on a portfolio build) gets the spot buy in the perp's place. Money never decides
// the legs.
function decidePrice(belief: PriceBelief, history: readonly PastOffer[], catalog: Catalog, now: number, options: OfferOptions): OfferDecision {
  const listed = resolveInstrument(belief, catalog.instruments);
  // A spot token backs the belief only where it's the same asset Phoenix resolved, if Phoenix resolved one: "jito" is
  // Phoenix's JTO, never JitoSOL.
  const named = belief.direction === "up" ? resolveSpot(belief, catalog.spots ?? []) : undefined;
  const spotMarket = named && (!listed || spotPerpSymbol(named.symbol) === listed.symbol) ? named : undefined;
  const instrument = listed ?? (spotMarket && spotInstrument(spotMarket));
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

  const perpMarket = listed && catalog.perps.find((market) => market.symbol === symbol && isEligiblePerp(market));
  const leverage = perpMarket && isEligiblePerp(perpMarket) ? requestedLeverage(belief.quote, perpMarket) : config.perp.leverage;
  const quotedPerp = perpMarket && isEligiblePerp(perpMarket) ? quotePerp(perpMarket, belief.direction, leverage) : null;
  const spot = leverage === 1 && spotMarket && isPricedSpot(spotMarket) && (!quotedPerp || options.preferSpot) ? quoteSpot(spotMarket) : null;
  const perp = spot ? null : quotedPerp;
  // A market the member was already offered, by either kind of basket, gets no second leg.
  const mark = catalog.perps.find((market) => market.symbol === symbol && market.mark !== null && market.mark > 0n)?.mark;
  const matched = matchEvent(catalog.events, instrument, belief.direction, belief.horizon, now, { mark, quote: belief.quote });
  const event = matched && !isEventRepeat(matched, history, now) ? matched : null;
  const legs: Leg[] = [...perp ? [perp] : [], ...spot ? [spot] : [], ...event ? [event] : []];
  if (legs.length === 0) {
    if (matched) return none("repeat");
    return none(mark === undefined ? "no_price" : "no_market");
  }

  const basket = { belief, instrument, offeredAt: now, legs };
  return { kind: "offer", basket, text: renderOffer(basket, marksOf(catalog)) };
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
  options: OfferOptions = {},
): OfferDecision {
  return belief.kind === "price"
    ? decidePrice(belief, history, catalog, now, options)
    : decideEvent(belief, history, catalog, now, relations);
}

/**
 * The card's basket quoted fresh, each leg at the size a card offers it, for sizeBasket to size at the called amount.
 * Each leg is checked against its own belief (a thesis has several): its side, its template and its window.
 */
export function requote(basket: Basket, freshCatalog: Catalog, now: number): RequoteDecision {
  if (offerExpired(basket.offeredAt, now)) return { kind: "none", reason: "expired" };
  if (now - freshCatalog.asOf > config.maxCatalogAgeMs) return { kind: "none", reason: "stale_prices" };

  const legs: Leg[] = [];
  for (const leg of basket.legs) {
    const { belief, instrument } = partOf(basket, leg);
    const window = belief.kind === "price" ? config.horizons[belief.horizon] : claimWindow(belief);
    if (leg.kind === "perp") {
      const market = freshCatalog.perps.find((market) => market.symbol === leg.symbol);
      if (!market || !isEligiblePerp(market) || belief.kind !== "price") {
        return { kind: "none", reason: "market_closed" };
      }
      const repriced = quotePerp(market, belief.direction, leg.leverage);
      if (!repriced) return { kind: "none", reason: "market_closed" };
      legs.push(leg.beliefId === undefined ? repriced : { ...repriced, beliefId: leg.beliefId });
    } else if (leg.kind === "spot") {
      // The same allowlisted mint, freshly priced, still backing a bullish belief.
      const market = freshCatalog.spots?.find((spot) => spot.mint === leg.mint && spot.symbol === leg.symbol);
      if (!market || !isPricedSpot(market) || belief.kind !== "price" || belief.direction !== "up" || market.decimals !== leg.decimals) {
        return { kind: "none", reason: "market_closed" };
      }
      const repriced = quoteSpot(market);
      legs.push(leg.beliefId === undefined ? repriced : { ...repriced, beliefId: leg.beliefId });
    } else {
      // Storage expires legacy open offers without fingerprints during migration. Reject any that still reach requote.
      if (leg.rulesHash === undefined) return { kind: "none", reason: "market_changed" };
      const market = freshCatalog.events.find(
        (market) => market.marketId === leg.marketId && market.eventId === leg.eventId,
      );
      if (!market || !isOpenEvent(market, now)) return { kind: "none", reason: "market_closed" };
      // The market must still ask the same question under the same rules, on the same side, inside the belief's window.
      // A YES moves the belief's way; a NO (the mirror) is on a market that moves the other way.
      const parsed = instrument && parseEvent(market, instrument);
      const moves = belief.kind === "price" && (leg.outcome === "yes" ? belief.direction : belief.direction === "up" ? "down" : "up");
      const sameTemplate = !instrument || (parsed && parsed.direction === moves
        && parsed.kind === leg.condition && parsed.strike === leg.strike);
      if (market.eventTitle !== leg.eventTitle || market.title !== leg.title || rulesHash(market) !== leg.rulesHash
        || !sameTemplate || !inWindow(market, window, now)) {
        return { kind: "none", reason: "market_changed" };
      }
      const repriced = instrument ? quoteEvent(market, instrument, leg.outcome) : quoteClaim(market, leg.outcome);
      if (!repriced) return { kind: "none", reason: "price_moved" };
      if (repriced.outcome !== leg.outcome) return { kind: "none", reason: "market_changed" };
      // A faded basket has no instrument: its legs keep the card's own words for the market.
      const worded = instrument ? repriced : { ...repriced, condition: leg.condition, strike: leg.strike, description: leg.description };
      legs.push(leg.beliefId === undefined ? worded : { ...worded, beliefId: leg.beliefId });
    }
  }
  return { kind: "basket", basket: { ...basket, legs } };
}
