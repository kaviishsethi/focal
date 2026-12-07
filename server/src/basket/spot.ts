// A spot leg: a curated SPL token bought with USDC through Jupiter, quoted at the token's live price.
// It's a 1x long: it gains or loses with the token's price and can lose at most what went in. Only a
// belief that the token goes up gets one; a spot token can't be shorted, so a fade turns it into the
// matching Phoenix perp's short (fade.ts) or leaves it out.
import { config } from "./config.ts";
import type { SpotLeg, SpotMarket } from "./types.ts";

export function isPricedSpot(market: SpotMarket): market is SpotMarket & { priceMicros: bigint } {
  return market.priceMicros !== null && market.priceMicros > 0n;
}

/** The tokens `usdcMicros` buys at `priceMicros` a whole token, in base units, rounded down. */
export const tokensFor = (usdcMicros: bigint, priceMicros: bigint, decimals: number) =>
  usdcMicros * 10n ** BigInt(decimals) / priceMicros;

/** The leg a card offers: the token at its live price, at the least a spot leg takes; sizeBasket scales it. */
export function quoteSpot(market: SpotMarket & { priceMicros: bigint }): SpotLeg {
  const usdcMicros = config.spot.minimumMicros;
  return {
    kind: "spot",
    symbol: market.symbol,
    name: market.name,
    mint: market.mint,
    decimals: market.decimals,
    side: "buy",
    usdcMicros,
    entryPriceMicros: market.priceMicros,
    estimatedTokensAtomic: tokensFor(usdcMicros, market.priceMicros, market.decimals),
    reason: `gains if ${market.symbol.toLowerCase()} goes up`,
  };
}

/**
 * The Phoenix perp a spot token's fade shorts: the same underlying under Phoenix's symbol. A token
 * that isn't the same asset as any perp (a staked SOL, say) has none.
 */
const perpSymbols: Readonly<Record<string, string>> = {
  SOL: "SOL", WBTC: "BTC", WETH: "ETH", BONK: "kBONK", JUP: "JUP", WIF: "WIF", PYTH: "PYTH", RAY: "RAY", HNT: "HNT",
};

export const spotPerpSymbol = (symbol: string): string | undefined => perpSymbols[symbol];
