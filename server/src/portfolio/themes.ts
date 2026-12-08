// The Solana universe as a portfolio build reads it: curated facts about the assets Phoenix lists (and the leaders it
// doesn't, so a build can say they were left out), the curated themes they belong to, and the grounded shortlist for a
// belief. Everything here is code and data: no model, no network, the same offline as live. The live Catalog decides
// what can actually be held; this file only says what fits a theme and why.
import { words } from "../basket/claims.ts";
import { inWindow, quoteClaim } from "../basket/event.ts";
import { config } from "../basket/config.ts";
import { isEligiblePerp } from "../basket/perp.ts";
import type { AssetClass, Catalog, EventMarket, Instrument, Outcome } from "../basket/types.ts";
import type { SpotToken } from "./types.ts";

export interface AssetInfo {
  name: string;
  assetClass: AssetClass;
  tags: readonly string[];
  /** One plain line on what it is: the deterministic rationale. No prices, returns or advice. */
  blurb: string;
  /** Other words people use for it ("nvidia", "crude oil"). */
  aliases?: readonly string[];
}

const equity = (name: string, tags: string, blurb: string, aliases?: string): AssetInfo =>
  ({ name, assetClass: "equity", tags: tags.split(" "), blurb, ...aliases && { aliases: aliases.split(",") } });
const crypto = (name: string, tags: string, blurb: string, aliases?: string): AssetInfo =>
  ({ name, assetClass: "crypto", tags: tags.split(" "), blurb, ...aliases && { aliases: aliases.split(",") } });
const commodity = (name: string, tags: string, blurb: string, aliases?: string): AssetInfo =>
  ({ name, assetClass: "commodity", tags: tags.split(" "), blurb, ...aliases && { aliases: aliases.split(",") } });
const fx = (name: string, tags: string, blurb: string, aliases?: string): AssetInfo =>
  ({ name, assetClass: "fx", tags: tags.split(" "), blurb, ...aliases && { aliases: aliases.split(",") } });

/** Curated facts by canonical symbol: Phoenix's listings and the theme leaders it doesn't list. */
export const assetInfo: Readonly<Record<string, AssetInfo>> = {
  // AI, chips and cloud.
  NVDA: equity("NVIDIA", "ai semis chips gpu datacenter compute infrastructure", "Designs the GPUs most AI data centers train and run models on.", "nvidia"),
  AMD: equity("AMD", "ai semis chips gpu cpu datacenter compute", "Sells data-center GPUs and CPUs that compete for AI compute spend.", "amd,advanced micro devices"),
  TSM: equity("TSMC", "semis chips foundry manufacturing ai", "Manufactures most of the world's leading-edge chips, AI accelerators included.", "tsmc,taiwan semiconductor"),
  AVGO: equity("Broadcom", "ai semis chips networking custom silicon datacenter", "Builds custom AI chips and the networking silicon that links data-center clusters.", "broadcom"),
  ASML: equity("ASML", "semis chips lithography equipment", "Makes the EUV lithography machines every leading-edge chip fab depends on."),
  AMAT: equity("Applied Materials", "semis chips equipment fab", "Supplies the deposition and etch tools chip fabs use to add capacity.", "applied materials"),
  KLAC: equity("KLA", "semis chips equipment inspection", "Sells the inspection tools chip fabs use to keep yields up.", "kla"),
  MU: equity("Micron", "ai semis chips memory hbm datacenter", "Makes the DRAM and high-bandwidth memory that AI accelerators need.", "micron"),
  SKHY: equity("SK hynix", "ai semis chips memory hbm", "A leading supplier of the high-bandwidth memory stacked beside AI GPUs.", "sk hynix,hynix"),
  SNDK: equity("Sandisk", "semis memory storage flash", "Makes the NAND flash storage used in data centers and devices.", "sandisk"),
  MRVL: equity("Marvell", "ai semis chips networking custom silicon datacenter", "Designs custom AI chips and data-center networking silicon.", "marvell"),
  QCOM: equity("Qualcomm", "semis chips mobile edge ai", "Designs the processors in most premium Android phones and on-device AI chips.", "qualcomm"),
  INTC: equity("Intel", "semis chips cpu foundry", "Makes PC and server CPUs and is building a contract foundry business.", "intel"),
  TXN: equity("Texas Instruments", "semis chips analog industrial", "Makes the analog and embedded chips used across industrial and auto electronics.", "texas instruments"),
  ARM: equity("Arm", "semis chips design licensing", "Licenses the chip designs inside most phones and a growing share of servers."),
  CRDO: equity("Credo", "ai semis networking connectivity datacenter", "Sells the high-speed connectivity chips and cables used inside AI clusters.", "credo"),
  CBRS: equity("Cerebras", "ai semis chips compute", "Builds wafer-scale AI chips and sells AI compute.", "cerebras"),
  MSFT: equity("Microsoft", "bigtech ai cloud software", "Runs Azure, one of the largest clouds renting out AI compute, and sells AI software.", "microsoft"),
  GOOGL: equity("Alphabet", "bigtech ai cloud search advertising", "Runs Google Search and Google Cloud and builds its own AI models and TPU chips.", "google,alphabet"),
  META: equity("Meta", "bigtech ai social advertising", "Runs Facebook, Instagram and WhatsApp and spends heavily on AI data centers.", "meta,facebook"),
  AMZN: equity("Amazon", "bigtech cloud ecommerce ai", "Runs AWS, the largest cloud provider, alongside its retail business.", "amazon"),
  AAPL: equity("Apple", "bigtech consumer devices", "Sells the iPhone and Mac and a growing services business.", "apple"),
  NFLX: equity("Netflix", "media streaming", "Runs the largest paid video-streaming service.", "netflix"),
  ORCL: equity("Oracle", "ai cloud database software infrastructure", "Sells databases and is building cloud capacity rented out for AI training."),
  DELL: equity("Dell", "ai servers hardware infrastructure datacenter", "Sells the servers many companies use to build out AI data centers.", "dell"),
  CRWV: equity("CoreWeave", "ai cloud gpu datacenter infrastructure compute", "Rents out GPU clusters purpose-built for AI training and inference.", "coreweave"),
  NBIS: equity("Nebius", "ai cloud gpu datacenter infrastructure compute", "Runs GPU cloud capacity rented out for AI workloads.", "nebius"),
  IREN: equity("IREN", "ai datacenter bitcoin mining compute", "Runs data centers that mine bitcoin and rent GPU capacity for AI.", "iren"),
  PLTR: equity("Palantir", "ai software defense government analytics", "Sells data and AI software to governments, militaries and large companies.", "palantir"),
  CRM: equity("Salesforce", "software saas ai", "Sells customer-relationship software and AI agents to businesses.", "salesforce"),
  SNOW: equity("Snowflake", "software data cloud ai", "Runs a cloud data platform companies use to store and analyze data.", "snowflake"),
  NET: equity("Cloudflare", "cybersecurity network edge cloud", "Runs a global network that speeds up and secures websites and apps.", "cloudflare"),
  PANW: equity("Palo Alto Networks", "cybersecurity security software", "Sells firewalls and security software to large organizations.", "palo alto networks,palo alto"),
  CRWD: equity("CrowdStrike", "cybersecurity security software", "Sells endpoint security software that protects company devices.", "crowdstrike"),
  CSCO: equity("Cisco", "networking datacenter infrastructure", "Sells the networking gear that connects enterprise and data-center systems.", "cisco"),
  IBM: equity("IBM", "software consulting enterprise quantum", "Sells enterprise software, consulting and mainframes, and is building quantum computers.", "ibm"),
  ANT: equity("Anthropic", "ai lab models", "Tracks Anthropic, an AI lab building the Claude models.", "anthropic"),
  SPCX: equity("SpaceX", "space aerospace satellites defense", "Tracks SpaceX, the rocket launch and Starlink satellite company.", "spacex"),
  SHAZ: equity("SharonAI Holdings", "ai cloud gpu datacenter compute infrastructure", "Runs GPU cloud infrastructure for AI compute workloads.", "sharonai,sharon ai"),
  // Markets, rates and other stocks.
  SPY: equity("S&P 500 ETF", "index broad market", "Tracks the S&P 500, the broad US large-cap market.", "s and p 500,s and p,sp500"),
  QQQ: equity("Nasdaq-100 ETF", "index tech bigtech", "Tracks the Nasdaq-100, weighted toward large US tech companies.", "nasdaq,nasdaq 100"),
  TLT: equity("20+ Year Treasury ETF", "bonds rates treasuries duration macro", "Tracks long-dated US Treasuries, which fall in price when long-term rates rise.", "long bonds,treasury bonds"),
  SOXL: equity("Direxion Daily Semiconductor", "semis leveraged etf", "A leveraged fund that tracks a semiconductor index several times over."),
  TSLA: equity("Tesla", "ev autonomy robotics energy", "Builds electric vehicles and is developing self-driving cars and robots.", "tesla"),
  COIN: equity("Coinbase", "fintech crypto exchange cryptoequity", "Runs the largest US crypto exchange and custody business.", "coinbase"),
  HOOD: equity("Robinhood", "fintech brokerage crypto", "Runs a retail brokerage app for stocks, options and crypto.", "robinhood"),
  MSTR: equity("Strategy", "bitcoin treasury cryptoequity", "Holds a large bitcoin treasury funded through stock and debt sales.", "microstrategy"),
  CRCL: equity("Circle", "fintech stablecoin usdc cryptoequity", "Issues USDC, a dollar stablecoin used widely on Solana.", "circle internet"),
  OPEN: equity("Opendoor", "realestate proptech", "Buys and sells homes directly through its app.", "opendoor"),
  LLY: equity("Eli Lilly", "pharma healthcare obesity", "Makes leading GLP-1 obesity and diabetes drugs.", "eli lilly,lilly"),
  MRNA: equity("Moderna", "biotech healthcare vaccines", "Develops mRNA vaccines and therapies.", "moderna"),
  JNJ: equity("Johnson & Johnson", "pharma healthcare medtech defensive", "Makes pharmaceuticals and medical devices across global healthcare.", "johnson and johnson,j&j"),
  PFE: equity("Pfizer", "pharma healthcare biotech vaccines", "Develops vaccines and prescription medicines globally.", "pfizer"),
  UNH: equity("UnitedHealth", "healthcare insurance managed care", "Runs the largest US health insurer and Optum health services.", "unitedhealth,united health"),
  NVO: equity("Novo Nordisk", "pharma healthcare obesity glp1", "Makes Ozempic and Wegovy GLP-1 obesity and diabetes treatments.", "novo nordisk,novo"),
  AZN: equity("AstraZeneca", "pharma healthcare oncology biotech", "Develops oncology, cardiovascular and respiratory medicines.", "astrazeneca"),
  COST: equity("Costco", "staples consumer defensive retail warehouse", "Runs membership warehouse clubs selling groceries and everyday staples.", "costco"),
  KO: equity("Coca-Cola", "staples consumer defensive beverages", "Sells global soft drinks and everyday consumer beverages.", "coca cola,coke"),
  PG: equity("Procter & Gamble", "staples consumer defensive household goods", "Sells household staples and personal care brands worldwide.", "procter and gamble,p&g"),
  WMT: equity("Walmart", "staples consumer defensive retail groceries", "Runs the largest US grocery and discount retail network.", "walmart"),
  PEP: equity("PepsiCo", "staples consumer defensive snacks beverages", "Sells snacks and beverages across global grocery aisles.", "pepsico,pepsi"),
  MNST: equity("Monster Beverage", "staples consumer beverages energy drinks", "Sells energy drinks distributed globally.", "monster,monster beverage"),
  URA: equity("Global X Uranium ETF", "uranium nuclear energy power", "Tracks uranium miners and nuclear fuel and equipment companies.", "uranium,uranium etf"),
  OPENAI: equity("OpenAI", "ai lab models", "Tracks OpenAI, the AI lab behind ChatGPT and GPT models.", "openai"),
  BABA: equity("Alibaba", "china ecommerce cloud", "Runs China's largest e-commerce marketplaces and a major cloud business.", "alibaba"),
  // Commodities and FX.
  GOLD: commodity("Gold", "gold metals preciousmetals safehaven inflationhedge commodities", "Tracks gold, long held as a store of value against inflation and currency risk.", "gold,xau"),
  SILVER: commodity("Silver", "silver metals preciousmetals industrial commodities", "Tracks silver, a precious metal with heavy industrial and solar demand.", "silver,xag"),
  WTIOIL: commodity("WTI crude oil", "oil energy crude commodities", "Tracks West Texas Intermediate crude, the US oil benchmark.", "oil,crude,crude oil,wti"),
  COPPER: commodity("Copper", "copper metals industrial electrification commodities", "Tracks copper, a metal central to power grids, data centers and EVs.", "copper"),
  EURUSD: fx("Euro", "fx currency euro dollar", "Tracks the euro against the US dollar.", "euro"),
  GBPUSD: fx("Pound Sterling", "fx currency pound dollar", "Tracks the British pound against the US dollar.", "pound,sterling"),
  USDJPY: fx("Dollar-Yen", "fx currency dollar", "Tracks the US dollar against the yen; it rises when the dollar strengthens.", "dollar yen,usd jpy,usd/jpy"),
  // Crypto.
  BTC: crypto("Bitcoin", "majors store of value", "The largest crypto asset, held as a scarce digital store of value.", "bitcoin"),
  ETH: crypto("Ethereum", "majors smart contracts layer1", "The largest smart-contract network, home to most DeFi and stablecoins.", "ethereum,ether"),
  SOL: crypto("Solana", "majors solana layer1", "Solana's native token, used for fees and staking across the network.", "solana"),
  XRP: crypto("XRP", "majors payments", "A payments-focused token on the XRP Ledger.", "ripple"),
  BNB: crypto("BNB", "majors exchange layer1", "The token of BNB Chain and Binance's exchange ecosystem."),
  JUP: crypto("Jupiter", "solana defi dex aggregator", "Jupiter's token: Solana's main swap aggregator and perps venue.", "jupiter"),
  JTO: crypto("Jito", "solana staking mev infrastructure", "Jito's token: the liquid staking and MEV infrastructure most Solana validators run.", "jito"),
  RAY: crypto("Raydium", "solana defi dex liquidity", "Raydium's token: one of Solana's largest automated market makers.", "raydium"),
  ORCA: crypto("Orca", "solana defi dex liquidity", "Orca's token: a concentrated-liquidity exchange on Solana."),
  MET: crypto("Meteora", "solana defi dex liquidity", "Meteora's token: dynamic liquidity pools that many Solana launches use.", "meteora"),
  METADAO: crypto("MetaDAO", "solana governance futarchy", "MetaDAO's token: futarchy-governed fundraising on Solana.", "metadao"),
  SKR: crypto("Seeker", "solana mobile", "The Seeker token of Solana Mobile's phone ecosystem."),
  PUMP: crypto("Pump.fun", "solana meme launchpad", "Pump.fun's token: the launchpad where most Solana memecoins start.", "pump fun,pumpfun"),
  kBONK: crypto("Bonk", "solana meme", "Bonk, Solana's best-known dog memecoin (thousand-unit contract).", "bonk"),
  WIF: crypto("dogwifhat", "solana meme", "dogwifhat, a Solana dog memecoin.", "dogwifhat,wif"),
  PYTH: crypto("Pyth", "solana oracle infrastructure", "Pyth's token: the price oracle most Solana DeFi reads.", "pyth"),
  JITOSOL: crypto("JitoSOL", "solana staking liquid staking", "Jito's liquid-staked SOL, earning staking and MEV rewards.", "jitosol"),
  HYPE: crypto("Hyperliquid", "defi perps exchange", "Hyperliquid's token: the largest onchain perpetuals exchange.", "hyperliquid"),
  AAVE: crypto("Aave", "defi lending", "Aave's token: the largest onchain lending market.", "aave"),
  UNI: crypto("Uniswap", "defi dex", "Uniswap's token: the largest Ethereum exchange protocol.", "uniswap"),
  ENA: crypto("Ethena", "defi stablecoin", "Ethena's token: issuer of the USDe synthetic dollar.", "ethena"),
  MORPHO: crypto("Morpho", "defi lending", "Morpho's token: a lending protocol built on isolated markets.", "morpho"),
  CRV: crypto("Curve", "defi dex stablecoin", "Curve's token: a stablecoin-focused exchange protocol.", "curve"),
  LINK: crypto("Chainlink", "defi oracle infrastructure rwa", "Chainlink's token: the oracle network many chains read prices from.", "chainlink"),
  ONDO: crypto("Ondo", "rwa tokenization defi", "Ondo's token: tokenized Treasuries and stocks onchain.", "ondo"),
  TAO: crypto("Bittensor", "aicrypto ai decentralized", "Bittensor's token: a network that pays for decentralized AI models.", "bittensor"),
  RENDER: crypto("Render", "aicrypto ai gpu depin", "Render's token: a marketplace for GPU rendering and AI compute."),
  FET: crypto("Artificial Superintelligence Alliance", "aicrypto ai agents", "The ASI Alliance token behind Fetch.ai's agent network.", "fetch ai,fetchai"),
  VIRTUAL: crypto("Virtuals Protocol", "aicrypto ai agents", "Virtuals' token: a launchpad for onchain AI agents.", "virtuals"),
  NEAR: crypto("NEAR Protocol", "layer1 aicrypto ai", "NEAR's token: a layer-1 network pitching itself as the chain for AI.", "near protocol"),
  DOGE: crypto("Dogecoin", "meme", "Dogecoin, the original dog memecoin.", "dogecoin"),
  kPEPE: crypto("Pepe", "meme", "Pepe, a frog memecoin (thousand-unit contract).", "pepe"),
  kSHIB: crypto("Shiba Inu", "meme", "Shiba Inu, a dog memecoin (thousand-unit contract).", "shiba inu,shib"),
  FARTCOIN: crypto("Fartcoin", "solana meme", "Fartcoin, a Solana memecoin.", "fartcoin"),
  // Leaders Phoenix doesn't list: named so a build can say they were left out.
  XOM: equity("Exxon Mobil", "energy oil", "The largest US oil major.", "exxon,exxonmobil,exxon mobil"),
  CVX: equity("Chevron", "energy oil", "A US oil major.", "chevron"),
  LMT: equity("Lockheed Martin", "defense aerospace", "The largest US defense contractor.", "lockheed,lockheed martin"),
  RTX: equity("RTX", "defense aerospace", "Makes missiles, defense systems and jet engines.", "raytheon"),
  NOC: equity("Northrop Grumman", "defense aerospace", "Builds bombers, space systems and missiles.", "northrop,northrop grumman"),
  GD: equity("General Dynamics", "defense aerospace", "Builds submarines, combat vehicles and business jets.", "general dynamics"),
  BA: equity("Boeing", "aerospace defense", "Builds commercial jets and defense aircraft.", "boeing"),
  V: equity("Visa", "fintech payments", "Runs the largest card payments network.", "visa"),
  MA: equity("Mastercard", "fintech payments", "Runs a global card payments network.", "mastercard"),
  PYPL: equity("PayPal", "fintech payments", "Runs online payments and Venmo.", "paypal"),
  XYZ: equity("Block", "fintech payments bitcoin", "Runs Square and Cash App."),
  UBER: equity("Uber", "autonomy robotaxi mobility", "Runs the largest ride-hailing network and partners on robotaxis.", "uber"),
  RIVN: equity("Rivian", "ev", "Builds electric trucks and vans.", "rivian"),
  DXY: fx("US Dollar Index", "fx dollar macro", "Tracks the US dollar against a basket of major currencies.", "dollar index"),
};

/** Symbols that name the same exposure on another venue or in another spelling: the first is canonical. */
const symbolAliases: readonly (readonly string[])[] = [
  ["GOLD", "XAU", "XAUUSD", "GC", "GLD"], ["SILVER", "XAG", "XAGUSD", "SI", "SLV"], ["WTIOIL", "WTI", "OIL", "USO", "CL"], ["kBONK", "BONK"],
  ["kPEPE", "PEPE"], ["kSHIB", "SHIB"], ["GOOGL", "GOOG"], ["XYZ", "SQ"], ["TSM", "TSMC"], ["SPY", "SPX"], ["QQQ", "NDX"],
  ["ANT", "ANTHROPIC"],
];

/** The canonical symbol for a ticker as written ("XAU" → "GOLD", "bonk" → "kBONK"), or the ticker in upper case. */
export function canonicalSymbol(raw: string): string {
  const ticker = raw.trim().replace(/^\$/, "");
  const upper = ticker.toUpperCase();
  for (const group of symbolAliases) if (group.some((symbol) => symbol.toUpperCase() === upper)) return group[0]!;
  return Object.keys(assetInfo).find((symbol) => symbol.toUpperCase() === upper) ?? upper;
}

/** The catalog's instrument for a canonical symbol, under any of its spellings. */
export function catalogInstrument(canonical: string, catalog: Pick<Catalog, "instruments">): Instrument | undefined {
  const spellings = new Set((symbolAliases.find((group) => group[0] === canonical) ?? [canonical]).map((s) => s.toUpperCase()));
  return catalog.instruments.find(({ symbol }) => canonicalSymbol(symbol) === canonical || spellings.has(symbol.toUpperCase()));
}

/** A rule for a theme's event hedge: the first open, priceable market whose titles match, on that outcome. */
export interface EventRule {
  event: RegExp;
  market: RegExp;
  outcome: Outcome;
  /** "pays if the Fed holds rates in December" */
  why: string;
}

export interface ThemeDef {
  id: string;
  /** The portfolio's name when this theme leads, at most 44 characters. */
  label: string;
  /** Normalised phrases (norm) that put a belief in this theme. */
  keywords: readonly string[];
  /** Its holdings, most direct first, each long unless it says short. */
  members: readonly { symbol: string; side?: "long" | "short" }[];
  /** One sentence on the thesis: the deterministic summary. */
  summary: string;
  events?: readonly EventRule[];
  /** Words for retrieving event markets for the model, beyond the belief's own. */
  eventWords?: readonly string[];
}

const long = (symbols: string) => symbols.split(" ").map((symbol) => ({ symbol }));
const fedHold: EventRule = { event: /^fed decision in /i, market: /^no change$/i, outcome: "yes", why: "Pays if the Fed holds rates at its next meeting instead of cutting." };
const fedHike: EventRule = { event: /^fed decision in /i, market: /^25 bps increase$/i, outcome: "yes", why: "Pays if the Fed hikes at its next meeting." };
const anotherHike: EventRule = { event: /^another fed rate hike/i, market: /./, outcome: "yes", why: "Pays if the Fed hikes again this year." };
const fedCut: EventRule = { event: /^fed decision in /i, market: /^25 bps decrease$/i, outcome: "yes", why: "Pays if the Fed cuts by a quarter point at its next meeting." };
const fedCutBy: EventRule = { event: /^fed (?:cuts rates|rate cut)/i, market: /./, outcome: "yes", why: "Pays if the Fed cuts rates." };
const recession: EventRule = { event: /^us recession by end of/i, market: /./, outcome: "yes", why: "Pays if the US enters a recession in the market's window." };

export const themes: readonly ThemeDef[] = [
  {
    id: "ai", label: "AI Infrastructure",
    keywords: ["ai", "a i", "artificial intelligence", "ai infrastructure", "ai infra", "data center", "data centers", "datacenter", "datacenters", "compute", "gpu", "gpus", "llm", "llms", "hyperscaler", "hyperscalers", "machine learning", "genai"],
    members: long("NVDA AVGO TSM MSFT AMD CRWV MU GOOGL META ORCL DELL PLTR"),
    summary: "AI spending keeps flowing to the chips, memory and cloud capacity that train and run models.",
    events: [{ event: /^largest company end of/i, market: /^nvidia$/i, outcome: "yes", why: "Pays if NVIDIA is the largest company at year end." }],
    eventWords: ["nvidia", "openai", "anthropic", "ai"],
  },
  {
    id: "semis", label: "Semiconductors",
    keywords: ["semis", "semi", "semiconductor", "semiconductors", "chip", "chips", "chipmaker", "chipmakers", "foundry", "foundries", "hbm", "memory chips"],
    members: long("NVDA TSM AMD AVGO ASML MU SKHY AMAT KLAC MRVL QCOM ARM INTC TXN"),
    summary: "Chip demand from AI and devices keeps the leading designers, foundries and toolmakers busy.",
    eventWords: ["nvidia", "chip", "semiconductor"],
  },
  {
    id: "solana", label: "Solana Ecosystem",
    keywords: ["solana", "sol ecosystem", "solana ecosystem", "spl", "solana defi", "jito", "jupiter"],
    members: long("SOL JUP JTO RAY ORCA MET PYTH JITOSOL METADAO kBONK WIF PUMP"),
    summary: "Activity on Solana grows, lifting its native token and the protocols most of that activity runs through.",
    eventWords: ["solana", "sol"],
  },
  {
    id: "crypto", label: "Crypto Majors",
    keywords: ["crypto", "cryptos", "cryptocurrency", "cryptocurrencies", "bitcoin", "btc", "digital assets", "majors", "crypto majors", "blue chip crypto", "altcoins", "alts", "coins", "tokens"],
    members: long("BTC ETH SOL XRP BNB"),
    summary: "Crypto adoption keeps growing, led by the largest and most liquid networks.",
    eventWords: ["bitcoin", "ethereum", "crypto"],
  },
  {
    id: "nuclear", label: "Nuclear & Uranium",
    keywords: ["uranium", "nuclear", "nuclear energy", "nuclear power", "smr", "smrs"],
    members: long("URA"),
    summary: "Nuclear power and uranium demand grows with data-center and grid power needs.",
  },
  {
    // A power thesis is about who supplies the electricity, not the chips that draw it: "power demand from ai data
    // centers" must not fall through to AI Infrastructure on "ai" and "datacenter".
    id: "power", label: "Power & Grid",
    keywords: ["power demand", "power needs", "power consumption", "power grid", "power grids", "electricity", "electricity demand", "electric demand", "energy demand", "grid", "the grid", "electrification", "utilities"],
    members: long("URA COPPER"),
    summary: "Electricity demand from data centers and electrification lifts nuclear fuel and grid metals.",
  },
  {
    id: "precious_metals", label: "Precious Metals",
    keywords: ["gold and silver", "silver and gold", "precious metals", "bullion"],
    members: long("GOLD SILVER"),
    summary: "Gold and silver hold up as hard stores of value.",
    eventWords: ["gold", "silver"],
  },
  {
    id: "staples", label: "Consumer Staples",
    keywords: ["consumer staples", "staples", "defensive stocks", "defensives", "household goods", "groceries"],
    members: long("COST KO PG WMT PEP MNST"),
    summary: "Everyday consumer staples hold steady across economic cycles.",
  },
  {
    id: "yen_bull", label: "Long Yen",
    keywords: ["long yen", "long the yen", "bullish yen", "bullish on yen", "bullish on the yen", "yen strengthens", "yen rips", "yen rallies", "yen goes up", "jpy up", "japan carry trade unwind", "japan carry trade unwinds", "carry trade unwind", "carry trade unwinds"],
    members: [{ symbol: "USDJPY", side: "short" }],
    summary: "The Japanese yen strengthens against the US dollar (short USDJPY).",
  },
  {
    id: "yen_bear", label: "Short Yen",
    keywords: ["short yen", "short the yen", "bearish yen", "bearish on yen", "bearish on the yen", "yen weakens", "yen drops", "yen falls", "yen crashes", "jpy down"],
    members: [{ symbol: "USDJPY", side: "long" }],
    summary: "The Japanese yen weakens against the US dollar (long USDJPY).",
  },
  {
    id: "energy", label: "Energy & Commodities",
    keywords: ["energy", "oil", "crude", "commodity", "commodities", "gold", "silver", "copper", "metals", "hard assets", "real assets"],
    members: long("WTIOIL GOLD SILVER COPPER XOM CVX"),
    summary: "Real assets hold up as energy and metals demand outruns supply.",
    eventWords: ["oil", "gold"],
  },
  {
    id: "defense", label: "Defense & Aerospace",
    keywords: ["defense", "defence", "aerospace", "military", "war", "wars", "geopolitics", "geopolitical", "rearmament", "space"],
    members: long("LMT RTX NOC GD PLTR SPCX BA"),
    summary: "Rising defense budgets flow to contractors, defense software and space launch.",
  },
  {
    id: "hawkish", label: "Hawkish Fed Hedge",
    keywords: ["hawkish", "hawkish fed", "rate hike", "rate hikes", "hikes", "higher for longer", "sticky inflation", "inflation", "tightening", "rates rise", "rates up", "rising rates", "rate markets"],
    members: [{ symbol: "TLT", side: "short" }, { symbol: "GOLD" }, { symbol: "WTIOIL" }, { symbol: "USDJPY" }],
    summary: "Rates stay high: long bonds fall while gold, oil and the dollar hold up.",
    events: [fedHold, fedHike, anotherHike],
    eventWords: ["fed", "rate", "hike", "inflation", "cpi", "treasury", "yield"],
  },
  {
    id: "dovish", label: "Rate Cuts",
    keywords: ["dovish", "rate cut", "rate cuts", "fed cuts", "cuts rates", "easing", "pivot", "lower rates", "falling rates"],
    members: long("TLT GOLD QQQ BTC"),
    summary: "The Fed eases: long bonds, gold and rate-sensitive growth assets benefit.",
    events: [fedCut, fedCutBy],
    eventWords: ["fed", "rate", "cut"],
  },
  {
    id: "recession", label: "Recession Hedge",
    keywords: ["recession", "downturn", "safe haven", "safe havens", "risk off", "risk-off", "hard landing", "crash", "bear market"],
    members: [{ symbol: "GOLD" }, { symbol: "TLT" }, { symbol: "SPY", side: "short" }, { symbol: "USDJPY", side: "short" }],
    summary: "Growth slows: safe havens hold up while broad stocks fall.",
    events: [recession],
    eventWords: ["recession", "bear market"],
  },
  {
    id: "bigtech", label: "Big Tech",
    keywords: ["big tech", "bigtech", "tech", "technology", "tech stocks", "software", "saas", "cloud", "mag 7", "mag7", "magnificent seven", "magnificent 7", "megacap", "megacaps", "mega cap", "faang", "tech giants"],
    members: long("AAPL MSFT GOOGL AMZN META NVDA QQQ"),
    summary: "The largest US tech platforms keep compounding on scale, cloud and AI.",
  },
  {
    id: "fintech", label: "Fintech & Payments",
    keywords: ["fintech", "payments", "payment", "stablecoin", "stablecoins", "brokerage", "neobank", "neobanks", "onchain finance"],
    members: long("COIN HOOD CRCL XYZ V MA PYPL"),
    summary: "Money moves onto apps and stablecoins, and the platforms that carry it grow.",
  },
  {
    id: "ev", label: "EV & Autonomy",
    keywords: ["ev", "evs", "electric vehicle", "electric vehicles", "autonomy", "autonomous", "self driving", "robotaxi", "robotaxis", "robotics", "robots"],
    members: long("TSLA UBER RIVN"),
    summary: "Electric and self-driving vehicles take share from the incumbents.",
    eventWords: ["tesla", "robotaxi"],
  },
  {
    id: "aicrypto", label: "AI Crypto",
    keywords: ["ai tokens", "ai coins", "ai crypto", "decentralized ai", "depin", "ai agents", "agents"],
    members: long("TAO RENDER FET VIRTUAL NEAR"),
    summary: "Onchain AI networks capture a share of demand for models, agents and GPU compute.",
  },
  {
    id: "defi", label: "DeFi",
    keywords: ["defi", "decentralized finance", "dex", "dexes", "lending", "rwa", "rwas", "tokenization", "tokenized"],
    members: long("HYPE AAVE UNI JUP ENA MORPHO LINK ONDO"),
    summary: "Trading and lending move onchain, and the protocols that run them grow.",
  },
  {
    id: "memes", label: "Memecoins",
    keywords: ["meme", "memes", "memecoin", "memecoins", "meme coins", "meme coin", "degen"],
    members: long("DOGE kBONK FARTCOIN kPEPE WIF kSHIB PUMP"),
    summary: "Memecoin speculation picks up, led by the most traded names.",
  },
  {
    id: "cyber", label: "Cybersecurity",
    keywords: ["cybersecurity", "cyber security", "cyber", "security software"],
    members: long("CRWD PANW NET"),
    summary: "Security spending keeps growing as attacks and AI workloads multiply.",
  },
  {
    id: "health", label: "Healthcare & Biotech",
    keywords: ["healthcare", "health care", "pharma", "biotech", "glp 1", "glp1", "obesity", "weight loss"],
    members: long("LLY MRNA JNJ PFE UNH NVO AZN"),
    summary: "Large pharma, biotech and new therapies drive healthcare growth.",
  },
  {
    id: "market", label: "Broad Market",
    keywords: ["stock market", "the market", "us stocks", "us equities", "s and p", "s and p 500", "sp500", "nasdaq", "index", "indexes", "broad market", "risk on", "risk-on"],
    members: long("SPY QQQ"),
    summary: "US stocks keep rising broadly.",
  },
];

/** Lowercase words: "&" is "and", "S&P 500" is "s and p 500", punctuation is space. */
export const norm = (text: string) =>
  ` ${text.toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim()} `;

const has = (normalized: string, phrase: string) => normalized.includes(` ${phrase} `);

/**
 * The themes the words fit, the best first: the most matched words (a phrase counts each of its words, so "power demand"
 * outweighs a bare "ai"), then the most specific hit, then the one said first.
 */
export function matchThemes(text: string): ThemeDef[] {
  const normalized = norm(text);
  return themes.flatMap((theme) => {
    const hits = theme.keywords.filter((keyword) => has(normalized, keyword));
    if (!hits.length) return [];
    const first = Math.min(...hits.map((keyword) => normalized.indexOf(` ${keyword} `)));
    const longest = Math.max(...hits.map((keyword) => keyword.length));
    const words = hits.reduce((total, keyword) => total + keyword.split(" ").length, 0);
    return [{ theme, words, longest, first }];
  }).sort((a, b) => b.words - a.words || b.longest - a.longest || a.first - b.first).map(({ theme }) => theme);
}

/** Groups people leave out in a word ("no memecoins", "no crypto"), as canonical symbols or asset classes. */
const exclusionGroups: Readonly<Record<string, { symbols?: readonly string[]; classes?: readonly AssetClass[]; tags?: readonly string[] }>> = {
  crypto: { classes: ["crypto"], tags: ["cryptoequity"] },
  cryptos: { classes: ["crypto"], tags: ["cryptoequity"] },
  coins: { classes: ["crypto"] },
  tokens: { classes: ["crypto"] },
  stocks: { classes: ["equity"] },
  equities: { classes: ["equity"] },
  commodities: { classes: ["commodity"] },
  fx: { classes: ["fx"] },
  forex: { classes: ["fx"] },
  currencies: { classes: ["fx"] },
  chinese: { symbols: ["BABA"] },
  china: { symbols: ["BABA"] },
  leveraged: { symbols: ["SOXL"] },
};
/** Words that leave out event legs ("no prediction markets", "no bets"). */
const eventWords = new Set(["events", "event", "bets", "bet", "prediction", "predictions", "prediction markets", "event markets"]);

export interface ResolvedExclusion {
  symbols: Set<string>;
  unresolved: string[];
  events: boolean;
}

/** Each exclusion term to canonical symbols: a ticker, a name or alias, a group, or a theme ("no memes", "no defense"). */
export function resolveExclusions(terms: readonly string[], catalog: Pick<Catalog, "instruments">): ResolvedExclusion {
  const symbols = new Set<string>();
  const unresolved: string[] = [];
  let events = false;
  const universe = universeOf(catalog);
  for (const term of terms) {
    const normalized = norm(term).trim();
    if (!normalized) continue;
    if (eventWords.has(normalized)) {
      events = true;
      continue;
    }
    const hits = new Set<string>();
    const group = exclusionGroups[normalized];
    if (group) {
      for (const symbol of group.symbols ?? []) hits.add(symbol);
      for (const asset of universe) {
        if (group.classes?.includes(asset.assetClass) || asset.tags.some((tag) => group.tags?.includes(tag))) hits.add(asset.symbol);
      }
    }
    for (const symbol of namedIn(term, catalog, { loose: true }).map(({ symbol }) => symbol)) hits.add(symbol);
    if (!hits.size) {
      const theme = matchThemes(term)[0];
      if (theme) {
        for (const { symbol } of theme.members) hits.add(symbol);
        for (const asset of universe) if (asset.tags.includes(theme.id === "memes" ? "meme" : theme.id)) hits.add(asset.symbol);
      }
    }
    if (hits.size) for (const hit of hits) symbols.add(hit);
    else unresolved.push(term);
  }
  return { symbols, unresolved, events };
}

interface UniverseAsset {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  tags: readonly string[];
  blurb: string;
  aliases: readonly string[];
}

/** The curated assets, every catalog instrument, and every live verified spot/RWA token, by canonical symbol. */
function universeOf(catalog: Pick<Catalog, "instruments" | "spots">): UniverseAsset[] {
  const assets = new Map<string, UniverseAsset>();
  for (const [symbol, info] of Object.entries(assetInfo)) {
    assets.set(symbol, { symbol, name: info.name, assetClass: info.assetClass, tags: info.tags, blurb: info.blurb, aliases: info.aliases ?? [] });
  }
  const seenNames = new Set([...assets.values()].map((asset) => norm(asset.name).trim()));
  for (const instrument of catalog.instruments) {
    const symbol = canonicalSymbol(instrument.symbol);
    const name = instrument.name ?? instrument.symbol;
    const keyName = norm(name).trim();
    if (assets.has(symbol) || (keyName.length >= 4 && seenNames.has(keyName))) continue;
    if (keyName.length >= 4) seenNames.add(keyName);
    assets.set(symbol, {
      symbol, name, assetClass: instrument.assetClass, tags: [instrument.assetClass], aliases: [],
      blurb: `Tracks ${name}${instrument.assetClass === "crypto" ? ", a crypto asset" : ""}.`,
    });
  }
  for (const spot of catalog.spots ?? []) {
    if (spot.priceMicros === null || spot.priceMicros <= 0n) continue;
    const bare = /x$/i.test(spot.symbol) && spot.symbol.length >= 2 ? canonicalSymbol(spot.symbol.slice(0, -1)) : canonicalSymbol(spot.symbol);
    const canon = canonicalSymbol(spot.symbol);
    const keyName = norm(spot.name).trim();
    if (assets.has(bare) || assets.has(canon) || (keyName.length >= 4 && seenNames.has(keyName))) continue;
    if (keyName.length >= 4) seenNames.add(keyName);
    const assetClass = spot.assetClass ?? "crypto";
    assets.set(canon, {
      symbol: canon,
      name: spot.name,
      assetClass,
      tags: [assetClass, ...spot.aliases],
      aliases: spot.aliases,
      blurb: `Tracks ${spot.name}.`,
    });
  }
  return [...assets.values()];
}

/** Tickers that are everyday words: named only in capitals or with a "$" ("ARM", "$NET"), never as "arm" or "net". */
const wordTickers = new Set([
  "ARM", "NET", "OPEN", "ANT", "MET", "ORE", "MON", "CHIP", "LIT", "MEGA", "PUMP", "UNI", "NEAR", "LINK", "HOOD", "BP",
  "DRV", "STONK", "PEARL", "V", "MA", "GD", "BA", "AI", "ONDO", "AERO", "SKR", "XPL", "MU", "DELL", "COIN", "META",
  "SNOW", "CRV", "TAO", "FIL", "SUI", "ZRO", "BNB", "ADA", "TRX", "LTC", "ENA", "JUP", "SPY", "HYPE", "RAY", "ORCA",
]);
/** Phoenix names that are everyday words or too generic to mean the asset when said. */
const genericNames = new Set(["derive", "render", "pearl", "plasma", "seeker", "ore", "pons", "open", "mega", "stonk", "lighter", "strategy", "backpack", "oracle", "oracle corporation", "usd ai", "block", "chip"]);

export interface NamedAsset {
  symbol: string;
  /** The words as said. */
  said: string;
  at: number;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The assets the words name directly, in the order said: a ticker ("NVDA", "$sol"), a name ("nvidia") or a curated
 * alias ("crude oil"). `loose` (an exclusion term on its own) also reads an everyday-word ticker in lower case.
 */
export function namedIn(text: string, catalog: Pick<Catalog, "instruments">, { loose = false } = {}): NamedAsset[] {
  const found = new Map<string, NamedAsset>();
  const see = (symbol: string, said: string, at: number) => {
    const known = found.get(symbol);
    if (!known || at < known.at) found.set(symbol, { symbol, said, at });
  };
  for (const asset of universeOf(catalog)) {
    const spellings = new Set([asset.symbol, ...(symbolAliases.find((group) => group[0] === asset.symbol) ?? [])]);
    for (const ticker of spellings) {
      const bare = ticker.replace(/^k(?=[A-Z])/, "");
      for (const form of new Set([ticker, bare])) {
        const strict = wordTickers.has(form.toUpperCase()) || form.length <= 2;
        const pattern = strict && !loose
          ? new RegExp(`(?<![\\p{L}\\p{N}])(?:\\$${escape(form)}|${escape(form.toUpperCase())})(?![\\p{L}\\p{N}])`, "u")
          : new RegExp(`(?<![\\p{L}\\p{N}])\\$?${escape(form)}(?![\\p{L}\\p{N}])`, "iu");
        if (form.length < 2 && !text.includes(`$${form}`)) continue;
        const match = pattern.exec(text);
        if (match) see(asset.symbol, match[0], match.index);
      }
    }
    const shortName = asset.name.toLowerCase().replace(/,?\s+(?:inc\.?|corporation|holdings(?: inc)?|technology|technologies|limited|group|and company)$/g, "").trim();
    for (const name of new Set([shortName, ...asset.aliases])) {
      // A name that is an everyday-word ticker ("arm") is named only as that ticker, in capitals.
      if (name.length < 3 || genericNames.has(name) || wordTickers.has(name.toUpperCase())) continue;
      const normalized = norm(text);
      const phrase = norm(name).trim();
      if (!phrase || !has(normalized, phrase)) continue;
      // The position in the raw text, for order: the first word of the phrase.
      const at = text.toLowerCase().search(new RegExp(`(?<![\\p{L}\\p{N}])${escape(name.split(" ")[0]!)}`, "iu"));
      see(asset.symbol, name, at < 0 ? text.length : at);
    }
  }
  return [...found.values()].sort((a, b) => a.at - b.at);
}

// ---------- The shortlist ----------

export type CandidateStatus = "eligible" | "spot" | "paused" | "no_price" | "unlisted";

export interface Candidate {
  /** The canonical symbol. */
  symbol: string;
  name: string;
  assetClass: AssetClass;
  /** The catalog's own symbol for it, when listed ("XAU" for GOLD on a venue that spells it so). */
  catalogSymbol: string | null;
  status: CandidateStatus;
  /** The way a theme holds it. */
  side: "long" | "short";
  blurb: string;
  tags: readonly string[];
  named: boolean;
  /** Why it can't be held right now, in plain words; absent when it can. */
  reason?: string;
  score: number;
}

export interface Shortlist {
  themes: ThemeDef[];
  /** Every asset that fit, best first, excluded ones left out. */
  candidates: Candidate[];
  /** Fitting assets the person excluded, best first: said in the left-out list. */
  excluded: Candidate[];
  /** How many fit before exclusions were taken out. */
  matched: number;
  /** How many of those can be held on Solana venues right now. */
  holdable: number;
}

const notListed = "not listed right now";

/** Where a canonical symbol can be held right now, and why not when it can't. */
export function availability(
  symbol: string, catalog: Catalog, spot: readonly SpotToken[], preferSpot: boolean,
  options: { side?: "long" | "short"; excludePerps?: boolean } = {},
): { status: CandidateStatus; catalogSymbol: string | null; reason?: string; spot?: SpotToken } {
  const short = options.side === "short";
  const excludePerps = options.excludePerps === true;
  const token = spot.find((candidate) => {
    const canon = canonicalSymbol(candidate.symbol);
    if (canon === symbol) return true;
    // Match tokenized xStock/RWA spot symbols (e.g. XOMx -> XOM, GLDx -> GOLD, SPYx -> SPY).
    if (/x$/i.test(candidate.symbol) && candidate.symbol.length >= 2) {
      return canonicalSymbol(candidate.symbol.slice(0, -1)) === symbol;
    }
    return false;
  });
  if (!short && token?.tradable && (preferSpot || excludePerps)) {
    return { status: "spot", catalogSymbol: token.symbol, spot: token };
  }
  const instrument = catalogInstrument(symbol, catalog);
  if (instrument && !excludePerps) {
    const market = catalog.perps.find((perp) => perp.symbol === instrument.symbol);
    if (market && isEligiblePerp(market)) return { status: "eligible", catalogSymbol: instrument.symbol };
    if (!short && token?.tradable) return { status: "spot", catalogSymbol: token.symbol, spot: token };
    if (market && market.marketStatus !== "active") return { status: "paused", catalogSymbol: instrument.symbol, reason: "market paused" };
    return { status: "no_price", catalogSymbol: instrument.symbol, reason: "no live price right now" };
  }
  if (short && token) return { status: "unlisted", catalogSymbol: null, reason: "can't short spot" };
  if (excludePerps && instrument) return { status: "unlisted", catalogSymbol: null, reason: "excluded by your rule" };
  if (!short && token?.tradable) return { status: "spot", catalogSymbol: token.symbol, spot: token };
  if (token) return { status: "unlisted", catalogSymbol: null, reason: token.reason ?? "can't be swapped right now" };
  return { status: "unlisted", catalogSymbol: null, reason: notListed };
}

const stop = new Set([
  ...config.retrieval.stopwords, "build", "make", "create", "give", "me", "my", "i", "think", "believe", "portfolio", "basket",
  "going", "gonna", "next", "months", "month", "year", "years", "dominate", "dominates", "dominating", "asset", "assets",
  "stock", "stocks", "name", "names", "play", "plays", "want", "invest", "investing", "exposure", "hedge", "into", "over",
  "about", "some", "like", "get", "put", "money", "theme", "thesis", "bet", "long", "12", "recovery",
]);
const tokens = (text: string) => [...words(text)].filter((word) => !stop.has(word));

/** BM25 over the universe's names, tags and blurbs: each asset's score for the query, normalised to the best (0..1). */
function bm25(query: readonly string[], docs: readonly { symbol: string; terms: string[] }[]): Map<string, number> {
  const k1 = 1.2;
  const b = 0.75;
  const scores = new Map<string, number>();
  if (!query.length || !docs.length) return scores;
  const average = docs.reduce((sum, doc) => sum + doc.terms.length, 0) / docs.length;
  const frequency = new Map<string, number>();
  for (const doc of docs) for (const term of new Set(doc.terms)) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  for (const doc of docs) {
    let score = 0;
    for (const term of new Set(query)) {
      const count = doc.terms.filter((word) => word === term).length;
      if (!count) continue;
      const n = frequency.get(term) ?? 0;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      score += idf * (count * (k1 + 1)) / (count + k1 * (1 - b + b * doc.terms.length / average));
    }
    if (score > 0) scores.set(doc.symbol, score);
  }
  const best = Math.max(0, ...scores.values());
  for (const [symbol, score] of scores) scores.set(symbol, best > 0 ? score / best : 0);
  return scores;
}

/**
 * The grounded shortlist for a belief: the curated themes it fits, the assets it names, and BM25 over the universe,
 * each asset scored and checked against the live catalog (and spot tokens, when given).
 */
export function buildShortlist(input: {
  theme: string;
  named: readonly string[];
  excluded: ReadonlySet<string>;
  catalog: Catalog;
  spot?: readonly SpotToken[];
  preferSpot?: boolean;
  direction?: "short";
  excludePerps?: boolean;
}): Shortlist {
  const { catalog, named, excluded, direction, excludePerps } = input;
  const spot = input.spot ?? [];
  const matchedThemes = matchThemes(input.theme);
  const universe = universeOf(catalog);
  const byScore = new Map<string, { score: number; side: "long" | "short"; sideWeight: number }>();
  const add = (symbol: string, score: number, side?: "long" | "short", sideWeight = 0) => {
    const known = byScore.get(symbol) ?? { score: 0, side: "long" as const, sideWeight: -1 };
    known.score += score;
    if (side && sideWeight > known.sideWeight) Object.assign(known, { side, sideWeight });
    byScore.set(symbol, known);
  };
  matchedThemes.forEach((theme, rank) => {
    const weight = 1 / (1 + rank * 0.25);
    theme.members.forEach(({ symbol, side = "long" }, index) => {
      const effectiveSide = direction === "short" ? "short" : side;
      add(symbol, weight * (3 + 2 * (1 - index / theme.members.length)), effectiveSide, weight);
    });
  });
  for (const symbol of named) add(symbol, 6, direction === "short" ? "short" : "long", direction === "short" ? 2 : 0);
  const query = tokens(input.theme);
  const docs = universe.map((asset) => ({
    symbol: asset.symbol, terms: tokens([asset.name, ...asset.tags, ...asset.aliases, asset.blurb].join(" ")),
  }));
  for (const [symbol, score] of bm25(query, docs)) {
    // Inside a curated theme, break ties and still admit strong direct search hits (e.g. URA on "uranium and nuclear energy").
    // With no theme, require a real search hit (>= 0.35) — never pad with unrelated assets.
    if (byScore.has(symbol)) add(symbol, score);
    else if (score >= (matchedThemes.length ? 0.9 : 0.35)) {
      add(symbol, 2 * score, direction === "short" ? "short" : undefined, direction === "short" ? 1 : 0);
    }
  }

  const assets = new Map(universe.map((asset) => [asset.symbol, asset]));
  const all: Candidate[] = [];
  for (const [symbol, { score, side }] of byScore) {
    const asset = assets.get(symbol);
    if (!asset) continue;
    const where = availability(symbol, catalog, spot, input.preferSpot === true, { side, excludePerps });
    const holdable = where.status === "eligible" || where.status === "spot";
    all.push({
      symbol, name: where.spot?.name ?? asset.name, assetClass: asset.assetClass, catalogSymbol: where.catalogSymbol,
      status: where.status, side, blurb: asset.blurb, tags: asset.tags, named: named.includes(symbol),
      ...where.reason && { reason: where.reason }, score: score + (holdable ? 0.5 : 0),
    });
  }
  all.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  const isExcluded = (candidate: Candidate) => excluded.has(candidate.symbol);
  return {
    themes: matchedThemes,
    candidates: all.filter((candidate) => !isExcluded(candidate)),
    excluded: all.filter(isExcluded),
    matched: all.length,
    holdable: all.filter((candidate) => !isExcluded(candidate) && (candidate.status === "eligible" || candidate.status === "spot")).length,
  };
}

/** The coverage note: what the build looked at, in plain words. */
export function coverageLine(shortlist: Shortlist, theme: string): string {
  if (!shortlist.matched) return "Nothing in focal's catalog fit those words.";
  const clipped = theme.length <= 60 ? theme : `${theme.slice(0, 59).trimEnd()}…`;
  return `Looked at ${shortlist.matched} assets that fit “${clipped}”; ${shortlist.holdable} can be held right now.`;
}

// ---------- Event markets ----------

/** The window an event hedge must close in: what a claim with no stated horizon reads (claims.ts claimWindow). */
export const eventWindow = config.claimUnspecified;

/** Whether an event market's top-of-book quote sits in the tradable band and spread before orderbook depth is fetched. */
function inEventBand(market: EventMarket, outcome: Outcome): boolean {
  const { minPrice, maxPrice, maxSpread } = config.event;
  const buy = outcome === "yes" ? market.buyYesPriceUsd : market.buyNoPriceUsd;
  const sell = outcome === "yes" ? market.sellYesPriceUsd : market.sellNoPriceUsd;
  return buy !== null && buy >= minPrice && buy <= maxPrice && sell !== null && sell <= buy && buy - sell <= maxSpread;
}

/**
 * Open event markets whose cached quotes look tradable before fetching live orderbook depth, ranked with theme hedge
 * rules first. Used to select a small batch for `refreshMarkets` before quoting portfolio event legs.
 */
export function preselectPortfolioEvents(
  theme: string, shortlistThemes: readonly ThemeDef[], events: readonly EventMarket[], now: number, limit = 4,
): EventMarket[] {
  const query = new Set([...tokens(theme), ...shortlistThemes.flatMap((t) => (t.eventWords ?? []).flatMap((word) => [...words(word)]))]);
  const rules = shortlistThemes.flatMap((t) => t.events ?? []);
  if (!query.size && !rules.length) return [];
  return events.flatMap((market) => {
    if (!inWindow(market, eventWindow, now)) return [];
    const rule = rules.find((candidate) => candidate.event.test(market.eventTitle) && candidate.market.test(market.title));
    const looksTradable = rule
      ? inEventBand(market, rule.outcome)
      : inEventBand(market, "yes") || inEventBand(market, "no");
    if (!looksTradable) return [];
    const text = words(`${market.eventTitle} ${market.title}`);
    const score = (rule ? 10 : 0) + [...query].filter((word) => text.has(word)).length;
    return score > 0 ? [{ market, score }] : [];
  }).sort((a, b) => b.score - a.score || a.market.closesAt - b.market.closesAt || a.market.marketId.localeCompare(b.market.marketId))
    .slice(0, limit).map(({ market }) => market);
}

/** An open event market a hedge can be priced on right now, on that outcome. */
export function quotableEvent(market: EventMarket, outcome: Outcome, now: number): boolean {
  return inWindow(market, eventWindow, now) && quoteClaim(market, outcome) !== null;
}

/** The first market a theme's event rules name that can be priced right now, with its outcome and reason. */
export function themeEvent(
  shortlistThemes: readonly ThemeDef[], events: readonly EventMarket[], now: number,
): { market: EventMarket; outcome: Outcome; why: string } | undefined {
  for (const theme of shortlistThemes) {
    for (const rule of theme.events ?? []) {
      const market = events
        .filter((market) => rule.event.test(market.eventTitle) && rule.market.test(market.title) && quotableEvent(market, rule.outcome, now))
        .sort((a, b) => a.closesAt - b.closesAt || a.marketId.localeCompare(b.marketId))[0];
      if (market) return { market, outcome: rule.outcome, why: rule.why };
    }
  }
  return undefined;
}

/**
 * Open, priceable event markets that share words with the belief and its themes, a theme's own hedge markets first:
 * what the model may pick a hedge from.
 */
export function candidateEvents(
  theme: string, shortlistThemes: readonly ThemeDef[], events: readonly EventMarket[], now: number, limit = 8,
): EventMarket[] {
  const query = new Set([...tokens(theme), ...shortlistThemes.flatMap((t) => (t.eventWords ?? []).flatMap((word) => [...words(word)]))]);
  const rules = shortlistThemes.flatMap((t) => t.events ?? []);
  if (!query.size) return [];
  return events.flatMap((market) => {
    if (!quotableEvent(market, "yes", now) && !quotableEvent(market, "no", now)) return [];
    const text = words(`${market.eventTitle} ${market.title}`);
    const curated = rules.some((rule) => rule.event.test(market.eventTitle) && rule.market.test(market.title)) ? 10 : 0;
    const score = curated + [...query].filter((word) => text.has(word)).length;
    return score > 0 ? [{ market, score }] : [];
  }).sort((a, b) => b.score - a.score || a.market.closesAt - b.market.closesAt || a.market.marketId.localeCompare(b.market.marketId))
    .slice(0, limit).map(({ market }) => market);
}
