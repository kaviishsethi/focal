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

// Curated nicknames on top of Phoenix's own symbols and names (RWAs, ETFs, commodities, FX, and crypto).
export const assets: Readonly<Record<string, { readonly aliases: readonly string[]; readonly symbolAliases?: readonly string[] }>> = {
  // Crypto
  BTC: { aliases: ["bitcoin", "btc"] },
  ETH: { aliases: ["ethereum", "eth", "ether"] },
  SOL: { aliases: ["solana", "sol"] },
  XRP: { aliases: ["xrp", "ripple"] },
  BNB: { aliases: ["bnb", "binance coin"] },
  DOGE: { aliases: ["dogecoin", "doge"] },
  JUP: { aliases: ["jupiter", "jup"] },
  JTO: { aliases: ["jito", "jto"] },
  RAY: { aliases: ["raydium", "ray"] },
  ORCA: { aliases: ["orca"] },
  HYPE: { aliases: ["hyperliquid", "hype"] },
  AAVE: { aliases: ["aave"] },
  UNI: { aliases: ["uniswap", "uni"] },
  LINK: { aliases: ["chainlink", "link"] },
  ONDO: { aliases: ["ondo"] },
  TAO: { aliases: ["bittensor", "tao"] },
  RENDER: { aliases: ["render"] },
  // Commodities & FX
  GOLD: { aliases: ["gold", "xau", "xauusd"], symbolAliases: ["XAU", "XAUUSD", "GC", "GLD"] },
  SILVER: { aliases: ["silver", "xag", "xagusd"], symbolAliases: ["XAG", "XAGUSD", "SI", "SLV"] },
  WTIOIL: { aliases: ["oil", "crude", "crude oil", "wti", "wti crude", "wti crude oil", "wtioil"], symbolAliases: ["WTI", "OIL", "USO", "CL"] },
  COPPER: { aliases: ["copper", "hg"], symbolAliases: ["HG"] },
  EURUSD: { aliases: ["euro", "eur/usd", "eurusd"] },
  GBPUSD: { aliases: ["pound", "pound sterling", "british pound", "sterling", "gbp/usd", "gbpusd"] },
  // Note: bare "yen"/"jpy" is intentionally NOT an alias for USDJPY to prevent inverted direction bets.
  USDJPY: { aliases: ["dollar yen", "dollar-yen", "usd/jpy", "usdjpy"] },
  // US Stocks, ETFs & Private RWAs
  SPY: { aliases: ["s&p 500", "s&p", "s&p500", "sp500", "spx", "spy"], symbolAliases: ["SPX"] },
  QQQ: { aliases: ["nasdaq", "nasdaq 100", "nasdaq-100", "qqq", "ndx"], symbolAliases: ["NDX"] },
  TLT: { aliases: ["treasuries", "us treasuries", "long bonds", "treasury bonds", "20+ year treasury", "tlt"] },
  NVDA: { aliases: ["nvidia", "nvda"] },
  TSLA: { aliases: ["tesla", "tsla"] },
  AAPL: { aliases: ["apple", "aapl"] },
  MSFT: { aliases: ["microsoft", "msft"] },
  GOOGL: { aliases: ["alphabet", "google", "googl", "goog"], symbolAliases: ["GOOG"] },
  META: { aliases: ["meta", "meta platforms", "facebook"] },
  AMZN: { aliases: ["amazon", "amazon.com", "amzn"] },
  AMD: { aliases: ["amd", "advanced micro devices"] },
  TSM: { aliases: ["tsmc", "taiwan semiconductor", "tsm"], symbolAliases: ["TSMC"] },
  AVGO: { aliases: ["broadcom", "avgo"] },
  MU: { aliases: ["micron", "micron technology", "mu"] },
  MRVL: { aliases: ["marvell", "marvell technology", "mrvl"] },
  QCOM: { aliases: ["qualcomm", "qcom"] },
  INTC: { aliases: ["intel", "intc"] },
  TXN: { aliases: ["texas instruments", "txn"] },
  AMAT: { aliases: ["applied materials", "amat"] },
  KLAC: { aliases: ["kla", "kla corporation", "klac"] },
  ORCL: { aliases: ["oracle", "oracle corporation", "orcl"] },
  DELL: { aliases: ["dell", "dell technologies"] },
  CRWV: { aliases: ["coreweave", "crwv"] },
  NBIS: { aliases: ["nebius", "nbis"] },
  CRM: { aliases: ["salesforce", "crm"] },
  SNOW: { aliases: ["snowflake", "snow"] },
  NET: { aliases: ["cloudflare", "net"] },
  PANW: { aliases: ["palo alto", "palo alto networks", "panw"] },
  CRWD: { aliases: ["crowdstrike", "crwd"] },
  CSCO: { aliases: ["cisco", "cisco systems", "csco"] },
  IBM: { aliases: ["ibm", "international business machines"] },
  COIN: { aliases: ["coinbase", "coinbase global", "coin"] },
  HOOD: { aliases: ["robinhood", "robinhood markets", "hood"] },
  MSTR: { aliases: ["microstrategy", "strategy", "mstr"] },
  CRCL: { aliases: ["circle", "circle internet", "circle internet group", "crcl"] },
  LLY: { aliases: ["eli lilly", "lilly", "lly"] },
  MRNA: { aliases: ["moderna", "mrna"] },
  BABA: { aliases: ["alibaba", "baba"] },
  NFLX: { aliases: ["netflix", "nflx"] },
  SPCX: { aliases: ["spacex", "spcx"] },
  ANT: { aliases: ["anthropic"] },
  SHAZ: { aliases: ["sharonai", "sharon ai", "shaz"] },
};
