// The /demo sandbox: a four-friend group chat ("harbor crew") wired to Bluff's real chat loop,
// executor, tracker, social game and receipts, on its own in-memory SQLite
// database, so a click on the demo page never touches data/bluff.sqlite. Nothing here decides a price,
// a size, a card or a settlement: the sandbox only stands in for the chat app (DemoTransport), the
// venues (DemoCatalog: marks and books a viewer can move) and the model (a deterministic reader for
// the demo's phrasings, so /demo works with no OPENAI_API_KEY).
//
// Everything runs instantly: the loop's lull, typing and delays are off (`instant`), the tracker
// ignores quiet hours, and each action waits for everything it set off before answering. The
// tracker's clock is the sandbox's own (demoNow), moved forward on a perp move so the once-a-day
// update rule can be watched in one sitting.
//
// Each viewer gets their own sandbox (createDemoSessionPool), keyed by a random session ID in a
// cookie, so two judges clicking at once never see or reset each other's chat. A read with no session
// (a shared board link, a crawler) gets the showcase: a separate seeded sandbox nobody acts on.
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import OpenAI from "openai";
import { decideOffer, retrieveMarkets } from "../basket/index.ts";
import type {
  AssetClass, Belief, Catalog, EventBelief, EventMarket, Instrument, MarketRelation, PerpMarket,
} from "../basket/index.ts";
import { MICRO_PER_CENT, MICRO_PER_USD } from "../basket/config.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "../bot/catalog.ts";
import { parseCall, parseCallMe, parseCallOption, parseFade, parseFold, parseSocialCommand } from "../bot/commands.ts";
import { PaperExecutor, paperCloses } from "../bot/executor.ts";
import { readOpenPositions } from "../bot/group-state.ts";
import { createChatLoop } from "../bot/loop.ts";
import type { ChatLoop } from "../bot/loop.ts";
import { ChatMembers } from "../bot/members.ts";
import { BotStorage } from "../bot/storage.ts";
import { isTabCommand } from "../bot/tab-commands.ts";
import { daysSince, tabLines } from "../bot/tab-voice.ts";
import type { ChatTransport, InboundMessage, InboundReaction, SendOptions } from "../bot/transport.ts";
import { ExecutionStorage } from "../execution/storage.ts";
import type { BoardCardData, ReceiptCardData, RivalryCardData } from "../cards/index.ts";
import { createPaymentService, createTabStore, formatCents } from "../ledger/index.ts";
import type { TabScope } from "../ledger/index.ts";
import { createReceiptService } from "../receipts/index.ts";
import { readMarkets as modelReadMarkets } from "../reader/markets.ts";
import { readBeliefs as modelReadBeliefs, toBeliefs } from "../reader/reader.ts";
import type { ChatWindow, ModelBelief } from "../reader/types.ts";
import { SocialStorage } from "../social/index.ts";
import { createTracker } from "../tracking/tracker.ts";
import type { Tracker, TrackerQuotes } from "../tracking/tracker.ts";
import { decodeLegs, spendOf } from "../tracking/holdings.ts";
import { eventValue } from "../tracking/value.ts";
import type { MarketState } from "../tracking/value.ts";
import { ChatIdentities } from "../wallets/identities.ts";
import { WalletStorage } from "../wallets/storage.ts";
import { buildDashboard } from "./dashboard.ts";
import type { DashboardSummaryResponse } from "./dashboard.ts";
import {
  buildBoard, buildBoardCard, buildReceipt, buildReceiptCard, buildRivalryCard, demoGroupId, DemoError, shortHash,
} from "./public-api.ts";
import type {
  DemoMarketMove, DemoMessage, DemoSettlementVerifyResponse, DemoStateResponse, DemoTabState, GroupSource,
  PublicBoardResponse, PublicReceiptResponse,
} from "./public-api.ts";

const groupLabel = "harbor crew";
const app = "imessage" as const;
const day = 24 * 60 * 60_000;
const startingBalanceMicros = 250n * MICRO_PER_USD;
/** The chat shows at most this many of the newest messages. */
const shownMessages = 200;

const demoMembers = [
  { id: "sam", handle: "+15550001001", name: "sam" },
  { id: "maya", handle: "+15550001002", name: "maya" },
  { id: "dev", handle: "+15550001003", name: "dev" },
  { id: "jo", handle: "+15550001004", name: "jo" },
] as const;

/** Whose account /dashboard shows in the demo: the first crew member. */
const demoAccount = demoMembers[0];

/**
 * The opening scenario, played through the real loop so every card, call, settlement and roast is the loop's and the
 * tracker's own:
 *   - sam's NVDA take, paired (long NVDA + YES on NVDA closing above $150), called by sam; NVDA then moves up 4%
 *   - maya's BTC take, called by jo and faded by sam (short BTC + the NO mirror); BTC then slips 3%: a live rivalry,
 *     the faders ahead
 *   - dev's Fed take (event only), called by sam and faded by maya, then resolved yes: a settled rivalry
 *   - sam's CPI take (event only), called by sam and faded by jo, then resolved yes: sam's own call, settled right
 *   - sam's gold take (perp only), called by sam; gold then moves up 3%
 *   - sam's Tesla short, all talk; Tesla then rallies 12%, and Bluff posts its receipt check
 *   - dev's hedged ETH take ("lowkey": low confidence), left open for anyone to call or fade
 * So the demo account opens with three live positions, two settled wins, a scored take gone wrong (a 75% hit rate on
 * four takes) and a live rivalry. A price move here leaves the tracker's clock alone, so every card is still open.
 */
type OpeningStep =
  | { take: string; member: string; text: string }
  | { on: string; member: string; text: string }
  | { resolve: string; result: "yes" | "no" }
  | { move: string; deltaPct: number };

const openingScenario: readonly OpeningStep[] = [
  { take: "nvda", member: "sam", text: "lol jensen's cooking again, i'm not selling" },
  { on: "nvda", member: "sam", text: "call 25" },
  { take: "btc", member: "maya", text: "btc hits 100k this month, easy" },
  { on: "btc", member: "jo", text: "call 20" },
  { on: "btc", member: "sam", text: "fade 20" },
  { take: "fed", member: "dev", text: "fed cuts rates in december, lock it" },
  { on: "fed", member: "sam", text: "call 10" },
  { on: "fed", member: "maya", text: "fade 10" },
  { resolve: "jup-fed-dec", result: "yes" },
  { take: "cpi", member: "sam", text: "cpi prints hot, above 2.8 easy" },
  { on: "cpi", member: "sam", text: "call 10" },
  { on: "cpi", member: "jo", text: "fade 10" },
  { take: "cpi-no", member: "jo", text: "no way cpi prints above 2.8" },
  { resolve: "jup-cpi-nov", result: "yes" },
  { take: "gold", member: "sam", text: "gold rips this month" },
  { on: "gold", member: "sam", text: "call 15" },
  { take: "tsla", member: "sam", text: "tesla tanking this week" },
  { move: "NVDA", deltaPct: 4 },
  { move: "XAU", deltaPct: 3 },
  { move: "BTC", deltaPct: -3 },
  { move: "TSLA", deltaPct: 12 },
  { take: "ipo", member: "maya", text: "openai goes public before 2027, lock it" },
  { take: "eth", member: "dev", text: "lowkey think eth rips this month" },
];

// --- The venues -----------------------------------------------------------------------------------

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

// --- The chat app ----------------------------------------------------------------------------------

interface LoggedMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  at: number;
  replyTo?: string;
  reactions: { emoji: string; by: string }[];
}

/** The chat app, as far as the loop can tell: every line Bluff posts lands in the sandbox's log. */
class DemoTransport implements ChatTransport {
  readonly app = app;
  readonly cardFormat = "text" as const;
  readonly limits = { messages: 10_000, windowMs: 1_000, typingRefreshMs: 1_000 };
  private readonly log: LoggedMessage[];
  private readonly nextId: () => string;
  /** Bluff's newest post, plus one: a member's next message comes after it by the chat's clock. */
  lastPostAt = 0;

  constructor(log: LoggedMessage[], nextId: () => string) {
    this.log = log;
    this.nextId = nextId;
  }

  async send(_groupId: string, text: string, options: SendOptions): Promise<string> {
    const id = this.nextId();
    const at = Date.now();
    this.log.push({ id, senderId: "bluff", senderName: "focal", text, at, replyTo: options.replyTo, reactions: [] });
    this.lastPostAt = at + 1;
    return id;
  }

  async react(_groupId: string, messageId: string, emoji: string): Promise<void> {
    const message = this.log.find((candidate) => candidate.id === messageId);
    if (message && !message.reactions.some((reaction) => reaction.by === "bluff" && reaction.emoji === emoji)) {
      message.reactions.push({ emoji, by: "bluff" });
    }
  }

  async typing(): Promise<void> {}
}

// --- The sandbox -----------------------------------------------------------------------------------

export interface DemoSandbox {
  readonly groupId: string;
  state(): DemoStateResponse;
  sendMessage(memberId: string, text: string, replyTo?: string): Promise<DemoStateResponse>;
  sendReaction(memberId: string, messageId: string, emoji: string): Promise<DemoStateResponse>;
  moveMarket(action: DemoMarketMove): Promise<DemoStateResponse>;
  paySettlement(settlementId: string): Promise<DemoStateResponse>;
  verifySettlement(settlementId: string): Promise<DemoSettlementVerifyResponse | undefined>;
  reset(): Promise<DemoStateResponse>;
  receipt(idOrHash: string): Promise<PublicReceiptResponse | undefined>;
  board(memberId?: string): PublicBoardResponse;
  receiptCardData(idOrHash: string): ReceiptCardData | undefined;
  rivalryCardData(offerId: string): RivalryCardData | undefined;
  boardCardData(): BoardCardData;
  /** The demo account's portfolio (sam), read from the same database as the chat and the board. */
  dashboard(): DashboardSummaryResponse;
  /** The demo account calls or fades a card, said in the chat as a reply to it. A refusal is a 409 with Bluff's reply. */
  act(input: DemoAct): Promise<{ positionId: string; message: string; summary: DashboardSummaryResponse }>;
  /** The demo account folds a basket, "fold" in reply to its card. */
  fold(positionId: string): Promise<{ realizedPnlMicros: bigint; message: string; summary: DashboardSummaryResponse }>;
  /** A public take said in the chat by its author as a guest; the card Bluff offered on it, once per take. */
  importTake(take: { id: string; quote: string; authorName: string }): Promise<string | undefined>;
  stop(): Promise<void>;
}

/** A call or fade from the dashboard: `dropLeg` drops one kind of a two-leg card's legs (a call only). */
export interface DemoAct {
  offerId: string;
  side: "call" | "fade";
  amountMicros: bigint;
  dropLeg?: "perp" | "event";
}

const base58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A stand-in Solana address for a demo wallet: 32 bytes from its name, in base58. */
function demoAddress(name: string): string {
  const bytes = createHash("sha256").update(`bluff:demo:${name}`).digest();
  let value = BigInt(`0x${bytes.toString("hex")}`);
  let text = "";
  while (value > 0n) {
    text = base58[Number(value % 58n)] + text;
    value /= 58n;
  }
  return text;
}

const usd = (micros: bigint) => {
  const cents = (micros < 0n ? -micros : micros) / MICRO_PER_CENT;
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${micros < 0n ? "-" : ""}${whole}.${(cents % 100n).toString().padStart(2, "0")}`;
};

const quiet: Pick<Console, "info" | "warn"> = { info: () => {}, warn: (message?: unknown) => console.warn(`demo: ${String(message)}`) };

/** One run of the demo: its own database, loop and tracker. A reset throws it away for a new one. */
function createWorld(generation: number) {
  const db = new DatabaseSync(":memory:");
  const startedAt = Date.now();
  let offsetMs = 0;
  let forecastAt = startedAt;
  const demoNow = () => Date.now() + offsetMs;
  const log: LoggedMessage[] = [];
  let sequence = 0;
  const nextId = (kind: "m" | "b") => `g${generation}-${kind}${++sequence}`;

  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const social = new SocialStorage(db);
  const execution = new ExecutionStorage(db);
  const receipts = createReceiptService({ db, env: {}, logger: quiet });
  const catalog = new DemoCatalog(startedAt);
  const executor = new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps });
  const tabScope: TabScope = { app: "demo", groupId: demoGroupId };
  const tabStore = createTabStore(db);
  const basePayments = createPaymentService({ store: tabStore, mode: "demo", livePaymentsEnabled: false });
  // Unified demo wallet: check payer's live demo cash before executing any demo-rail payment or direct send.
  const payments = {
    ...basePayments,
    async executePayment(input: Parameters<typeof basePayments.executePayment>[0]) {
      const settlement = tabStore.getSettlement(input.settlementId);
      if (
        settlement
        && settlement.app === input.scope.app
        && settlement.groupId === input.scope.groupId
        && settlement.rail === "demo"
        && settlement.status === "requested"
        && settlement.payerHandle === input.actorHandle
      ) {
        const available = balances().get(settlement.payerHandle) ?? 0n;
        const needed = settlement.amountCents * MICRO_PER_CENT;
        if (available < needed) {
          return {
            ok: false as const,
            code: "insufficient_balance" as const,
            message: `not enough in your focal wallet (have $${usd(available)}, need ${formatCents(settlement.amountCents)}).`,
          };
        }
      }
      return basePayments.executePayment(input);
    },
  };
  /** Message IDs of Bluff's payment readback lines, mapped to their settlement ID. */
  const payMessages = new Map<string, string>();

  // With an OpenAI key, a message the demo's reader doesn't know still gets a real read; without one it's chatter.
  const client = process.env.OPENAI_API_KEY ? new OpenAI({ logLevel: "off", maxRetries: 0 }) : undefined;

  async function readBeliefs(window: ChatWindow, now: number): Promise<Belief[]> {
    const beliefs = await demoReader.readBeliefs(window);
    const newest = window.messages.at(-1);
    if (!client || !newest || isCommand(newest.text) || beliefs.some((belief) => belief.messageIds[0] === newest.messageId)) return beliefs;
    const read = await modelReadBeliefs({ groupId: window.groupId, messages: [newest] }, now, { client }).catch(() => []);
    return [...beliefs, ...read];
  }

  async function readMarkets(belief: EventBelief, candidates: readonly EventMarket[], now: number): Promise<MarketRelation[]> {
    const known = await demoReader.readMarkets(belief, candidates);
    if (known.length || !client) return known;
    return (await modelReadMarkets(belief, candidates, now, { client }).catch(() => undefined))?.relations ?? [];
  }

  const transport = new DemoTransport(log, () => nextId("b"));
  // The demo is its own explicit forecast scope: its fake iMessage IDs never stand in for a real iMessage chat.
  const loop: ChatLoop = createChatLoop({
    transport, storage, members, identities, wallets, executor, catalog, readBeliefs, readMarkets, logger: quiet,
    random: () => 0, receipts, social, execution, publicUrl: "", instant: true,
    tabs: {
      store: tabStore,
      payments,
      app: "demo",
      onGroupVerified: async (groupId) => groupId === demoGroupId,
      onPayMessage: ({ messageId, settlementId }) => {
        payMessages.set(messageId, settlementId);
      },
    },
    forecastScope: "demo",
  });
  const tracker: Tracker = createTracker({
    db, members, quotes: catalog.quotes(), posters: (chatApp) => (chatApp === app ? loop : undefined), logger: quiet,
    social, ignoreQuietHours: true, now: demoNow, forecastNow: () => Math.max(demoNow(), forecastAt), forecastScope: "demo",
  });

  for (const member of demoMembers) {
    wallets.saveMember({
      handle: member.handle, privyUserId: `demo:${member.id}`, walletId: `demo-wallet-${member.id}`, address: demoAddress(member.id),
    }, startedAt);
    wallets.setSigner(member.handle, "active", startedAt);
    members.see(demoGroupId, member.handle, member.name, startedAt);
    members.setName(app, member.handle, member.name, startedAt);
  }

  const source: GroupSource = {
    db, members, catalog, execution, social, receipts, identities, now: demoNow,
    markets: () => catalog.resolvedStates(), groupLabel: () => groupLabel, paperOnly: true,
  };

  /**
   * Each member's unified Bluff wallet cash: $250, less what their baskets' legs actually put in (what a call leaves
   * unspent "stays in your wallet"), plus what folds paid back and what resolved, plus net settled demo-rail wallet
   * transfers (tab settlements and direct sends). So cash plus what's held is always $250 + trading P&L + net wallet
   * transfers, and total group pool across all four members equals 4 * $250 + sum(trading P&L).
   */
  function balances(): Map<string, bigint> {
    const cash = new Map<string, bigint>(demoMembers.map((member) => [member.handle, startingBalanceMicros]));
    const add = (handle: string, micros: bigint) => {
      if (cash.has(handle)) cash.set(handle, cash.get(handle)! + micros);
    };
    for (const row of db.prepare("SELECT handle, amount_micros, legs FROM paper_executions").all()) {
      const spent = row.legs === null ? BigInt(row.amount_micros as number | bigint)
        : decodeLegs(String(row.legs)).reduce((sum, leg) => sum + spendOf(leg), 0n);
      add(String(row.handle), -spent);
    }
    for (const row of db.prepare("SELECT handle, proceeds_micros FROM paper_closes").all()) add(String(row.handle), BigInt(row.proceeds_micros as number | bigint));
    // A resolved market pays out (or doesn't) whether or not the basket was folded.
    const resolved = catalog.resolvedStates();
    for (const position of readOpenPositions({ db, members, catalog: catalog.forTime(demoNow()), now: demoNow(), execution }, demoGroupId)) {
      for (const leg of position.legs) {
        const state = leg.kind === "event" ? resolved.get(leg.marketId) : undefined;
        if (leg.kind === "event" && state) add(position.handle, eventValue(leg, state) ?? 0n);
      }
    }
    // Settled demo-rail payments & direct sends move dollars directly between the two members' same wallets.
    // External claims (Venmo/cash) settle off-wallet and never touch Bluff wallet balances.
    for (const settlement of tabStore.getSnapshot(tabScope, Date.now()).settlements) {
      if (settlement.rail !== "demo" || settlement.status !== "settled") continue;
      const transferMicros = settlement.amountCents * MICRO_PER_CENT;
      add(settlement.payerHandle, -transferMicros);
      add(settlement.payeeHandle, transferMicros);
    }
    return cash;
  }

  function memberById(id: string) {
    const member = demoMembers.find((candidate) => candidate.id === id);
    if (!member) throw new DemoError(404, "no such member");
    return member;
  }

  /** Waits until Bluff's newest post is behind the chat's clock, so the next message comes after it. */
  async function nextAt(): Promise<number> {
    while (Date.now() <= transport.lastPostAt) await new Promise((resolve) => setTimeout(resolve, 1));
    const last = log.at(-1)?.at ?? 0;
    return Math.max(Date.now(), last + 1);
  }

  /** Someone in the chat: a crew member, or a guest whose public take was brought in. */
  type Speaker = { id: string; handle: string; name: string };
  const guests = new Map<string, Speaker>();

  /** A message from `speaker`, through the loop; resolves to its ID once everything it set off is done. */
  async function say(speaker: Speaker, text: string, replyTo?: string): Promise<string> {
    if (replyTo !== undefined && !log.some((message) => message.id === replyTo)) throw new DemoError(404, "no such message");
    const at = await nextAt();
    const messageId = nextId("m");
    log.push({ id: messageId, senderId: speaker.id, senderName: speaker.name, text, at, replyTo, reactions: [] });
    const toBluff = replyTo !== undefined && log.find((message) => message.id === replyTo)?.senderId === "bluff";
    const mention = /(?<![\p{L}\p{N}])@?(?:focal|bluff)(?![\p{L}\p{N}])/iu;
    const event: InboundMessage = {
      kind: "message", eventId: `${messageId}:event`, groupId: demoGroupId, messageId, handle: speaker.handle, fallbackName: speaker.name,
      text, media: [], original: true, at, replyTo, directed: toBluff || mention.test(text),
      directedText: text.replace(mention, "").trim(),
    };
    await loop.receive(event);
    await loop.flush();
    return messageId;
  }

  async function sendMessage(memberId: string, text: string, replyTo?: string): Promise<void> {
    await say(memberById(memberId), text, replyTo);
  }

  async function sendReaction(memberId: string, messageId: string, emoji: string): Promise<void> {
    const member = memberById(memberId);
    const message = log.find((candidate) => candidate.id === messageId);
    if (!message) throw new DemoError(404, "no such message");
    const index = message.reactions.findIndex((reaction) => reaction.by === member.id && reaction.emoji === emoji);
    const added = index < 0;
    if (added) message.reactions.push({ emoji, by: member.id });
    else message.reactions.splice(index, 1);
    const at = await nextAt();
    const event: InboundReaction = {
      kind: "reaction", eventId: `${nextId("m")}:reaction`, groupId: demoGroupId, messageId, handle: member.handle,
      fallbackName: member.name, emoji, added, at,
    };
    await loop.receive(event);
    await loop.flush();
  }

  /** How far a perp move moves the tracker's clock: a day and a minute, so the next move is due an update. */
  const advanceMs = day + 60_000;

  /** A viewer's move: a perp move also moves the tracker's clock (advanceMs); the opening scenario's (`advance` off) doesn't. */
  async function moveMarket(action: DemoMarketMove, advance = true): Promise<void> {
    if (action.kind === "perp") {
      const symbol = action.symbol.toUpperCase();
      const mark = catalog.marks.get(symbol);
      if (mark === undefined) throw new DemoError(404, "no such market");
      const moved = (mark * BigInt(Math.round((100 + action.deltaPct) * 100))) / 10_000n;
      if (moved <= 0n) throw new DemoError(400, "that move goes below zero");
      catalog.marks.set(symbol, moved);
      if (advance) offsetMs += advanceMs;
    } else {
      if (!catalog.yesCents.has(action.marketId)) throw new DemoError(404, "no such market");
      if (catalog.resolved.has(action.marketId)) throw new DemoError(409, "that market already resolved");
      const event = catalog.forTime(demoNow()).events.find(({ marketId }) => marketId === action.marketId);
      if (event) forecastAt = Math.max(forecastAt, event.closesAt);
      catalog.resolved.set(action.marketId, action.resolve);
    }
    await tracker.tick();
    await loop.flush();
  }

  /** Each message's receipt link: on a card, its take's; on a take with no card, its own. */
  function receiptLinks(): Map<string, string> {
    const links = new Map<string, string>();
    const carded = new Set<string>();
    for (const row of db.prepare(`
      SELECT o.messageId AS card, json_extract(b.messageIds, '$[0]') AS take, b.id AS beliefId
      FROM offers o JOIN beliefs b ON b.id = o.beliefId WHERE o.groupId = ? AND o.messageId IS NOT NULL AND instr(o.id, ':') = 0
    `).all(demoGroupId)) {
      const receipt = receipts.get(String(row.beliefId));
      if (!receipt) continue;
      links.set(String(row.card), `/r/${shortHash(receipt)}`);
      carded.add(String(row.take));
    }
    for (const row of db.prepare("SELECT id, json_extract(messageIds, '$[0]') AS take FROM beliefs WHERE groupId = ?").all(demoGroupId)) {
      const take = String(row.take);
      const receipt = receipts.get(String(row.id));
      if (receipt && !carded.has(take) && !links.has(take)) links.set(take, `/r/${shortHash(receipt)}`);
    }
    return links;
  }

  const demoIdOf = (handle: string) =>
    demoMembers.find((member) => member.handle === handle)?.id
    ?? [...guests.values()].find((guest) => guest.handle === handle)?.id
    ?? handle;

  function messages(): DemoMessage[] {
    const links = receiptLinks();
    const nameOf = members.names(app, demoGroupId);
    return log.slice(-shownMessages).map((message) => {
      const card = message.senderId === "bluff" ? storage.card(demoGroupId, message.id) : undefined;
      const receiptUrl = links.get(message.id);
      const settlementId = payMessages.get(message.id);
      const settlement = settlementId ? tabStore.getSettlement(settlementId) : undefined;
      return {
        id: message.id, senderId: message.senderId, senderName: message.senderName, text: message.text, at: message.at,
        ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
        reactions: message.reactions.map((reaction) => ({ ...reaction })),
        ...(card ? { isCard: true, offerId: card.offerId } : {}),
        ...(receiptUrl === undefined ? {} : { receiptUrl }),
        ...(settlement ? {
          payAction: {
            settlementId: settlement.id,
            amountLabel: formatCents(settlement.amountCents),
            payer: nameOf(settlement.payerHandle),
            payerHandle: demoIdOf(settlement.payerHandle),
            payee: nameOf(settlement.payeeHandle),
            purpose: settlement.purpose,
            settled: settlement.status === "settled",
          },
        } : {}),
      };
    });
  }

  function tabState(): DemoTabState {
    const now = Date.now();
    const snapshot = tabStore.getSnapshot(tabScope, now);
    const nameOf = members.names(app, demoGroupId);
    return {
      balances: snapshot.balances.map((balance) => ({
        from: nameOf(balance.fromHandle),
        fromHandle: demoIdOf(balance.fromHandle),
        to: nameOf(balance.toHandle),
        toHandle: demoIdOf(balance.toHandle),
        amountUsd: Number(balance.amountCents) / 100,
        amountLabel: formatCents(balance.amountCents),
        days: daysSince(balance.oldestOpenAt, now),
        pendingUsd: Number(balance.pendingCents) / 100,
      })),
      pendingSettlements: snapshot.settlements
        .filter((settlement) =>
          (settlement.status === "requested" && now <= settlement.expiresAt)
          || settlement.status === "prepared"
          || settlement.status === "submitted")
        .map((settlement) => ({
          id: settlement.id,
          from: nameOf(settlement.payerHandle),
          fromHandle: demoIdOf(settlement.payerHandle),
          to: nameOf(settlement.payeeHandle),
          toHandle: demoIdOf(settlement.payeeHandle),
          amountUsd: Number(settlement.amountCents) / 100,
          amountLabel: formatCents(settlement.amountCents),
          rail: settlement.rail,
          purpose: settlement.purpose,
          status: settlement.status,
          note: settlement.note,
        })),
      recentExpenses: snapshot.expenses.slice(-10).reverse().map((expense) => ({
        id: expense.id,
        payer: nameOf(expense.payerHandle),
        label: expense.label,
        totalLabel: formatCents(expense.totalCents),
        status: expense.status,
      })),
    };
  }

  async function paySettlement(settlementId: string): Promise<void> {
    const settlement = tabStore.getSettlement(settlementId);
    if (!settlement || settlement.app !== "demo" || settlement.groupId !== demoGroupId) {
      throw new DemoError(404, "no such payment");
    }
    if (settlement.rail !== "demo") throw new DemoError(409, "that payment isn't a wallet payment");
    if (settlement.status === "settled") throw new DemoError(409, "that payment is already settled");
    if (settlement.status !== "requested") throw new DemoError(409, "that payment is closed");
    const now = Date.now();
    const result = await payments.executePayment({
      scope: tabScope,
      settlementId: settlement.id,
      actorHandle: settlement.payerHandle,
      confirmEventId: `${nextId("m")}:demo-pay`,
      now,
    });
    if (!result.ok) throw new DemoError(result.code === "not_found" ? 404 : 409, result.message);
    if (result.alreadySettled) throw new DemoError(409, "that payment is already settled");
    const nameOf = members.names(app, demoGroupId);
    const payer = nameOf(result.settlement.payerHandle);
    const payee = nameOf(result.settlement.payeeHandle);
    const text = result.settlement.purpose === "send"
      ? tabLines.sent(payer, payee, result.settlement.amountCents, result.settlement.note ?? undefined, false)
      : tabLines.settled(payer, payee, result.remainingCents);
    const at = await nextAt();
    log.push({
      id: nextId("b"),
      senderId: "bluff",
      senderName: "focal",
      text,
      at,
      ...(result.settlement.replyMessageId ? { replyTo: result.settlement.replyMessageId } : {}),
      reactions: [],
    });
    transport.lastPostAt = at + 1;
  }

  async function verifySettlement(settlementId: string): Promise<DemoSettlementVerifyResponse | undefined> {
    const settlement = tabStore.getSettlement(settlementId);
    if (!settlement || settlement.app !== "demo" || settlement.groupId !== demoGroupId) return undefined;
    const verified = await payments.verifyPayment(settlementId);
    if (!verified.ok) return undefined;
    const nameOf = members.names(app, demoGroupId);
    return {
      ok: true,
      settlement: {
        id: verified.settlement.id,
        from: nameOf(verified.settlement.payerHandle),
        to: nameOf(verified.settlement.payeeHandle),
        amountLabel: formatCents(verified.settlement.amountCents),
        rail: verified.settlement.rail,
        status: verified.settlement.status,
        note: verified.settlement.note,
        createdAt: verified.settlement.createdAt,
        settledAt: verified.settlement.settledAt,
      },
      provenance: verified.provenance,
      chainProof: verified.chainProof,
    };
  }

  function board(memberId?: string): PublicBoardResponse {
    // The demo group is known from its first read; before that (mid-seed) it's an empty board.
    return buildBoard(source, demoGroupId, memberId) ?? {
      groupId: demoGroupId, groupLabel, updatedAt: demoNow(), cardPngUrl: `/api/groups/${demoGroupId}/card.png`,
      leaderboard: [], allTalk: [], rivalries: [], receipts: [],
    };
  }

  function state(): DemoStateResponse {
    const cash = balances();
    const at = catalog.forTime(demoNow());
    return {
      groupId: demoGroupId,
      members: demoMembers.map((member) => ({ id: member.id, name: member.name, balanceUsd: usd(cash.get(member.handle) ?? 0n) })),
      messages: messages(),
      markets: {
        perps: at.perps.map((perp) => {
          const initial = perpSeeds.find((seed) => seed.symbol === perp.symbol)!.markMicros;
          const mark = perp.mark ?? initial;
          return { symbol: perp.symbol, markUsd: usd(mark), changePct: Number(((mark - initial) * 1_000n) / initial) / 10 };
        }),
        events: at.events.map((event) => ({
          marketId: event.marketId, title: event.eventTitle,
          yesPriceCents: catalog.resolved.has(event.marketId)
            ? (catalog.resolved.get(event.marketId) === "yes" ? 100 : 0)
            : catalog.yesCents.get(event.marketId)!,
          resolved: catalog.resolved.get(event.marketId) ?? null,
        })),
      },
      board: board(),
      tab: tabState(),
    };
  }

  /** The posted card Bluff offered on a take's message, as its offer and its message. */
  function cardOnTake(takeMessageId: string): { offerId: string; messageId: string } | undefined {
    const row = db.prepare(`
      SELECT o.id, o.messageId FROM offers o JOIN beliefs b ON b.id = o.beliefId
      WHERE o.groupId = ? AND instr(o.id, ':') = 0 AND o.messageId IS NOT NULL AND json_extract(b.messageIds, '$[0]') = ?
      ORDER BY o.rowid DESC LIMIT 1
    `).get(demoGroupId, takeMessageId);
    return row ? { offerId: String(row.id), messageId: String(row.messageId) } : undefined;
  }

  async function seed(): Promise<void> {
    const takes = new Map<string, string>();
    for (const step of openingScenario) {
      if ("resolve" in step) {
        await moveMarket({ kind: "event", marketId: step.resolve, resolve: step.result });
      } else if ("move" in step) {
        await moveMarket({ kind: "perp", symbol: step.move, deltaPct: step.deltaPct }, false);
      } else if ("take" in step) {
        takes.set(step.take, await say(memberById(step.member), step.text));
      } else {
        const card = cardOnTake(takes.get(step.on)!);
        if (!card) throw new Error(`The demo's ${step.on} take got no card`);
        await say(memberById(step.member), step.text, card.messageId);
      }
    }
    // Opening tab: an aged 9-day $40 gas IOU from dev to sam, plus sam splitting $84 for dinner 4 ways.
    const sam = memberById("sam");
    const dev = memberById("dev");
    tabStore.createExpense({
      scope: tabScope,
      eventId: `g${generation}-seed-gas-iou`,
      payerHandle: sam.handle,
      label: "gas",
      spec: { kind: "iou", totalCents: 4000n, debtorHandle: dev.handle },
      status: "open",
      now: Date.now() - 9 * day,
    });
    await say(sam, "split 84 with maya dev jo for dinner");
  }

  const account = memberById(demoAccount.id);

  function dashboard(): DashboardSummaryResponse {
    return buildDashboard({ ...source, storage, calls: members }, {
      handle: account.handle, chatHandles: [{ app, handle: account.handle }], displayName: account.name,
      walletAddress: demoAddress(account.id), signer: "active", paused: false,
      balanceMicros: balances().get(account.handle) ?? 0n, groupIds: [demoGroupId],
    }, "demo");
  }

  /** What Bluff said in reply to a message, one line each. */
  const repliesTo = (messageId: string) => log.filter((message) => message.senderId === "bluff" && message.replyTo === messageId)
    .map((message) => message.text);

  const heldNow = () => readOpenPositions({ db, members, catalog: catalog.forTime(demoNow()), now: demoNow(), execution }, demoGroupId)
    .filter((position) => position.handle === account.handle);

  /** A dollar amount as the chat types it: "20", "7.50". */
  const typed = (micros: bigint) => {
    const cents = micros / MICRO_PER_CENT;
    return cents % 100n === 0n ? String(cents / 100n) : `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
  };

  async function act({ offerId, side, amountMicros, dropLeg }: DemoAct) {
    const row = db.prepare("SELECT messageId FROM offers WHERE id = ? AND groupId = ? AND instr(id, ':') = 0").get(offerId, demoGroupId);
    if (!row || row.messageId === null) throw new DemoError(404, "no such card");
    if (side === "fade" && dropLeg) throw new DemoError(400, "a fade takes the whole card");
    const before = new Set(heldNow().map((position) => position.confirmationId));
    const words = side === "fade" ? `fade ${typed(amountMicros)}`
      : dropLeg ? `call ${typed(amountMicros)} without ${dropLeg}` : `call ${typed(amountMicros)}`;
    const messageId = await say(account, words, String(row.messageId));
    const message = repliesTo(messageId).join("\n");
    const related = new Set(storage.relatedOffers(offerId));
    const opened = heldNow().find((position) => !before.has(position.confirmationId) && related.has(position.offerId));
    if (!opened) throw new DemoError(409, message || "that didn't go in.");
    return { positionId: String(opened.confirmationId), message, summary: dashboard() };
  }

  async function fold(positionId: string) {
    const position = heldNow().find((candidate) => String(candidate.confirmationId) === positionId);
    if (!position) throw new DemoError(404, "no such position");
    const row = db.prepare("SELECT messageId FROM offers WHERE id = ?").get(position.cardOfferId);
    if (!row || row.messageId === null) throw new DemoError(404, "no such card");
    const messageId = await say(account, "fold", String(row.messageId));
    const message = repliesTo(messageId).join("\n");
    const closed = paperCloses(db, account.handle).find((candidate) => candidate.openConfirmationId === position.confirmationId);
    if (!closed) throw new DemoError(409, message || "that didn't fold.");
    return { realizedPnlMicros: closed.realizedPnlMicros, message, summary: dashboard() };
  }

  /** Public takes already brought in, by take ID, to the card Bluff offered (or none). */
  const imported = new Map<string, string | undefined>();

  async function importTake({ id, quote, authorName }: { id: string; quote: string; authorName: string }): Promise<string | undefined> {
    if (imported.has(id)) return imported.get(id);
    const name = authorName.trim().toLowerCase().slice(0, 24) || "guest";
    let guest = guests.get(name);
    if (!guest) {
      guest = { id: `guest-${guests.size + 1}`, handle: `+1555000${9001 + guests.size}`, name };
      guests.set(name, guest);
      members.see(demoGroupId, guest.handle, guest.name, demoNow());
    }
    const card = cardOnTake(await say(guest, quote));
    imported.set(id, card?.offerId);
    return card?.offerId;
  }

  return {
    seed, state, sendMessage, sendReaction, moveMarket, paySettlement, verifySettlement, board, source, dashboard, act, fold, importTake,
    async stop(): Promise<void> {
      await Promise.allSettled([loop.stop(), tracker.stop()]);
      db.close();
    },
  };
}

type World = ReturnType<typeof createWorld>;

/** The demo sandbox, seeded and ready. One action at a time: each waits for the one before it. */
export async function createDemoSandbox(): Promise<DemoSandbox> {
  let generation = 0;
  let world: World = createWorld(++generation);
  await world.seed();
  let queue: Promise<unknown> = Promise.resolve();

  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.catch(() => {});
    return run;
  }

  return {
    groupId: demoGroupId,
    state: () => world.state(),
    sendMessage: (memberId, text, replyTo) => serial(async () => {
      await world.sendMessage(memberId, text, replyTo);
      return world.state();
    }),
    sendReaction: (memberId, messageId, emoji) => serial(async () => {
      await world.sendReaction(memberId, messageId, emoji);
      return world.state();
    }),
    moveMarket: (action) => serial(async () => {
      await world.moveMarket(action);
      return world.state();
    }),
    paySettlement: (settlementId) => serial(async () => {
      await world.paySettlement(settlementId);
      return world.state();
    }),
    verifySettlement: (settlementId) => world.verifySettlement(settlementId),
    reset: () => serial(async () => {
      const old = world;
      world = createWorld(++generation);
      await old.stop();
      await world.seed();
      return world.state();
    }),
    receipt: (idOrHash) => buildReceipt(world.source, idOrHash),
    board: (memberId) => world.board(memberId),
    receiptCardData: (idOrHash) => buildReceiptCard(world.source, idOrHash),
    rivalryCardData: (offerId) => buildRivalryCard(world.source, offerId),
    boardCardData: () => buildBoardCard(world.source, demoGroupId) ?? {
      groupLabel, dateLabel: "", topCallers: [], allTalk: [],
    },
    dashboard: () => world.dashboard(),
    act: (input) => serial(() => world.act(input)),
    fold: (positionId) => serial(() => world.fold(positionId)),
    importTake: (take) => serial(() => world.importTake(take)),
    stop: () => serial(() => world.stop()),
  };
}


// --- Sessions --------------------------------------------------------------------------------------

/** A demo session ID: 16 random bytes, base64url. */
const sessionPattern = /^[A-Za-z0-9_-]{22}$/;

export interface DemoSessionPool {
  /** The session's sandbox; a fresh one under a new ID when the ID is missing, unknown or expired. */
  acquire(sessionId: string | undefined): Promise<{ sessionId: string; sandbox: DemoSandbox; created: boolean }>;
  /** The session's sandbox when it's live, without making one. */
  find(sessionId: string | undefined): DemoSandbox | undefined;
  /**
   * The showcase: one shared sandbox, seeded and never acted on, for a read with no session of its own (a shared
   * /g/demo-harbor-crew link, a crawler fetching a card). No visitor's chat is ever shown to anyone else.
   */
  showcase(): Promise<DemoSandbox>;
  stop(): Promise<void>;
}

/**
 * Sandboxes by session: each its own in-memory database. At most `maxSessions` live at once (the
 * least recently used goes first) and one idle for `ttlMs` is closed, so memory stays bounded. New
 * sandboxes are made one at a time, so a burst of new visitors can't seed dozens at once.
 */
export function createDemoSessionPool({
  maxSessions = 32, ttlMs = 30 * 60_000, create = createDemoSandbox, now = Date.now,
}: { maxSessions?: number; ttlMs?: number; create?: () => Promise<DemoSandbox>; now?: () => number } = {}): DemoSessionPool {
  /** Least recently used first: a use moves a session to the end. */
  const sessions = new Map<string, { sandbox: DemoSandbox; usedAt: number }>();
  let creating: Promise<unknown> = Promise.resolve();
  let shown: Promise<DemoSandbox> | undefined;
  let stopped = false;

  const close = (sessionId: string) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    sessions.delete(sessionId);
    // stop() waits for the sandbox's running action, then closes its database.
    void session.sandbox.stop().catch(() => quiet.warn("a demo sandbox didn't close cleanly"));
  };

  function sweep(): void {
    const cutoff = now() - ttlMs;
    for (const [sessionId, session] of sessions) if (session.usedAt <= cutoff) close(sessionId);
  }

  function find(sessionId: string | undefined): DemoSandbox | undefined {
    sweep();
    if (sessionId === undefined || !sessionPattern.test(sessionId)) return undefined;
    const session = sessions.get(sessionId);
    if (!session) return undefined;
    sessions.delete(sessionId);
    sessions.set(sessionId, { sandbox: session.sandbox, usedAt: now() });
    return session.sandbox;
  }

  return {
    find,
    async acquire(sessionId) {
      const found = find(sessionId);
      if (found) return { sessionId: sessionId!, sandbox: found, created: false };
      if (stopped) throw new Error("The demo is stopping");
      const made = creating.then(() => create());
      creating = made.catch(() => {});
      const sandbox = await made;
      if (stopped) {
        await sandbox.stop();
        throw new Error("The demo is stopping");
      }
      sweep();
      while (sessions.size >= maxSessions) close(sessions.keys().next().value!);
      const id = randomBytes(16).toString("base64url");
      sessions.set(id, { sandbox, usedAt: now() });
      return { sessionId: id, sandbox, created: true };
    },
    showcase() {
      if (stopped) return Promise.reject(new Error("The demo is stopping"));
      if (!shown) {
        const made = creating.then(() => create());
        creating = made.catch(() => {});
        // A failed seed is tried again on the next read.
        shown = made.catch((error: unknown) => {
          shown = undefined;
          throw error;
        });
      }
      return shown;
    },
    async stop() {
      stopped = true;
      const all = [...sessions.values()].map((session) => session.sandbox);
      sessions.clear();
      await creating;
      const kept = await shown?.catch(() => undefined);
      await Promise.allSettled([...all, ...kept ? [kept] : []].map((sandbox) => sandbox.stop()));
    },
  };
}
