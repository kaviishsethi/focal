// Spot Solana: curated SPL tokens + dynamically synced Jupiter-verified Solana RWAs (xStocks, Ondo, PreStocks,
// Backpack Securities, tokenized gold) and blue-chip spot tokens bought through Jupiter's swap, with live USD prices.
// Only allowlisted/verified mints are accepted; the signing guard (wallets/sign.ts) refuses any other mint and enforces
// the exact SPL Token vs Token-2022 program per mint.
//
// Prices come from Jupiter's Price API (GET /price/v3?ids=…), batched in chunks of 50 mints, keyed when
// JUPITER_API_KEY is set. Stale prices older than maxCatalogAgeMs read as unpriced.
import { config } from "../basket/config.ts";
import type { AssetClass, SpotMarket } from "../basket/index.ts";
import { decimalToMicro } from "../basket/money.ts";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../wallets/policy.ts";
import { record, VenueHttp } from "./http.ts";
import type { VenueOptions } from "./http.ts";

export type SpotToken = Omit<SpotMarket, "priceMicros">;

export const SPOT_TOKENS: readonly SpotToken[] = [
  { symbol: "SOL", name: "Solana", mint: "So11111111111111111111111111111111111111112", decimals: 9, aliases: ["sol", "solana", "wsol", "wrapped sol"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM },
  {
    symbol: "JITOSOL", name: "Jito Staked SOL", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", decimals: 9,
    aliases: ["jitosol", "jito", "jito sol", "jito staked sol"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM,
  },
  { symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6, aliases: ["jup", "jupiter"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM },
  {
    symbol: "WBTC", name: "Wrapped Bitcoin", mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", decimals: 8,
    aliases: ["wbtc", "bitcoin", "btc", "wrapped bitcoin"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM,
  },
  {
    symbol: "WETH", name: "Wrapped Ether", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", decimals: 8,
    aliases: ["weth", "ethereum", "eth", "ether", "wrapped ether"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM,
  },
  { symbol: "BONK", name: "Bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5, aliases: ["bonk"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM },
  { symbol: "WIF", name: "dogwifhat", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6, aliases: ["wif", "dogwifhat"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM },
  { symbol: "PYTH", name: "Pyth Network", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", decimals: 6, aliases: ["pyth", "pyth network"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM },
  { symbol: "RAY", name: "Raydium", mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", decimals: 6, aliases: ["ray", "raydium"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM },
  { symbol: "HNT", name: "Helium", mint: "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux", decimals: 8, aliases: ["hnt", "helium"], assetClass: "crypto", tokenProgram: TOKEN_PROGRAM },
];

const byMint = new Map(SPOT_TOKENS.map((token) => [token.mint, token]));
const verifiedByMint = new Map<string, SpotToken>();
let verifiedList: SpotToken[] = [];

/** Registers dynamically synced Jupiter-verified spot tokens (RWAs + blue-chip crypto) into the runtime allowlist. */
export function registerVerifiedSpots(tokens: readonly SpotToken[]): void {
  verifiedByMint.clear();
  const next: SpotToken[] = [];
  for (const token of tokens) {
    if (token.mint === USDC_MINT || byMint.has(token.mint) || verifiedByMint.has(token.mint)) continue;
    verifiedByMint.set(token.mint, token);
    next.push(token);
  }
  verifiedList = next;
}

/** Clears dynamically registered verified tokens (mainly for isolated tests). */
export function clearVerifiedSpots(): void {
  verifiedByMint.clear();
  verifiedList = [];
}

/** All allowlisted spot tokens: pinned baseline first, followed by synced Jupiter-verified tokens. */
export function allSpotTokens(): readonly SpotToken[] {
  return verifiedList.length ? [...SPOT_TOKENS, ...verifiedList] : SPOT_TOKENS;
}

/** The allowlisted token with this mint (baseline or Jupiter-verified), or undefined for any other. */
export const spotToken = (mint: string): SpotToken | undefined => byMint.get(mint) ?? verifiedByMint.get(mint);

export const spotPriceIntervalMs = 25_000;
export const verifiedRegistryIntervalMs = 15 * 60_000;
const priceBatchSize = 50;
const maxVerifiedTokens = 400;
const base58Mint = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const rwaTags = new Set(["rwa", "stocks", "equities", "xstocks", "ondo", "commodities", "prestocks", "backpack"]);
const stableSymbols = new Set(["USDC", "USDT", "PYUSD", "USDS", "DAI", "FDUSD", "USDE", "USDG", "EURC", "AUSD", "USX", "USD1"]);
const commoditySymbols = new Set(["GLDX", "SLVX", "USOX", "XAUT0", "XAUT", "PAXG", "GOLD", "VNXAU", "CGLD", "COPPERX"]);

function cleanRwaName(raw: string): string {
  return raw
    .replace(/\s*-\s*Backpack Securities$/i, "")
    .replace(/\s+(?:xStock|PreStocks?|Ondo Tokenized|Tokenized)$/i, "")
    .replace(/\s*\(Ondo(?:\s+Tokenized)?\)$/i, "")
    .trim();
}

function classifyVerified(symbol: string, name: string, tags: ReadonlySet<string>): AssetClass {
  const upper = symbol.toUpperCase();
  if (tags.has("commodities") || commoditySymbols.has(upper) || /\b(?:gold|silver|crude|oil|copper)\b/i.test(name)) {
    return "commodity";
  }
  if (tags.has("stocks") || tags.has("equities") || tags.has("xstocks") || tags.has("prestocks") || tags.has("backpack")
    || (tags.has("ondo") && upper !== "ONDO")) {
    return "equity";
  }
  return "crypto";
}

function aliasesForVerified(symbol: string, name: string): string[] {
  const out = new Set<string>([symbol.toLowerCase()]);
  const clean = cleanRwaName(name).toLowerCase();
  if (clean.length >= 2) out.add(clean);
  if (name.trim().toLowerCase() !== clean && name.trim().length >= 2) out.add(name.trim().toLowerCase());
  return [...out];
}

export interface ParsedVerifiedTokens {
  tokens: SpotToken[];
  prices: Map<string, bigint>;
}

/**
 * Parses Jupiter's `GET /tokens/v2/tag?query=verified` payload into verified, liquid Solana RWA & top crypto spot
 * tokens with their exact token program (`TOKEN_PROGRAM` or `TOKEN_2022_PROGRAM`) and initial prices.
 */
export function parseVerifiedJupiterTokens(
  body: unknown,
  options: { minRwaLiquidityUsd?: number; minCryptoLiquidityUsd?: number; maxTokens?: number } = {},
): ParsedVerifiedTokens {
  if (!Array.isArray(body)) return { tokens: [], prices: new Map() };
  const minRwaLiq = options.minRwaLiquidityUsd ?? 1_000;
  const minCryptoLiq = options.minCryptoLiquidityUsd ?? 500_000;
  const maxTokens = options.maxTokens ?? maxVerifiedTokens;

  const baselineSymbols = new Set(SPOT_TOKENS.map((t) => t.symbol.toUpperCase()));
  const candidates: { token: SpotToken; liquidity: number; isRwa: boolean; priceMicros?: bigint }[] = [];

  for (const item of body) {
    const row = record(item);
    if (!row || row.isVerified !== true) continue;
    const mint = typeof row.id === "string" ? row.id.trim() : "";
    const symbol = typeof row.symbol === "string" ? row.symbol.trim() : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const decimals = row.decimals;
    const tokenProgram = typeof row.tokenProgram === "string" ? row.tokenProgram : "";
    const tags = new Set(Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase()) : []);
    const liquidity = typeof row.liquidity === "number" && Number.isFinite(row.liquidity) ? row.liquidity : 0;

    if (!base58Mint.test(mint) || mint === USDC_MINT || byMint.has(mint)) continue;
    if (!symbol || symbol.length > 16 || !name || !tags.has("verified")) continue;
    if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > 12) continue;
    if (tokenProgram !== TOKEN_PROGRAM && tokenProgram !== TOKEN_2022_PROGRAM) continue;
    if (stableSymbols.has(symbol.toUpperCase()) || tags.has("stable")) continue;
    if (baselineSymbols.has(symbol.toUpperCase())) continue;

    const isRwa = [...tags].some((tag) => rwaTags.has(tag));
    if (isRwa ? liquidity < minRwaLiq : liquidity < minCryptoLiq) continue;

    const assetClass = classifyVerified(symbol, name, tags);
    const logoUri = typeof row.icon === "string" && /^https:\/\//i.test(row.icon) ? row.icon : undefined;
    let priceMicros: bigint | undefined;
    if (typeof row.usdPrice === "number" && Number.isFinite(row.usdPrice) && row.usdPrice > 0) {
      try {
        const parsed = decimalToMicro(row.usdPrice);
        if (parsed > 0n) priceMicros = parsed;
      } catch {
        // Ignore unparseable price.
      }
    }
    candidates.push({
      token: {
        symbol,
        name: cleanRwaName(name) || name,
        mint,
        decimals,
        aliases: aliasesForVerified(symbol, name),
        assetClass,
        tokenProgram,
        ...(logoUri ? { logoUri } : {}),
      },
      liquidity,
      isRwa,
      priceMicros,
    });
  }

  // Prefer RWA tokens first, then highest liquidity; deduplicate by uppercase symbol so tickers never collide.
  candidates.sort((a, b) => Number(b.isRwa) - Number(a.isRwa) || b.liquidity - a.liquidity || a.token.symbol.localeCompare(b.token.symbol));
  const seenSymbols = new Set<string>(baselineSymbols);
  const tokens: SpotToken[] = [];
  const prices = new Map<string, bigint>();
  for (const candidate of candidates) {
    if (tokens.length >= maxTokens) break;
    const key = candidate.token.symbol.toUpperCase();
    if (seenSymbols.has(key)) continue;
    seenSymbols.add(key);
    tokens.push(candidate.token);
    if (candidate.priceMicros !== undefined) prices.set(candidate.token.mint, candidate.priceMicros);
  }
  return { tokens, prices };
}

/**
 * Jupiter's price response, by mint, in micro-USD per whole token (rounded down). Reads Price API v2's
 * `{ data: { [mint]: { price } } }` and v3's `{ [mint]: { usdPrice } }`; anything else, or a price that
 * isn't a positive decimal, is left out. Only allowlisted mints are kept.
 */
export function parseJupiterPrices(body: unknown, tokens: readonly SpotToken[] = allSpotTokens()): Map<string, bigint> {
  const root = record(body);
  const rows = record(root?.data) ?? root;
  const prices = new Map<string, bigint>();
  for (const { mint, decimals } of tokens) {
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

export interface SpotClientOptions extends VenueOptions {
  /** When true, also syncs Jupiter's verified Solana RWA (xStocks, Ondo, PreStocks, gold) & top crypto registry. */
  includeVerifiedRwas?: boolean;
}

/** The allowlisted tokens' prices from Jupiter, each served while it's fresh. */
export class SpotPriceClient {
  private readonly http: VenueHttp;
  private readonly includeVerifiedRwas: boolean;
  private prices = new Map<string, { priceMicros: bigint; asOf: number }>();
  private tokens: readonly SpotToken[] = SPOT_TOKENS;
  private lastRegistrySync = 0;

  constructor(options: SpotClientOptions = {}, apiKey = process.env.JUPITER_API_KEY) {
    // Space batched /price/v3 requests on the real network so unkeyed Jupiter calls don't trigger 429 bursts.
    const spacingMs = options.fetch ? 0 : apiKey ? 150 : 1_200;
    this.http = new VenueHttp("jupiter price", "https://api.jup.ag", spacingMs, apiKey ? { "x-api-key": apiKey } : {}, options);
    this.includeVerifiedRwas = options.includeVerifiedRwas === true;
  }

  get refused(): boolean { return this.http.refused; }

  /** Syncs verified Solana RWA + top crypto tokens from Jupiter Tokens V2 when enabled. */
  async refreshVerifiedRegistry(): Promise<void> {
    if (!this.includeVerifiedRwas || this.refused) return;
    const body = await this.http.get("/tokens/v2/tag?query=verified");
    const asOf = this.http.now();
    const { tokens, prices } = parseVerifiedJupiterTokens(body);
    if (!tokens.length) return;
    registerVerifiedSpots(tokens);
    this.tokens = [...SPOT_TOKENS, ...tokens];
    this.lastRegistrySync = asOf;
    for (const [mint, priceMicros] of prices) this.prices.set(mint, { priceMicros, asOf });
  }

  /** One read of every allowlisted price (batched in chunks of 50 mints). A failed read keeps the last good prices until they age out. */
  async refresh(): Promise<void> {
    const now = this.http.now();
    if (this.includeVerifiedRwas && (this.lastRegistrySync === 0 || now - this.lastRegistrySync >= verifiedRegistryIntervalMs)) {
      await this.refreshVerifiedRegistry();
    }
    const list = this.tokens;
    for (let i = 0; i < list.length; i += priceBatchSize) {
      if (this.refused) return;
      const chunk = list.slice(i, i + priceBatchSize);
      const body = await this.http.get(`/price/v3?ids=${chunk.map(({ mint }) => mint).join(",")}`);
      const asOf = this.http.now();
      for (const [mint, priceMicros] of parseJupiterPrices(body, chunk)) this.prices.set(mint, { priceMicros, asOf });
    }
  }

  /** Every allowlisted token, priced where its last read is no older than the catalog's age limit. */
  forTime(now: number): SpotMarket[] {
    return this.tokens.map((token) => {
      const price = this.refused ? undefined : this.prices.get(token.mint);
      const fresh = price && now - price.asOf <= config.maxCatalogAgeMs;
      return { ...token, priceMicros: fresh ? price.priceMicros : null };
    });
  }

  stop(): void { this.http.stop(); }
}
