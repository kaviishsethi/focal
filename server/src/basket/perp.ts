import { BPS, config, MICRO_PER_CENT, MICRO_PER_USD } from "./config.ts";
import { divideUp } from "./money.ts";
import type { Direction, PerpLeg, PerpMarket } from "./types.ts";

export function isEligiblePerp(market: PerpMarket): market is PerpMarket & { mark: bigint } {
  return market.marketStatus === "active" && market.mark !== null && market.mark > 0n;
}

/** The highest whole-number isolated leverage allowed on `market`, bounded by both Phoenix and focal's cap. */
export function marketMaxLeverage(market: Pick<PerpMarket, "maxLeverage">): number {
  const venueMax = market.maxLeverage ?? config.perp.maxLeverage;
  return Math.max(1, Math.min(config.perp.maxLeverage, Math.floor(venueMax)));
}

/**
 * One lot of an isolated perp at `leverage` (default 1x) at the market's mark, the leg a card offers and sizeBasket
 * scales to a called amount. Its collateral (initial margin plus fee reserve on full notional) is exact to the
 * micro-dollar, rounded up, so scaling loses no lot to cent rounding; on a market whose lot costs under a cent it is
 * the fewest lots that cost a cent, for the same reason.
 */
export function quotePerp(
  market: PerpMarket & { mark: bigint },
  direction: Direction,
  leverage: number = config.perp.leverage,
): PerpLeg | null {
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > marketMaxLeverage(market)) return null;
  const long = direction === "up";
  const { limitBps, feeReserveMultiplier } = config.perp;
  const lev = BigInt(leverage);
  const lotsPerBase = 10n ** BigInt(market.baseLotsDecimals);
  const tick = BigInt(market.tickSize) * lotsPerBase;
  const upperPrice = divideUp(market.mark * (BPS + limitBps), BPS * tick) * tick;
  const priceLimit = long ? upperPrice : market.mark * (BPS - limitBps) / (BPS * tick) * tick;
  if (priceLimit <= 0n) return null;

  const feeFactor = market.takerFee * feeReserveMultiplier;
  // Initial margin is upperPrice / lev per base unit; taker fee reserve stays on full notional.
  const collateralNumerator = upperPrice * (MICRO_PER_USD + lev * feeFactor);
  const collateralDenominator = lotsPerBase * MICRO_PER_USD * lev;
  const feeDenominator = lotsPerBase * MICRO_PER_USD;
  const numBaseLots = divideUp(MICRO_PER_CENT * collateralDenominator, collateralNumerator);
  const notionalNumerator = numBaseLots * upperPrice;
  // Each perp lives in an isolated Phoenix subaccount, so max loss stays bounded by collateral.
  return {
    kind: "perp",
    symbol: market.symbol,
    side: long ? "long" : "short",
    numBaseLots,
    priceLimit,
    mark: market.mark,
    notional: divideUp(notionalNumerator, lotsPerBase),
    feeReserve: divideUp(notionalNumerator * feeFactor, feeDenominator),
    collateral: divideUp(numBaseLots * collateralNumerator, collateralDenominator),
    leverage,
    reason: `gains if ${market.symbol.toLowerCase()} goes ${direction}`,
  };
}
