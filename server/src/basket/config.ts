const hour = 60 * 60 * 1_000;
const day = 24 * hour;

export const MICRO_PER_USD = 1_000_000n;
export const MICRO_PER_CENT = 10_000n;
export const BPS = 10_000n;

export const config = {
  // How sure the take sounds. The card shows it; it never sizes anything.
  confidences: ["high", "medium", "low"],
  perp: { limitBps: 100n, feeReserveMultiplier: 2n, leverage: 1, maxLeverage: 20 },
  // A spot leg is quoted at its minimum, and no call puts less on one.
  spot: { minimumMicros: MICRO_PER_USD },
  event: {
    // Jupiter's minimum prediction order (prediction_open-positions.md): an event leg is quoted at it, and no call
    // puts less on one.
    minimumDeposit: 5n * MICRO_PER_USD,
    feeBps: 700n,
    feeRounding: MICRO_PER_CENT,
    minPrice: 15n * MICRO_PER_CENT,
    maxPrice: 85n * MICRO_PER_CENT,
    targetPrice: 50n * MICRO_PER_CENT,
    maxSpread: 10n * MICRO_PER_CENT,
    maxSlippage: 5n * MICRO_PER_CENT,
    contractScale: 1_000_000n,
    // Jupiter floors executed sizes to 0.01 contracts (prediction.md, Fractional Contracts).
    contractIncrementMicro: 10_000n,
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
  // An event belief usually names its own date, so an unspecified horizon accepts any market closing within 190 days.
  claimUnspecified: { min: 2 * hour, max: 190 * day },
  // A "months" claim, or one naming a later year ("by end of 2027"), reaches multi-year markets.
  claimLongDatedMax: 800 * day,
  retrieval: {
    candidates: 12,
    perEvent: 4,
    stopwords: [
      "a", "an", "the", "of", "in", "on", "at", "by", "to", "for", "from", "with", "and", "or", "is", "are", "be",
      "will", "would", "it", "its", "this", "that", "what", "which", "who", "how", "than", "as", "do", "does",
    ],
  },
  dailyCap: 3,
  dailyWindowMs: day,
  offerLifetimeMs: day,
  maxCatalogAgeMs: 60_000,
} as const;

// Curated nicknames on top of Phoenix's own symbols and names.
export const assets = {
  BTC: { aliases: ["bitcoin", "btc"] },
  ETH: { aliases: ["ethereum", "eth", "ether"] },
  SOL: { aliases: ["solana", "sol"] },
  NVDA: { aliases: ["nvidia", "nvda"] },
  TSLA: { aliases: ["tesla", "tsla"] },
  AAPL: { aliases: ["apple", "aapl"] },
  GOLD: { aliases: ["gold", "xau"] },
} as const;
