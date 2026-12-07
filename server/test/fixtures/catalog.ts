// The venues and the deterministic reader the HTTP tests price with: seeded Phoenix marks and Jupiter books, and a
// reader that knows this file's phrasings. Nothing here decides a price, a size, a card or a settlement; the tests
// feed it to the real loop, catalog and reader interfaces exactly as a live venue and model would answer.
import { decideOffer, retrieveMarkets } from "../../src/basket/index.ts";
import type {
  AssetClass, Belief, Catalog, EventBelief, EventMarket, Instrument, MarketRelation, PerpMarket,
} from "../../src/basket/index.ts";
import { MICRO_PER_CENT, MICRO_PER_USD } from "../../src/basket/config.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "../../src/bot/catalog.ts";
import { parseCall, parseCallMe, parseCallOption, parseFade, parseFold, parseSocialCommand } from "../../src/bot/commands.ts";
import { isTabCommand } from "../../src/bot/tab-commands.ts";
import { toBeliefs } from "../../src/reader/reader.ts";
import type { ChatWindow, ModelBelief } from "../../src/reader/types.ts";
import type { MarketState } from "../../src/tracking/value.ts";
import type { TrackerQuotes } from "../../src/tracking/tracker.ts";

// --- The venues -----------------------------------------------------------------------------------

const day = 24 * 60 * 60_000;

interface PerpSeed {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  markMicros: bigint;
  baseLotsDecimals: number;
  tickSize: number;
  /** How the chat says it, lowercase. */
  words: readonly string[];
}

// Lot sizes and ticks as Phoenix lists comparable markets (test/fixtures/phoenix-markets.json).
const perpSeeds: readonly PerpSeed[] = [
  { symbol: "NVDA", name: "NVIDIA", assetClass: "equity", markMicros: 142_000_000n, baseLotsDecimals: 3, tickSize: 10, words: ["nvda", "nvidia", "jensen"] },
  { symbol: "BTC", name: "Bitcoin", assetClass: "crypto", markMicros: 96_500_000_000n, baseLotsDecimals: 5, tickSize: 10, words: ["btc", "bitcoin"] },
  { symbol: "SOL", name: "Solana", assetClass: "crypto", markMicros: 218_000_000n, baseLotsDecimals: 2, tickSize: 100, words: ["sol", "solana"] },
  { symbol: "ETH", name: "Ethereum", assetClass: "crypto", markMicros: 3_450_000_000n, baseLotsDecimals: 3, tickSize: 100, words: ["eth", "ethereum", "ether"] },
  { symbol: "TSLA", name: "Tesla", assetClass: "equity", markMicros: 352_000_000n, baseLotsDecimals: 3, tickSize: 10, words: ["tsla", "tesla"] },
  { symbol: "XAU", name: "Gold", assetClass: "commodity", markMicros: 2_640_000_000n, baseLotsDecimals: 3, tickSize: 100, words: ["gold", "xau"] },
];

interface EventSeed {
  marketId: string;
  category: string;
  eventTitle: string;
  title: string;
  yesCents: number;
  closesAt: string;
  rules: string;
}

/**
 * A claim market: a question no perp prices (the Fed, an IPO). The reader gives a take on it this neutral claim, and
 * the take names it when it matches `pattern`.
 */
interface ClaimSeed extends EventSeed {
  claim: string;
  topics: readonly string[];
  pattern: RegExp;
}

const claimSeeds: readonly ClaimSeed[] = [
  {
    marketId: "jup-fed-dec", category: "economics", eventTitle: "Fed cuts rates in December", title: "25 bps decrease", yesCents: 62,
    closesAt: "2026-12-16T19:00:00Z", rules: "Resolves yes if the FOMC lowers the federal funds target range by 25 bps at its December 2026 meeting.",
    claim: "the fed cuts rates in december", topics: ["fed", "rate cut"],
    pattern: /\bfed\b[^.]*\bcuts?\b|\brate cuts?\b|\bcuts? rates\b|\b25 ?bps\b/,
  },
  {
    marketId: "jup-cpi-nov", category: "economics", eventTitle: "November CPI above 2.8%?", title: "Above 2.8%", yesCents: 48,
    closesAt: "2026-12-10T13:30:00Z", rules: "Resolves yes if the BLS reports November 2026 CPI-U year-over-year inflation above 2.8%.",
    claim: "november cpi comes in above 2.8%", topics: ["cpi", "inflation"],
    pattern: /\bcpi\b|\binflation\b/,
  },
  {
    marketId: "jup-openai-ipo", category: "tech", eventTitle: "Will OpenAI IPO before 2027?", title: "OpenAI IPO before 2027", yesCents: 22,
    closesAt: "2026-12-31T23:59:00Z", rules: "Resolves yes if OpenAI's shares begin trading on a public exchange before Jan 1, 2027.",
    claim: "openai goes public before 2027", topics: ["openai", "ipo"],
    pattern: /\bopenai\b[^.]*\b(?:ipo|goes public|go public)\b|\bipo\b[^.]*\bopenai\b/,
  },
];

/**
 * Price templates, worded the way Jupiter lists them (basket/event.ts parseEvent), so a price take on a perp below
 * gets its event leg by the same matching the live catalog uses: the perp and a YES on its level, or for a bear the
 * NO mirror on the rally level.
 */
const templateSeeds: readonly EventSeed[] = [
  {
    marketId: "jup-nvda-150", category: "finance", eventTitle: "NVIDIA closes above ___ on December 31?", title: "$150", yesCents: 44,
    closesAt: "2026-12-31T21:00:00Z", rules: "Resolves yes if NVIDIA (NVDA) closes above $150.00 on Dec 31, 2026.",
  },
  {
    marketId: "jup-btc-100k", category: "crypto", eventTitle: "What price will Bitcoin hit in December?", title: "↑ $100,000", yesCents: 54,
    closesAt: "2026-12-31T23:59:00Z", rules: "Resolves yes if any Coinbase BTC-USD 1-minute candle trades at or above $100,000 before Dec 31, 2026 11:59 PM ET.",
  },
  {
    marketId: "jup-sol-300", category: "crypto", eventTitle: "What price will Solana hit in December?", title: "↑ $300", yesCents: 31,
    closesAt: "2026-12-31T23:59:00Z", rules: "Resolves yes if any Coinbase SOL-USD 1-minute candle trades at or above $300 before Dec 31, 2026 11:59 PM ET.",
  },
  {
    marketId: "jup-eth-4k", category: "crypto", eventTitle: "What price will Ethereum hit in December?", title: "↑ $4,000", yesCents: 38,
    closesAt: "2026-12-31T23:59:00Z", rules: "Resolves yes if any Coinbase ETH-USD 1-minute candle trades at or above $4,000 before Dec 31, 2026 11:59 PM ET.",
  },
  {
    marketId: "jup-tsla-400", category: "finance", eventTitle: "Tesla closes above ___ on December 31?", title: "$400", yesCents: 35,
    closesAt: "2026-12-31T21:00:00Z", rules: "Resolves yes if Tesla (TSLA) closes above $400.00 on Dec 31, 2026.",
  },
];

const eventSeeds: readonly EventSeed[] = [...claimSeeds, ...templateSeeds];

const claimMarkets = new Map(claimSeeds.map((seed) => [seed.claim, seed.marketId]));

/** Phoenix and Jupiter as the demo has them: marks and books a viewer can move or resolve, always fresh. */
export class DemoCatalog implements CatalogProvider {
  readonly instruments: readonly Instrument[] = perpSeeds.map(({ symbol, name, assetClass }) => ({ symbol, name, assetClass }));
  readonly marks = new Map(perpSeeds.map((seed) => [seed.symbol, seed.markMicros]));
  readonly yesCents = new Map(eventSeeds.map((seed) => [seed.marketId, seed.yesCents]));
  readonly resolved = new Map<string, "yes" | "no">();
  private readonly closesAt: Map<string, number>;

  constructor(now: number) {
    // A demo run within a week of the seeds' dates (or after them) still has a month of open markets, inside the
    // window a take with no stated horizon reads (7 to 45 days).
    this.closesAt = new Map(eventSeeds.map((seed) => {
      const fixed = Date.parse(seed.closesAt);
      return [seed.marketId, fixed > now + 8 * day ? fixed : now + 29 * day];
    }));
  }

  private perp(seed: PerpSeed): PerpMarket {
    return {
      symbol: seed.symbol, marketStatus: "active", baseLotsDecimals: seed.baseLotsDecimals, tickSize: seed.tickSize,
      takerFee: 350n, isolatedOnly: true, mark: this.marks.get(seed.symbol) ?? null,
    };
  }

  private event(seed: EventSeed): EventMarket {
    const resolved = this.resolved.get(seed.marketId);
    const yes = BigInt(this.yesCents.get(seed.marketId) ?? seed.yesCents) * MICRO_PER_CENT;
    const no = 100n * MICRO_PER_CENT - yes;
    const half = MICRO_PER_CENT / 2n;
    const depth = 500n * MICRO_PER_USD;
    return {
      marketId: seed.marketId, eventId: `${seed.marketId}-event`, category: seed.category, eventTitle: seed.eventTitle,
      title: seed.title, rules: seed.rules, rulesPrimary: seed.rules, rulesSecondary: null,
      status: resolved ? "closed" : "open", closesAt: this.closesAt.get(seed.marketId)!,
      buyYesPriceUsd: yes + half, sellYesPriceUsd: yes - half, buyNoPriceUsd: no + half, sellNoPriceUsd: no - half,
      volume: 25_000, yesAsks: [{ price: yes + half, contractsMicro: depth }], noAsks: [{ price: no + half, contractsMicro: depth }],
    };
  }

  forTime(now: number): Catalog {
    return { asOf: now, instruments: this.instruments, perps: perpSeeds.map((seed) => this.perp(seed)), events: eventSeeds.map((seed) => this.event(seed)) };
  }

  async prepareBelief(belief: Belief, readMarkets: ReadMarkets): Promise<PreparedOffer> {
    const now = Date.now();
    const retrieved = belief.kind === "event" ? retrieveMarkets(belief, this.forTime(now).events, now) : [];
    const relations = retrieved.length ? await readMarkets(belief as EventBelief, retrieved, now) : [];
    return (history, at) => decideOffer(belief, history, this.forTime(at), at, relations);
  }

  /** Each market as Jupiter's GET /markets/{id} would read: resolved, or open with each side's bid and ask. */
  state(marketId: string): MarketState {
    const result = this.resolved.get(marketId);
    if (result) return { kind: "resolved", result };
    const seed = eventSeeds.find((candidate) => candidate.marketId === marketId);
    if (!seed) return { kind: "unknown" };
    const market = this.event(seed);
    return {
      kind: "open",
      yes: { bid: market.sellYesPriceUsd!, ask: market.buyYesPriceUsd! },
      no: { bid: market.sellNoPriceUsd!, ask: market.buyNoPriceUsd! },
    };
  }

  /** The resolved markets, for valuing what's held in them. */
  resolvedStates(): Map<string, MarketState> {
    return new Map([...this.resolved].map(([marketId, result]) => [marketId, { kind: "resolved", result }]));
  }

  quotes(): TrackerQuotes {
    return { perps: (now) => this.forTime(now).perps, market: async (marketId) => this.state(marketId) };
  }
}

// --- The reader ------------------------------------------------------------------------------------

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const says = (text: string, phrases: readonly string[]) =>
  phrases.some((phrase) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(phrase)}(?:'s)?(?![\\p{L}\\p{N}])`, "u").test(text));

const bullish = ["cooking", "rips", "rip", "ripping", "pumps", "pump", "pumping", "mooning", "moon", "not selling", "long", "bullish",
  "higher", "send it", "sending", "clears", "hits", "going up", "rally", "rallies", "up only", "buying"];
const bearish = ["cooked", "dumping", "dump", "dumps", "short", "shorting", "bearish", "lower", "topping", "topped", "tanking", "tank",
  "tanks", "crash", "crashing", "going down", "puts"];
const strong = ["cooking", "mooning", "not selling", "send it", "rips", "pumps", "tanking", "no way", "lock", "lock it", "guaranteed", "easy"];
/** A hedge wins over a strong word: "lowkey think eth rips" is low. */
const unsure = ["idk", "could be wrong", "maybe", "might", "not sure", "lowkey", "low key", "kinda", "probably", "prob", "i guess",
  "nfa", "not financial advice"];
const tells = ["not financial advice", "could be wrong", "lowkey", "low key", "nfa", "idk", "maybe", "probably", "kinda"];
const noWords = ["no way", "won't", "wont", "not", "never", "doubt", "isn't", "aren't", "no chance"];

/** How sure a take sounds: a hedge ("lowkey", "idk") makes it low even beside a strong word, then strong words high. */
export function confidenceOf(text: string): ModelBelief["confidence"] {
  const said = plain(text);
  return says(said, unsure) ? "low" : says(said, strong) ? "high" : "medium";
}

function horizonOf(text: string): ModelBelief["horizon"] {
  if (says(text, ["today", "tonight", "eod", "by close"])) return "today";
  if (says(text, ["this week", "by friday", "friday", "next week", "week"])) return "week";
  if (says(text, ["this month", "few weeks", "weeks", "month", "by christmas"])) return "weeks";
  if (says(text, ["months", "this year", "next year", "by summer", "eoy"])) return "months";
  return "unspecified";
}

/** The tell exactly as the member typed it, or null. */
function tellOf(original: string): string | null {
  const lower = original.toLowerCase().replace(/[’‘]/g, "'");
  for (const tell of tells) {
    const at = lower.search(new RegExp(`(?<![\\p{L}\\p{N}])${escape(tell)}(?![\\p{L}\\p{N}])`, "u"));
    if (at >= 0) return original.slice(at, at + tell.length);
  }
  return null;
}

/** Whether a message is a command, which the loop never sends to a reader. */
function isCommand(text: string): boolean {
  return Boolean(parseCall(text) || parseCallOption(text) || parseFade(text) || parseFold(text) || parseSocialCommand(text)
    || parseCallMe(text) || isTabCommand(text));
}

/** The demo's reading of one message, as the model's raw output, for the reader's own checks (toBeliefs). */
function readMessage(message: ChatWindow["messages"][number]): ModelBelief | undefined {
  const quote = message.text.trim();
  const text = plain(quote);
  if (!quote || isCommand(quote)) return undefined;
  const tell = tellOf(quote);
  const horizon = horizonOf(text);
  const base = {
    memberId: message.memberId, quoteMessageId: message.messageId, threadMessageIds: [], quote, horizon, tell,
    subject: null, ticker: null, assetClass: null, direction: null, claim: null, stance: null, topics: [],
  };
  const event = claimSeeds.find((seed) => seed.pattern.test(text));
  if (event) {
    return {
      ...base, kind: "event", claim: event.claim, topics: [...event.topics],
      stance: says(text, noWords) ? "no" : "yes",
      confidence: confidenceOf(text),
    };
  }
  const asset = perpSeeds.find((seed) => says(text, seed.words));
  if (!asset) return undefined;
  const up = says(text, bullish);
  const down = says(text, bearish) && !says(text, ["not selling"]);
  if (up === down) return undefined;
  return {
    ...base, kind: "price", subject: asset.name.toLowerCase(), ticker: asset.symbol, assetClass: asset.assetClass,
    direction: up ? "up" : "down",
    confidence: confidenceOf(text),
  };
}

/** The demo's deterministic reader: no model, the demo's phrasings only. The Take Studio uses it without OPENAI_API_KEY. */
export const demoReader = {
  async readBeliefs(window: ChatWindow): Promise<Belief[]> {
    return toBeliefs({ beliefs: window.messages.flatMap((message) => readMessage(message) ?? []) }, window).beliefs;
  },
  async readMarkets(belief: EventBelief, candidates: readonly EventMarket[]): Promise<MarketRelation[]> {
    const target = claimMarkets.get(belief.claim);
    if (target === undefined || !candidates.some((market) => market.marketId === target)) return [];
    return candidates.map((market) => ({ marketId: market.marketId, relation: market.marketId === target ? "yes_if_true" : "unrelated" }));
  },
};
