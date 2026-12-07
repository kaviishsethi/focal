import { BPS, config, MICRO_PER_CENT } from "./config.ts";
import { divideUp, formatMoney } from "./money.ts";
import { legsByPart } from "./thesis.ts";
import { tokensFor } from "./spot.ts";
import type { Basket, EventLeg, Leg, PerpLeg, SpotLeg } from "./types.ts";

export const sizeConfig = {
  /** A perp-and-event part's event, the kicker, takes this share of the part, or its own minimum when that's more. */
  kickerBps: 2_500n,
} as const;

export type SizedBasket =
  | { kind: "sized"; basket: Basket; spentMicros: bigint }
  | { kind: "below_minimum"; minimumMicros: bigint };

const floorCents = (micros: bigint) => micros / MICRO_PER_CENT * MICRO_PER_CENT;
const ceilCents = (micros: bigint) => divideUp(micros, MICRO_PER_CENT) * MICRO_PER_CENT;
export const spendOf = (leg: Leg) => leg.kind === "perp" ? leg.collateral : leg.kind === "spot" ? leg.usdcMicros : leg.deposit;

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

// The whole share is spent on the token; the tokens it buys at the quoted price are rounded down.
function scaleSpot(leg: SpotLeg, share: bigint): SpotLeg {
  return { ...leg, usdcMicros: share, estimatedTokensAtomic: tokensFor(share, leg.entryPriceMicros, leg.decimals) };
}

function scaleLeg(leg: Leg, share: bigint): Leg {
  return leg.kind === "perp" ? scalePerp(leg, share) : leg.kind === "spot" ? scaleSpot(leg, share) : scaleEvent(leg, share);
}

// The least whole-cent share a leg takes: one perp lot, a spot leg's minimum, or an event's minimum order (and one
// contract increment).
function legMinimum(leg: Leg): bigint {
  if (leg.kind === "perp") return ceilCents(divideUp(leg.collateral, leg.numBaseLots));
  if (leg.kind === "spot") return config.spot.minimumMicros;
  const { contractIncrementMicro: increment, minimumDeposit } = config.event;
  const increments = ceilCents(divideUp(leg.deposit * increment, leg.estimatedContractsMicro));
  return increments > minimumDeposit ? increments : minimumDeposit;
}

/** A part's legs are one perp or spot leg and one event: the event is the kicker. */
const isPaired = (legs: readonly Leg[]) =>
  legs.length === 2 && legs.some((leg) => leg.kind !== "event") && legs.some((leg) => leg.kind === "event");

/**
 * Each leg's whole-cent share of one part's amount, in leg order, or undefined when a leg would fall under its own
 * minimum. A perp (or spot leg) and an event: the event gets a quarter, or its minimum when that's more, and the perp
 * (or spot leg) the rest.
 * Anything else: equal shares, the leftover cents unspent.
 */
function partShares(legs: readonly Leg[], amount: bigint): bigint[] | undefined {
  if (isPaired(legs)) {
    const quarter = floorCents(amount * sizeConfig.kickerBps / BPS);
    const event = legs.find((leg) => leg.kind === "event")!;
    const minimum = legMinimum(event);
    const kicker = quarter > minimum ? quarter : minimum;
    const shares = legs.map((leg) => (leg.kind === "event" ? kicker : amount - kicker));
    return shares.every((share, index) => share >= legMinimum(legs[index]!)) ? shares : undefined;
  }
  const share = floorCents(amount / BigInt(legs.length));
  return legs.every((leg) => share >= legMinimum(leg)) ? legs.map(() => share) : undefined;
}

/** The least whole-cent amount a part takes: each share at its leg's minimum. */
function partMinimum(legs: readonly Leg[]): bigint {
  if (!isPaired(legs)) return BigInt(legs.length) * legs.reduce((high, leg) => (legMinimum(leg) > high ? legMinimum(leg) : high), 0n);
  const event = legMinimum(legs.find((leg) => leg.kind === "event")!);
  const perp = legMinimum(legs.find((leg) => leg.kind !== "event")!);
  // The perp's share is the rest after the kicker, at most three quarters of the part: both bounds hold here, and
  // the cent rounding of the quarter settles within a few cents.
  let amount = event + perp;
  const threeQuarters = ceilCents(divideUp(perp * BPS, BPS - sizeConfig.kickerBps));
  if (threeQuarters > amount) amount = threeQuarters;
  while (!partShares(legs, amount)) amount += MICRO_PER_CENT;
  return amount;
}

/** The least amount a call on this basket takes: every part's equal whole-cent share at that part's own minimum. */
export function minimumOf(basket: Basket): bigint {
  const parts = legsByPart(basket);
  if (parts.length === 0) throw new RangeError("A basket needs legs");
  return BigInt(parts.length) * parts.reduce((high, legs) => (partMinimum(legs) > high ? partMinimum(legs) : high), 0n);
}

/**
 * Sizes a basket for a called amount. Each thesis part (one per belief, legsByPart) gets an equal whole-cent share;
 * inside a part, a perp (or spot leg) and an event split it a quarter to the event (its minimum when that's more) and
 * the rest to the perp, and anything else splits it equally. A perp is floored to whole lots, an event to Jupiter's
 * contract increment and a spot leg spends exactly its share, so the legs never spend more than the amount: cents
 * left over stay unspent. Under the minimum
 * (minimumOf) nothing is sized: the result says the minimum.
 */
export function sizeBasket(basket: Basket, amountMicros: bigint): SizedBasket {
  const minimumMicros = minimumOf(basket);
  if (amountMicros < minimumMicros) return { kind: "below_minimum", minimumMicros };
  const parts = legsByPart(basket);
  const partAmount = floorCents(amountMicros / BigInt(parts.length));
  const shares = new Map<Leg, bigint>();
  for (const legs of parts) {
    const split = partShares(legs, partAmount);
    if (!split) throw new Error("A basket at its minimum has a leg under its own");
    legs.forEach((leg, index) => shares.set(leg, split[index]!));
  }
  const legs = basket.legs.map((leg) => scaleLeg(leg, shares.get(leg)!));
  const spentMicros = legs.reduce((total, leg) => total + spendOf(leg), 0n);
  if (spentMicros > amountMicros) throw new Error("A sized basket spent past its amount");
  return { kind: "sized", basket: { ...basket, legs }, spentMicros };
}
