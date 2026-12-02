import { BPS, config, MICRO_PER_CENT, MICRO_PER_USD } from "./config.ts";
import { divideUp } from "./money.ts";
import type { Direction, PerpLeg, PerpMarket } from "./types.ts";

export function isEligiblePerp(market: PerpMarket): market is PerpMarket & { mark: bigint } {
  return market.marketStatus === "active" && market.mark !== null && market.mark > 0n;
}

export function sizePerp(
  market: PerpMarket & { mark: bigint },
  direction: Direction,
  budget: bigint,
): PerpLeg | null {
  const long = direction === "up";
  const { limitBps, feeReserveMultiplier, leverage } = config.perp;
  const limitNumerator = market.mark * (long ? BPS + limitBps : BPS - limitBps);
  const limitDenominator = BPS * MICRO_PER_CENT;
  const priceLimit = MICRO_PER_CENT * (long
    ? divideUp(limitNumerator, limitDenominator)
    : limitNumerator / limitDenominator);
  if (priceLimit <= 0n || budget < MICRO_PER_CENT) return null;

  const lotsPerBase = 10n ** BigInt(market.baseLotsDecimals);
  const feeFactor = market.takerFee * feeReserveMultiplier;
  const collateralNumerator = priceLimit * (MICRO_PER_USD + feeFactor);
  const collateralDenominator = lotsPerBase * MICRO_PER_USD;
  const spendable = budget / MICRO_PER_CENT * MICRO_PER_CENT;
  // The budget is a whole number of cents, so the inverse also bounds cent-rounded collateral.
  const numBaseLots = spendable * collateralDenominator / collateralNumerator;
  if (numBaseLots < 1n) return null;

  const notionalNumerator = numBaseLots * priceLimit;
  // A loss beyond collateral would need a gap past liquidation, roughly a 95%+ move at 1x.
  const collateral = divideUp(numBaseLots * collateralNumerator, collateralDenominator * MICRO_PER_CENT)
    * MICRO_PER_CENT;
  return {
    kind: "perp",
    symbol: market.symbol,
    side: long ? "long" : "short",
    numBaseLots,
    priceLimit,
    mark: market.mark,
    notional: divideUp(notionalNumerator, lotsPerBase),
    fee: divideUp(notionalNumerator * feeFactor, collateralDenominator),
    collateral,
    leverage,
    reason: `gains if ${market.symbol.toLowerCase()} goes ${direction}`,
  };
}
