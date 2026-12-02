const hour = 60 * 60 * 1_000;
const day = 24 * hour;

export const MICRO_PER_USD = 1_000_000n;
export const MICRO_PER_CENT = 10_000n;
export const BPS = 10_000n;

export const config = {
  defaultMaxLossMicro: 10n * MICRO_PER_USD,
  confidenceBps: { high: BPS, medium: 5_000n, low: 2_500n },
  tellBps: 5_000n,
  perp: { limitBps: 100n, feeReserveMultiplier: 2n, leverage: 1 },
  event: {
    deposit: 5n * MICRO_PER_USD,
    feeBps: 700n,
    feeRounding: MICRO_PER_CENT,
    minPrice: 15n * MICRO_PER_CENT,
    maxPrice: 85n * MICRO_PER_CENT,
    targetPrice: 50n * MICRO_PER_CENT,
    maxSpread: 10n * MICRO_PER_CENT,
    maxSlippage: 5n * MICRO_PER_CENT,
    contractScale: 1_000_000n,
    payoutPerContract: MICRO_PER_USD,
    dateTimeZone: "America/New_York",
  },
  horizons: {
    today: { min: 2 * hour, max: day, label: "today" },
    week: { min: 2 * hour, max: 8 * day, label: "this week" },
    weeks: { min: 7 * day, max: 45 * day, label: "a few weeks" },
    months: { min: 30 * day, max: 190 * day, label: "a few months" },
    unspecified: { min: 7 * day, max: 45 * day, label: "" },
  },
  dailyCap: 3,
  dailyWindowMs: day,
  offerLifetimeMs: day,
  maxCatalogAgeMs: 60_000,
} as const;

export const assets = {
  BTC: { aliases: ["bitcoin", "btc"], jupiterNames: ["Bitcoin"] },
  ETH: { aliases: ["ethereum", "eth", "ether"], jupiterNames: ["Ethereum"] },
  SOL: { aliases: ["solana", "sol"], jupiterNames: ["Solana"] },
  NVDA: { aliases: ["nvidia", "nvda"], jupiterNames: ["NVIDIA (NVDA)", "Nvidia (NVDA)"] },
  TSLA: { aliases: ["tesla", "tsla"], jupiterNames: ["Tesla, Inc. (TSLA)"] },
  AAPL: { aliases: ["apple", "aapl"], jupiterNames: ["Apple (AAPL)"] },
  GOLD: { aliases: ["gold", "xau"], jupiterNames: ["Gold"] },
} as const;

export type AssetSymbol = keyof typeof assets;
