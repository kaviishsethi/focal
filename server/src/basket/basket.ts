import { BPS, config, MICRO_PER_CENT } from "./config.ts";
import { findAsset, isOpenEvent, matchEvent, quoteEvent } from "./event.ts";
import { isEligiblePerp, sizePerp } from "./perp.ts";
import { cleanChatText, renderOffer } from "./render.ts";
import type { Basket, Belief, Catalog, Leg, Member, OfferDecision, PastOffer, RequoteDecision } from "./types.ts";

function maxLossOf(legs: readonly Leg[]): bigint {
  return legs.reduce((total, leg) => total + (leg.kind === "perp" ? leg.collateral : leg.deposit), 0n);
}

export function decideOffer(
  belief: Belief, member: Member, history: readonly PastOffer[], catalog: Catalog, now: number,
): OfferDecision {
  const symbol = findAsset(belief.subject);
  if (!symbol) return { kind: "none", reason: "unknown_subject" };
  if (history.filter((offer) => offer.offeredAt > now - config.dailyWindowMs).length >= config.dailyCap) {
    return { kind: "none", reason: "daily_cap" };
  }
  // Phoenix keeps one isolated position per asset, so opposite legs would net against each other.
  if (history.some((offer) => offer.symbol === symbol
    && (offer.direction === belief.direction || offer.status === "called"
      || (offer.status === "open" && offer.offeredAt > now - config.offerLifetimeMs)))) {
    return { kind: "none", reason: "repeat" };
  }
  if (now - catalog.asOf > config.maxCatalogAgeMs) return { kind: "none", reason: "stale_prices" };

  const maxLoss = member.maxLossMicro ?? config.defaultMaxLossMicro;
  const tellBps = cleanChatText(belief.tell ?? "") ? config.tellBps : BPS;
  const budget = maxLoss * config.confidenceBps[belief.confidence] * tellBps
    / (BPS * BPS * MICRO_PER_CENT) * MICRO_PER_CENT;
  const perpMarket = catalog.perps.find((market) => market.symbol === symbol && isEligiblePerp(market));
  const event = matchEvent(catalog.events, symbol, belief.direction, belief.horizon, now);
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
    return { kind: "none", reason: perpMarket || event ? "too_small" : "no_market" };
  }

  const basket = { belief, symbol, offeredAt: now, legs, budget, maxLoss: maxLossOf(legs) };
  return { kind: "offer", basket, text: renderOffer(basket) };
}

export function requote(basket: Basket, freshCatalog: Catalog, now: number): RequoteDecision {
  if (now - basket.offeredAt > config.offerLifetimeMs) return { kind: "none", reason: "expired" };
  if (now - freshCatalog.asOf > config.maxCatalogAgeMs) return { kind: "none", reason: "stale_prices" };

  const event = basket.legs.find((leg) => leg.kind === "event");
  const perpBudget = basket.budget - (event?.deposit ?? 0n);
  const legs: Leg[] = [];
  for (const leg of basket.legs) {
    if (leg.kind === "perp") {
      const market = freshCatalog.perps.find((market) => market.symbol === leg.symbol);
      if (!market || !isEligiblePerp(market)) return { kind: "none", reason: "market_closed" };
      const repriced = sizePerp(market, basket.belief.direction, perpBudget);
      if (!repriced) return { kind: "none", reason: "too_small" };
      legs.push(repriced);
    } else {
      const market = freshCatalog.events.find(
        (market) => market.marketId === leg.marketId && market.eventId === leg.eventId,
      );
      if (!market || !isOpenEvent(market, now)) return { kind: "none", reason: "market_closed" };
      const repriced = quoteEvent(market, basket.symbol);
      if (!repriced) return { kind: "none", reason: "price_moved" };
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
