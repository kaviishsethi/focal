import { BPS, config, MICRO_PER_CENT, MICRO_PER_USD } from "./config.ts";
import { divideUp } from "./money.ts";
import type { Direction, PerpLeg, PerpMarket } from "./types.ts";

export function isEligiblePerp(market: PerpMarket): market is PerpMarket & { mark: bigint } {
  return market.marketStatus === "active" && market.mark !== null && market.mark > 0n;
}

/**
 * One lot of a 1x perp at the market's mark, the leg a card offers and sizeBasket scales to a called amount. Its
 * collateral and fee reserve are exact to the micro-dollar, rounded up, so scaling loses no lot to cent rounding; on a
 * market whose lot costs under a cent it is the fewest lots that cost a cent, for the same reason.
 */
export function quotePerp(market: PerpMarket & { mark: bigint }, direction: Direction): PerpLeg | null {
  const long = direction === "up";
  const { limitBps, feeReserveMultiplier, leverage } = config.perp;
  const lotsPerBase = 10n ** BigInt(market.baseLotsDecimals);
  const tick = BigInt(market.tickSize) * lotsPerBase;
  const upperPrice = divideUp(market.mark * (BPS + limitBps), BPS * tick) * tick;
  const priceLimit = long ? upperPrice : market.mark * (BPS - limitBps) / (BPS * tick) * tick;
  if (priceLimit <= 0n) return null;

  const feeFactor = market.takerFee * feeReserveMultiplier;
  const collateralNumerator = upperPrice * (MICRO_PER_USD + feeFactor);
  const collateralDenominator = lotsPerBase * MICRO_PER_USD;
  const numBaseLots = divideUp(MICRO_PER_CENT * collateralDenominator, collateralNumerator);
  const notionalNumerator = numBaseLots * upperPrice;
  // A loss beyond collateral would need a gap past liquidation, roughly a 95%+ move at 1x.
  return {
    kind: "perp",
    symbol: market.symbol,
    side: long ? "long" : "short",
    numBaseLots,
    priceLimit,
    mark: market.mark,
    notional: divideUp(notionalNumerator, lotsPerBase),
    feeReserve: divideUp(notionalNumerator * feeFactor, collateralDenominator),
    collateral: divideUp(numBaseLots * collateralNumerator, collateralDenominator),
    leverage,
    reason: `gains if ${market.symbol.toLowerCase()} goes ${direction}`,
  };
}
