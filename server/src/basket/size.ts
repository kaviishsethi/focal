import { config, MICRO_PER_CENT } from "./config.ts";
import { divideUp, formatMoney } from "./money.ts";
import type { Basket, EventLeg, Leg, PerpLeg } from "./types.ts";

export type SizedBasket =
  | { kind: "sized"; basket: Basket; spentMicros: bigint }
  | { kind: "below_minimum"; minimumMicros: bigint };

const floorCents = (micros: bigint) => micros / MICRO_PER_CENT * MICRO_PER_CENT;
const ceilCents = (micros: bigint) => divideUp(micros, MICRO_PER_CENT) * MICRO_PER_CENT;
const spendOf = (leg: Leg) => leg.kind === "perp" ? leg.collateral : leg.deposit;

// The quoted collateral per lot is an upper bound on the true per-lot cost, so scaled collateral, rounded up, always
// covers the lots; the lots are as many as the share covers at that cost, so it never passes the share.
function scalePerp(leg: PerpLeg, share: bigint): PerpLeg {
  const numBaseLots = share * leg.numBaseLots / leg.collateral;
  return {
    ...leg,
    numBaseLots,
    notional: divideUp(leg.notional * numBaseLots, leg.numBaseLots),
    feeReserve: divideUp(leg.feeReserve * numBaseLots, leg.numBaseLots),
    collateral: ceilCents(divideUp(leg.collateral * numBaseLots, leg.numBaseLots)),
  };
}

// The whole share goes in as the deposit; the contracts it buys are floored to Jupiter's increment.
function scaleEvent(leg: EventLeg, share: bigint): EventLeg {
  const { contractIncrementMicro: increment, contractScale, payoutPerContract } = config.event;
  const estimatedContractsMicro = leg.estimatedContractsMicro * share / leg.deposit / increment * increment;
  const estimatedPayout = estimatedContractsMicro * payoutPerContract / contractScale;
  return {
    ...leg,
    deposit: share,
    estimatedContractsMicro,
    estimatedPayout,
    reason: leg.reason.replace(/^pays about \$[\d.,]+/, `pays about ${formatMoney(estimatedPayout)}`),
  };
}

// The least whole-cent share a leg takes: one perp lot, or an event's minimum order (and one contract increment).
function legMinimum(leg: Leg): bigint {
  if (leg.kind === "perp") return ceilCents(divideUp(leg.collateral, leg.numBaseLots));
  const { contractIncrementMicro: increment, minimumDeposit } = config.event;
  const increments = ceilCents(divideUp(leg.deposit * increment, leg.estimatedContractsMicro));
  return increments > minimumDeposit ? increments : minimumDeposit;
}

/** The least amount a call on this basket takes: its legs' equal whole-cent shares each fill that leg's own minimum. */
export function minimumOf({ legs }: Basket): bigint {
  if (legs.length === 0) throw new RangeError("A basket needs legs");
  return BigInt(legs.length) * legs.reduce((highest, leg) => {
    const need = legMinimum(leg);
    return need > highest ? need : highest;
  }, 0n);
}

/**
 * Sizes a basket for a called amount, in equal weights: each of its n legs gets floor(amount / n) in whole cents,
 * a perp floored to whole lots and an event to Jupiter's contract increment. Cents left over stay unspent, so the
 * legs never spend more than the amount. Under the minimum (minimumOf) nothing is sized: the result says the minimum.
 */
export function sizeBasket(basket: Basket, amountMicros: bigint): SizedBasket {
  const minimumMicros = minimumOf(basket);
  if (amountMicros < minimumMicros) return { kind: "below_minimum", minimumMicros };
  const share = floorCents(amountMicros / BigInt(basket.legs.length));
  const legs = basket.legs.map((leg) => (leg.kind === "perp" ? scalePerp(leg, share) : scaleEvent(leg, share)));
  const spentMicros = legs.reduce((total, leg) => total + spendOf(leg), 0n);
  if (spentMicros > amountMicros) throw new Error("A sized basket spent past its amount");
  return { kind: "sized", basket: { ...basket, legs }, spentMicros };
}
