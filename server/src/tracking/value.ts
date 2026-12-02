// What a held basket is worth now, in integer micro-USD, always rounded down. A 1x perp is its
// collateral plus its gain or loss at the mark, never below zero. An event leg is its contracts at the
// held side's best bid (never the mid) and, once its market resolves, $1 a contract if that side won
// and nothing if it lost.
import { config } from "../basket/config.ts";
import type { PerpMarket } from "../basket/index.ts";
import { record } from "../venues/http.ts";
import type { HeldEvent, HeldPerp } from "./holdings.ts";

/** A market as tracking reads it: open with each side's best bid, resolved to a side, or neither (closed, unreadable). */
export type MarketState =
  | { kind: "open"; yesBid: bigint | null; noBid: bigint | null }
  | { kind: "resolved"; result: "yes" | "no" }
  | { kind: "unknown" };

const unknown: MarketState = { kind: "unknown" };

/** Rounds toward negative infinity, so a loss is never understated by a micro. */
function floorDivide(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return (numerator % denominator !== 0n) && ((numerator < 0n) !== (denominator < 0n)) ? quotient - 1n : quotient;
}

/** A perp leg at `market`'s mark, or undefined without a usable mark. */
export function perpValue(leg: HeldPerp, market: Pick<PerpMarket, "mark" | "baseLotsDecimals"> | undefined): bigint | undefined {
  if (!market || market.mark === null || market.mark <= 0n) return undefined;
  const sign = leg.side === "long" ? 1n : -1n;
  const pnl = floorDivide(sign * leg.numBaseLots * (market.mark - leg.entry), 10n ** BigInt(market.baseLotsDecimals));
  const value = leg.collateral + pnl;
  return value > 0n ? value : 0n;
}

/** An event leg at its market's state, or undefined when the market can't value it now. */
export function eventValue(leg: HeldEvent, state: MarketState): bigint | undefined {
  const { contractScale, payoutPerContract } = config.event;
  if (state.kind === "resolved") return state.result === leg.outcome ? leg.contractsMicro * payoutPerContract / contractScale : 0n;
  if (state.kind !== "open") return undefined;
  const best = leg.outcome === "yes" ? state.yesBid : state.noBid;
  return best === null ? undefined : leg.contractsMicro * best / contractScale;
}

// No bid (zero, like a closed market's prices) can't value a leg: an empty book for a moment isn't a total loss.
const bid = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? BigInt(value) : null);

/**
 * Jupiter's GET /markets/{id}. Prices are integer micro-USD, and the sell price of a side is its best
 * bid. A market is resolved once `result` names a side; open only while its status is "open". Anything
 * else, or a reply for another market, can't value a leg. Re-check `result` against a live resolved
 * market before relying on it: no resolved market has been recorded yet.
 */
export function parseMarketState(body: unknown, marketId: string): MarketState {
  const market = record(body);
  if (!market || market.marketId !== marketId) return unknown;
  const result = typeof market.result === "string" ? market.result.trim().toLowerCase() : "";
  if (result === "yes" || result === "no") return { kind: "resolved", result };
  if (market.status !== "open") return unknown;
  const pricing = record(market.pricing);
  return { kind: "open", yesBid: bid(pricing?.sellYesPriceUsd), noBid: bid(pricing?.sellNoPriceUsd) };
}
