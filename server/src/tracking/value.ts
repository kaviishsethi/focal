// What a held basket is worth now, in integer micro-USD, always rounded down. A 1x perp is its
// collateral plus its gain or loss at the mark, never below zero. An open event leg is its contracts
// at the mid of the held side's best bid and best ask, so the spread paid to get in isn't shown as a
// loss; once its market resolves, $1 a contract if that side won and nothing if it lost. A spot holding
// is its tokens at the token's price now.
import { config } from "../basket/config.ts";
import type { PerpMarket, SpotMarket } from "../basket/index.ts";
import { record } from "../venues/http.ts";
import type { HeldEvent, HeldPerp, HeldSpot } from "./holdings.ts";

/** One side's best bid and best ask, micro-USD a contract. */
export interface Quote {
  bid: bigint;
  ask: bigint;
}

/** A market as tracking reads it: open with each side's quote, resolved to a side, or neither (closed, unreadable). */
export type MarketState =
  | { kind: "open"; yes: Quote | null; no: Quote | null }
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

/** A spot holding at its token's price, or undefined without a fresh price for that same mint. */
export function spotValue(leg: HeldSpot, market: Pick<SpotMarket, "mint" | "decimals" | "priceMicros"> | undefined): bigint | undefined {
  if (!market || market.mint !== leg.mint || market.decimals !== leg.decimals || market.priceMicros === null || market.priceMicros <= 0n) {
    return undefined;
  }
  return leg.tokensAtomic * market.priceMicros / 10n ** BigInt(leg.decimals);
}

/** An event leg at its market's state, or undefined when the market can't value it now. */
export function eventValue(leg: HeldEvent, state: MarketState): bigint | undefined {
  const { contractScale, payoutPerContract } = config.event;
  if (state.kind === "resolved") return state.result === leg.outcome ? leg.contractsMicro * payoutPerContract / contractScale : 0n;
  if (state.kind !== "open") return undefined;
  const quote = state[leg.outcome];
  return quote === null ? undefined : leg.contractsMicro * (quote.bid + quote.ask) / (2n * contractScale);
}

const price = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : null);

/**
 * A side with both a bid and an ask. Jupiter prices an empty side as a $0 bid, and an empty ask as
 * $1, the mirror of no bid on the other side: neither can value a leg, and an empty book for a moment
 * isn't a total loss.
 */
function quote(bid: unknown, ask: unknown): Quote | null {
  const [b, a] = [price(bid), price(ask)];
  return b !== null && a !== null && b > 0n && b <= a && a < config.event.payoutPerContract ? { bid: b, ask: a } : null;
}

/**
 * Jupiter's GET /markets/{id}, as recorded from resolved and closed markets on 2 Dec 2026
 * (test/fixtures/jupiter-resolved-markets.json). Prices are integer micro-USD; a side's buy price is
 * its best ask and its sell price its best bid.
 * - Resolved: `status` "closed" and `result` "yes" or "no", every price zero.
 * - Open: `status` "open", `result` null, before `closeTime` (Unix seconds).
 * - Closed but not resolved: still "open" with a null `result` past `closeTime`, its prices left over
 *   from trading. It can't value a leg until it resolves, nor can anything else, or a reply for
 *   another market.
 */
export function parseMarketState(body: unknown, marketId: string, now: number): MarketState {
  const market = record(body);
  if (!market || market.marketId !== marketId) return unknown;
  if (market.status === "closed" && (market.result === "yes" || market.result === "no")) {
    return { kind: "resolved", result: market.result };
  }
  const closeTime = market.closeTime;
  if (market.status !== "open" || market.result !== null || typeof closeTime !== "number" || closeTime * 1_000 <= now) {
    return unknown;
  }
  const pricing = record(market.pricing);
  return {
    kind: "open",
    yes: quote(pricing?.sellYesPriceUsd, pricing?.buyYesPriceUsd),
    no: quote(pricing?.sellNoPriceUsd, pricing?.buyNoPriceUsd),
  };
}
