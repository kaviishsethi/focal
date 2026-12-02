import { config, MICRO_PER_CENT } from "./config.ts";
import { divideUp, formatMoney } from "./money.ts";
import type { Basket, EventLeg, Leg, PerpLeg } from "./types.ts";

export type SizedBasket =
  | { kind: "sized"; basket: Basket }
  | { kind: "below_minimum"; minimumMicros: bigint };

const floorCents = (micros: bigint) => micros / MICRO_PER_CENT * MICRO_PER_CENT;
const ceilCents = (micros: bigint) => divideUp(micros, MICRO_PER_CENT) * MICRO_PER_CENT;
const spendOf = (leg: Leg) => leg.kind === "perp" ? leg.collateral : leg.deposit;

// The card's collateral per lot is an upper bound on the true per-lot cost, so scaled collateral always covers the lots.
function scalePerp(leg: PerpLeg, share: bigint): PerpLeg | null {
  const numBaseLots = share * leg.numBaseLots / leg.collateral;
  if (numBaseLots < 1n) return null;
  return {
    ...leg,
    numBaseLots,
    notional: divideUp(leg.notional * numBaseLots, leg.numBaseLots),
    feeReserve: divideUp(leg.feeReserve * numBaseLots, leg.numBaseLots),
    collateral: ceilCents(leg.collateral * numBaseLots / leg.numBaseLots),
  };
}

function scaleEvent(leg: EventLeg, share: bigint): EventLeg | null {
  const { contractIncrementMicro: increment, contractScale, payoutPerContract } = config.event;
  const estimatedContractsMicro = leg.estimatedContractsMicro * share / leg.deposit / increment * increment;
  if (estimatedContractsMicro < increment) return null;
  const estimatedPayout = estimatedContractsMicro * payoutPerContract / contractScale;
  return {
    ...leg,
    deposit: share,
    estimatedContractsMicro,
    estimatedPayout,
    reason: leg.reason.replace(/^pays about \$[\d.,]+/, `pays about ${formatMoney(estimatedPayout)}`),
  };
}

// The least share a leg needs for one lot: one base lot of a perp, or one contract increment of an event.
function legMinimum(leg: Leg): bigint {
  if (leg.kind === "perp") return ceilCents(divideUp(leg.collateral, leg.numBaseLots));
  const { contractIncrementMicro: increment } = config.event;
  return ceilCents(divideUp(leg.deposit * increment, leg.estimatedContractsMicro));
}

/**
 * Sizes the card's basket for a called amount. Every leg keeps its share of the card, floored to whole cents, and
 * then to whole lots, so the legs never spend more than the amount. When any leg would fall below one lot, nothing
 * is dropped: the result is the smallest amount that keeps every leg, in whole cents.
 */
export function sizeBasket(basket: Basket, amountMicros: bigint): SizedBasket {
  const { legs, maxLoss } = basket;
  if (legs.length === 0 || maxLoss <= 0n) throw new RangeError("A basket needs legs and a positive maximum loss");
  // A whole-cent share of at least `need` needs amount × spend / maxLoss ≥ need.
  const minimumMicros = legs.reduce((highest, leg) => {
    const need = ceilCents(divideUp(legMinimum(leg) * maxLoss, spendOf(leg)));
    return need > highest ? need : highest;
  }, 0n);
  const sized: Leg[] = [];
  for (const leg of legs) {
    const share = floorCents(amountMicros * spendOf(leg) / maxLoss);
    const scaled = leg.kind === "perp" ? scalePerp(leg, share) : scaleEvent(leg, share);
    if (!scaled) return { kind: "below_minimum", minimumMicros };
    sized.push(scaled);
  }
  const spent = sized.reduce((total, leg) => total + spendOf(leg), 0n);
  return { kind: "sized", basket: { ...basket, legs: sized, budget: amountMicros, maxLoss: spent } };
}
