// GET /api/markets/live: what Bluff can put a call into right now. It lists the Phoenix perps, Jupiter markets and
// curated Solana spot tokens the Take Studio prices with (and /dashboard buys by hand), and the signing policy's own facts. That catalog is the live venues while their marks are
// fresh, else the demo's seeded venues, and `source` says which. Every policy figure is read from buildPolicy() and
// the basket config, never typed in here, so the page can't drift from the code.
import { config as basketConfig } from "../basket/index.ts";
import type { Catalog } from "../basket/index.ts";
import { isOpenEvent } from "../basket/event.ts";
import { isEligiblePerp, marketMaxLeverage } from "../basket/perp.ts";
import { isPricedSpot } from "../basket/spot.ts";
import { MEMO_V2_PROGRAM } from "../receipts/memo.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM, buildPolicy, COMPUTE_BUDGET_PROGRAM, EMBER_PROGRAM, JUPITER_PREDICTION_PROGRAM, JUPITER_SWAP_PROGRAM,
  PHOENIX_PROGRAM, TOKEN_PROGRAM,
} from "../wallets/policy.ts";

// The JSON contract, copied verbatim into web/src/public-api.ts: change both together.
export interface PolicySummary {
  /** Every program a Bluff-signed transaction may call at the top level. */
  allowedPrograms: { name: string; programId: string }[];
  /** Rules that allow an SPL Token Transfer or TransferChecked: none, so no token can be sent anywhere. */
  transferRulesCount: number;
  /** Whether the System program (a SOL transfer) is allowed. */
  systemTransferAllowed: boolean;
  maxLeverage: number;
}

export interface LiveMarketsResponse {
  asOf: number;
  /** "live": Phoenix and Jupiter as last read. "demo": their seeded stand-ins, while the live venues aren't fresh. */
  source: "live" | "demo";
  /** Phoenix perps open for a 1x leg (active, with a mark). */
  perpCount: number;
  /** Jupiter markets open now. */
  eventCount: number;
  /** Curated Solana spot tokens with a fresh price. */
  spotCount: number;
  featuredPerps: {
    symbol: string;
    name: string;
    assetClass: string;
    markUsd: number;
    tickSize: number;
    isolatedOnly: boolean;
    maxLeverage: number;
    logoUri?: string;
    description?: string;
    displayColor?: string;
    earningsDates?: string[];
    circulatingSupply?: number;
  }[];
  featuredEvents: { marketId: string; eventTitle: string; title: string; yesCents: number; noCents: number; volumeUsd: number; closesAt: number }[];
  /** Every priced spot token, in the registry's order. */
  featuredSpots: { symbol: string; name: string; mint: string; markUsd: number; assetClass?: string; logoUri?: string }[];
  policySummary: PolicySummary;
}

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const programNames = new Map<string, string>([
  [JUPITER_PREDICTION_PROGRAM, "jupiter prediction"],
  [PHOENIX_PROGRAM, "phoenix"],
  [EMBER_PROGRAM, "ember"],
  [ASSOCIATED_TOKEN_PROGRAM, "associated token"],
  [COMPUTE_BUDGET_PROGRAM, "compute budget"],
  [JUPITER_SWAP_PROGRAM, "jupiter swap (gas and spot)"],
  [TOKEN_PROGRAM, "SPL Token"],
  [MEMO_V2_PROGRAM, "SPL Memo"],
]);

/** The policy's facts, read from the rules Privy is given. */
export function policySummary(): PolicySummary {
  const { rules } = buildPolicy();
  const programs = new Set<string>();
  let transferRulesCount = 0;
  for (const rule of rules) {
    for (const condition of rule.conditions) {
      if (condition.field === "programId") {
        for (const id of Array.isArray(condition.value) ? condition.value : [condition.value]) programs.add(String(id));
      }
      if (/^Transfer(Checked)?\b/.test(String(condition.field)) || /^Transfer(Checked)?$/.test(String(condition.value))) {
        transferRulesCount += 1;
      }
    }
  }
  return {
    allowedPrograms: [...programs].map((programId) => ({ name: programNames.get(programId) ?? "program", programId })),
    transferRulesCount,
    systemTransferAllowed: programs.has(SYSTEM_PROGRAM),
    maxLeverage: basketConfig.perp.maxLeverage,
  };
}

/** Recognizable markets first, in this order, when the venue lists them with a mark. */
const featuredOrder = [
  "NVDA", "BTC", "SOL", "ETH", "TSLA", "GOLD", "SILVER", "WTIOIL", "COPPER", "AAPL", "MSFT", "META", "AMZN", "GOOGL",
  "SPY", "QQQ", "TLT", "EURUSD", "GBPUSD", "USDJPY", "PLTR", "COIN", "JUP", "HYPE",
];
const featuredPerpCount = 24;
const featuredEventCount = 6;

const dollars = (micros: bigint) => Number(micros) / 1e6;
const centsOf = (micros: bigint) => Number((micros + 5_000n) / 10_000n);

export function buildLiveMarkets(catalog: Catalog, source: LiveMarketsResponse["source"], now: number): LiveMarketsResponse {
  const names = new Map(catalog.instruments.map((instrument) => [instrument.symbol, instrument]));
  const tradable = catalog.perps.filter(isEligiblePerp);
  const rank = (symbol: string) => {
    const at = featuredOrder.indexOf(symbol);
    return at < 0 ? featuredOrder.length : at;
  };
  const featuredPerps = [...tradable]
    .sort((a, b) => rank(a.symbol) - rank(b.symbol) || a.symbol.localeCompare(b.symbol))
    .slice(0, featuredPerpCount)
    .map((perp) => {
      const info = names.get(perp.symbol);
      return {
        symbol: perp.symbol,
        name: info?.name ?? perp.symbol,
        assetClass: info?.assetClass ?? "other",
        markUsd: dollars(perp.mark),
        tickSize: perp.tickSize,
        isolatedOnly: perp.isolatedOnly,
        maxLeverage: marketMaxLeverage(perp),
        ...(info?.logoUri ? { logoUri: info.logoUri } : {}),
        ...(info?.description ? { description: info.description } : {}),
        ...(info?.displayColor ? { displayColor: info.displayColor } : {}),
        ...(info?.earningsDates?.length ? { earningsDates: info.earningsDates } : {}),
        ...(info?.circulatingSupply != null ? { circulatingSupply: info.circulatingSupply } : {}),
      };
    });
  const open = catalog.events.filter((market) => isOpenEvent(market, now));
  const priced = open.filter((market) => market.buyYesPriceUsd !== null && market.buyNoPriceUsd !== null);
  // Prefer markets inside Bluff's tradable odds band (15¢–85¢) so 1¢ novelty markets never crowd out real ones.
  const inBand = priced.filter(
    (m) => m.buyYesPriceUsd! >= basketConfig.event.minPrice && m.buyYesPriceUsd! <= basketConfig.event.maxPrice,
  );
  const featuredEvents = (inBand.length > 0 ? inBand : priced)
    .sort((a, b) => b.volume - a.volume || a.closesAt - b.closesAt || a.marketId.localeCompare(b.marketId))
    .slice(0, featuredEventCount)
    .map((market) => ({
      marketId: market.marketId, eventTitle: market.eventTitle, title: market.title,
      yesCents: centsOf(market.buyYesPriceUsd!), noCents: centsOf(market.buyNoPriceUsd!), volumeUsd: market.volume, closesAt: market.closesAt,
    }));
  const featuredSpots = (catalog.spots ?? []).filter((spot) => spot.mint !== "" && isPricedSpot(spot)).map((spot) => {
    const logoUri = spot.logoUri ?? names.get(spot.symbol)?.logoUri ?? names.get(`k${spot.symbol}`)?.logoUri;
    return {
      symbol: spot.symbol,
      name: spot.name,
      mint: spot.mint,
      markUsd: dollars(spot.priceMicros!),
      ...(spot.assetClass ? { assetClass: spot.assetClass } : {}),
      ...(logoUri ? { logoUri } : {}),
    };
  });
  return {
    asOf: catalog.asOf, source, perpCount: tradable.length, eventCount: open.length, spotCount: featuredSpots.length,
    featuredPerps, featuredEvents, featuredSpots, policySummary: policySummary(),
  };
}
