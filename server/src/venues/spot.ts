// Spot Solana: the curated SPL tokens Bluff buys through Jupiter's swap, and their live USD prices.
// The registry is the one allowlist: canonical mainnet mints, fixed here, never read from a model or
// an API. The basket engine reads it through the catalog (Catalog.spots), and the signing guard
// (wallets/sign.ts) refuses a spot swap into or out of any mint not on it.
//
// Prices come from Jupiter's Price API (GET /price/v3?ids=…), keyed when JUPITER_API_KEY is set. A
// price is kept from its last good read and served until it's older than the basket's catalog age
// (basket config maxCatalogAgeMs); after that the token reads as unpriced, so a rate limit or an
// outage leaves spot legs out rather than quoting a stale price.
import { config } from "../basket/config.ts";
import type { SpotMarket } from "../basket/index.ts";
import { decimalToMicro } from "../basket/money.ts";
import { record, VenueHttp } from "./http.ts";
import type { VenueOptions } from "./http.ts";

export type SpotToken = Omit<SpotMarket, "priceMicros">;

export const SPOT_TOKENS: readonly SpotToken[] = [
  { symbol: "SOL", name: "Solana", mint: "So11111111111111111111111111111111111111112", decimals: 9, aliases: ["sol", "solana", "wsol", "wrapped sol"] },
  {
    symbol: "JITOSOL", name: "Jito Staked SOL", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", decimals: 9,
    aliases: ["jitosol", "jito", "jito sol", "jito staked sol"],
  },
  { symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6, aliases: ["jup", "jupiter"] },
  {
    symbol: "WBTC", name: "Wrapped Bitcoin", mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", decimals: 8,
    aliases: ["wbtc", "bitcoin", "btc", "wrapped bitcoin"],
  },
  {
    symbol: "WETH", name: "Wrapped Ether", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", decimals: 8,
    aliases: ["weth", "ethereum", "eth", "ether", "wrapped ether"],
  },
  { symbol: "BONK", name: "Bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5, aliases: ["bonk"] },
  { symbol: "WIF", name: "dogwifhat", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6, aliases: ["wif", "dogwifhat"] },
  { symbol: "PYTH", name: "Pyth Network", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", decimals: 6, aliases: ["pyth", "pyth network"] },
  { symbol: "RAY", name: "Raydium", mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", decimals: 6, aliases: ["ray", "raydium"] },
  { symbol: "HNT", name: "Helium", mint: "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux", decimals: 8, aliases: ["hnt", "helium"] },
];

const byMint = new Map(SPOT_TOKENS.map((token) => [token.mint, token]));

/** The allowlisted token with this mint, or undefined for any other. */
export const spotToken = (mint: string): SpotToken | undefined => byMint.get(mint);

export const spotPriceIntervalMs = 15_000;

/**
 * Jupiter's price response, by mint, in micro-USD per whole token (rounded down). Reads Price API v2's
 * `{ data: { [mint]: { price } } }` and v3's `{ [mint]: { usdPrice } }`; anything else, or a price that
 * isn't a positive decimal, is left out. Only allowlisted mints are kept.
 */
export function parseJupiterPrices(body: unknown): Map<string, bigint> {
  const root = record(body);
  const rows = record(root?.data) ?? root;
  const prices = new Map<string, bigint>();
  for (const { mint, decimals } of SPOT_TOKENS) {
    const row = record(rows?.[mint]);
    if (typeof row?.decimals === "number" && row.decimals !== decimals) continue;
    const raw = row?.price ?? row?.usdPrice;
    if (typeof raw !== "string" && typeof raw !== "number") continue;
    try {
      const micros = decimalToMicro(raw);
      if (micros > 0n) prices.set(mint, micros);
    } catch {
      // Not a nonnegative decimal: unpriced.
    }
  }
  return prices;
}

/** The allowlisted tokens' prices from Jupiter, each served while it's fresh. */
export class SpotPriceClient {
  private readonly http: VenueHttp;
  private prices = new Map<string, { priceMicros: bigint; asOf: number }>();

  constructor(options: VenueOptions = {}, apiKey = process.env.JUPITER_API_KEY) {
    this.http = new VenueHttp("jupiter price", "https://api.jup.ag", 0, apiKey ? { "x-api-key": apiKey } : {}, options);
  }

  get refused(): boolean { return this.http.refused; }

  /** One read of every allowlisted price. A failed read keeps the last good prices, which then age out. */
  async refresh(): Promise<void> {
    const body = await this.http.get(`/price/v3?ids=${SPOT_TOKENS.map(({ mint }) => mint).join(",")}`);
    const asOf = this.http.now();
    for (const [mint, priceMicros] of parseJupiterPrices(body)) this.prices.set(mint, { priceMicros, asOf });
  }

  /** Every allowlisted token, priced where its last read is no older than the catalog's age limit. */
  forTime(now: number): SpotMarket[] {
    return SPOT_TOKENS.map((token) => {
      const price = this.refused ? undefined : this.prices.get(token.mint);
      const fresh = price && now - price.asOf <= config.maxCatalogAgeMs;
      return { ...token, priceMicros: fresh ? price.priceMicros : null };
    });
  }

  stop(): void { this.http.stop(); }
}
