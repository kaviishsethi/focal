// The /demo sandbox: a four-friend group chat ("harbor crew") wired to Bluff's real chat loop,
// executor, tracker, social game, receipts, loser pays and split flow, on its own in-memory SQLite
// database, so a click on the demo page never touches data/bluff.sqlite. Nothing here decides a price,
// a size, a card or a settlement: the sandbox only stands in for the chat app (DemoTransport), the
// venues (DemoCatalog: marks and books a viewer can move) and the model (a deterministic reader for
// the demo's phrasings, so /demo works with no OPENAI_API_KEY).
//
// Everything runs instantly: the loop's lull, typing and delays are off (`instant`), the tracker
// ignores quiet hours, and each action waits for everything it set off before answering. The
// tracker's clock is the sandbox's own (demoNow), moved forward on a perp move so the once-a-day
// update rule and a loser-pays deadline can be watched in one sitting.
//
// Each viewer gets their own sandbox (createDemoSessionPool), keyed by a random session ID in a
// cookie, so two judges clicking at once never see or reset each other's chat.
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
import { PaperExecutor } from "../bot/executor.ts";
import { readOpenPositions } from "../bot/group-state.ts";
import { createChatLoop } from "../bot/loop.ts";
import type { ChatLoop } from "../bot/loop.ts";
import { ChatMembers } from "../bot/members.ts";
import { createSplitHandler } from "../bot/split-chat.ts";
import type { SplitReads } from "../bot/split-chat.ts";
import { BotStorage } from "../bot/storage.ts";
import type { ChatTransport, InboundMessage, InboundReaction, SendOptions } from "../bot/transport.ts";
import { ExecutionStorage } from "../execution/storage.ts";
import { LoserPaysStorage, loserPaysConfig } from "../loser-pays/index.ts";
import type { BoardCardData, ReceiptCardData, RivalryCardData } from "../cards/index.ts";
import { createReceiptService } from "../receipts/index.ts";
import { readMarkets as modelReadMarkets } from "../reader/markets.ts";
import { readBeliefs as modelReadBeliefs, toBeliefs } from "../reader/reader.ts";
import type { ChatWindow, ModelBelief } from "../reader/types.ts";
import { SocialStorage } from "../social/index.ts";
import { readSplitIntent, SplitStorage, toIntent } from "../split/index.ts";
import type { IntentReading, ModelIntent } from "../split/index.ts";
import { createTracker } from "../tracking/tracker.ts";
import type { Tracker, TrackerQuotes } from "../tracking/tracker.ts";
import { eventValue } from "../tracking/value.ts";
import type { MarketState } from "../tracking/value.ts";
import { ChatIdentities } from "../wallets/identities.ts";
import { WalletStorage } from "../wallets/storage.ts";
import {
  buildBoard, buildBoardCard, buildReceipt, buildReceiptCard, buildRivalryCard, demoGroupId, DemoError, shortHash,
} from "./public-api.ts";
import type {
  DemoMarketMove, DemoMessage, DemoStateResponse, GroupSource, PublicBoardResponse, PublicReceiptResponse,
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

/** The opening exchange: Sam's NVDA card stays open to call, fade and fold; dev's hedged ETH take goes uncalled (all talk). */
const openingLines = [
  { member: "sam", text: "lol jensen's cooking again, i'm not selling" },
  { member: "dev", text: "lowkey think eth rips this month" },
] as const;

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

// Lot sizes and ticks as Phoenix lists comparable markets (test/fixtures/phoenix-markets.json), each lot
// small enough that a hedged $2.50 take still sizes.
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
  /** The neutral claim the reader gives a take on this market, and its topics. */
  claim: string;
  topics: readonly string[];
  /** A take names this market when it matches. */
  pattern: RegExp;
}

const eventSeeds: readonly EventSeed[] = [
  {
    marketId: "jup-fed-dec", category: "economics", eventTitle: "Fed cuts rates in December", title: "25 bps decrease", yesCents: 62,
    closesAt: "2026-12-16T19:00:00Z", rules: "Resolves yes if the FOMC lowers the federal funds target range by 25 bps at its December 2026 meeting.",
    claim: "the fed cuts rates in december", topics: ["fed", "rate cut"],
    pattern: /\bfed\b[^.]*\bcuts?\b|\brate cuts?\b|\bcuts? rates\b|\b25 ?bps\b/,
  },
  {
    marketId: "jup-btc-100k", category: "crypto", eventTitle: "Will Bitcoin hit $100,000 in December?", title: "BTC hits $100k by Dec 31", yesCents: 54,
    closesAt: "2026-12-31T23:59:00Z", rules: "Resolves yes if any Coinbase BTC-USD 1-minute candle trades at or above $100,000 before Dec 31, 2026 11:59 PM ET.",
    claim: "bitcoin hits $100,000 in december", topics: ["bitcoin", "100k"],
    pattern: /\b(?:btc|bitcoin)\b[^.]*(?:\b100k\b|\$?100,000)|(?:\b100k\b|\$?100,000)[^.]*\b(?:btc|bitcoin)\b/,
  },
  {
    marketId: "jup-openai-ipo", category: "tech", eventTitle: "Will OpenAI IPO before 2027?", title: "OpenAI IPO before 2027", yesCents: 22,
    closesAt: "2026-12-31T23:59:00Z", rules: "Resolves yes if OpenAI's shares begin trading on a public exchange before Jan 1, 2027.",
    claim: "openai goes public before 2027", topics: ["openai", "ipo"],
    pattern: /\bopenai\b[^.]*\b(?:ipo|goes public|go public)\b|\bipo\b[^.]*\bopenai\b/,
  },
  {
    marketId: "jup-sol-300", category: "crypto", eventTitle: "Will Solana hit $300 in December?", title: "SOL hits $300 by Dec 31", yesCents: 31,
    closesAt: "2026-12-31T23:59:00Z", rules: "Resolves yes if any Coinbase SOL-USD 1-minute candle trades at or above $300 before Dec 31, 2026 11:59 PM ET.",
    claim: "solana hits $300 in december", topics: ["solana", "300"],
    pattern: /\b(?:sol|solana)\b[^.]*\$?\b300\b/,
  },
];

const claimMarkets = new Map(eventSeeds.map((seed) => [seed.claim, seed.marketId]));

/** Phoenix and Jupiter as the demo has them: marks and books a viewer can move or resolve, always fresh. */
class DemoCatalog implements CatalogProvider {
  readonly instruments: readonly Instrument[] = perpSeeds.map(({ symbol, name, assetClass }) => ({ symbol, name, assetClass }));
  readonly marks = new Map(perpSeeds.map((seed) => [seed.symbol, seed.markMicros]));
  readonly yesCents = new Map(eventSeeds.map((seed) => [seed.marketId, seed.yesCents]));
  readonly resolved = new Map<string, "yes" | "no">();
  private readonly closesAt: Map<string, number>;

  constructor(now: number) {
    // A demo run after the seeds' dates still has a month of open markets.
    this.closesAt = new Map(eventSeeds.map((seed) => {
      const fixed = Date.parse(seed.closesAt);
      return [seed.marketId, fixed > now + 3 * day ? fixed : now + 29 * day];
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
    return (member, history, at) => decideOffer(belief, member, history, this.forTime(at), at, relations);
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
const strong = ["cooking", "mooning", "not selling", "send it", "rips", "pumps", "tanking", "no way", "lock", "guaranteed", "easy"];
const unsure = ["idk", "could be wrong", "maybe", "might", "not sure"];
const tells = ["not financial advice", "could be wrong", "lowkey", "low key", "nfa", "idk", "maybe", "probably", "kinda"];
const noWords = ["no way", "won't", "wont", "not", "never", "doubt", "isn't", "aren't", "no chance"];
/** A wager line ("if btc is above 100k friday, maya buys dinner $120") is a bet, not a take. */
const wagerLine = /\bif\b.*\b(?:buys?|pays?)\b|\bloser\s+(?:buys?|pays?)\b/;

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

/** Whether a message is a command or a bet, which the loop never sends to a reader. */
function isCommand(text: string): boolean {
  return Boolean(parseCall(text) || parseCallOption(text) || parseFade(text) || parseFold(text) || parseSocialCommand(text)
    || parseCallMe(text) || wagerLine.test(plain(text)));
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
  const event = eventSeeds.find((seed) => seed.pattern.test(text));
  if (event) {
    return {
      ...base, kind: "event", claim: event.claim, topics: [...event.topics],
      stance: says(text, noWords) ? "no" : "yes",
      confidence: says(text, unsure) ? "low" : says(text, strong) ? "high" : "medium",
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
    confidence: says(text, unsure) ? "low" : says(text, strong) ? "high" : "medium",
  };
}

const noIntent: ModelIntent = {
  kind: "none", messageIds: [], total: null, count: null, memberIds: [], names: [], removeMemberIds: [], claims: [],
  tipPercent: null, tipAmount: null, closeSeats: false,
};

/** The demo's reading of a split: a start ("dinner was $184, split 4"), a tip ("add 20%") or "it was just us". */
function readIntent(window: ChatWindow, open: boolean): ModelIntent {
  const newest = window.messages.at(-1);
  if (!newest) return noIntent;
  const text = plain(newest.text);
  const messageIds = [newest.messageId];
  if (open) {
    const tip = /\b(?:add|tip)\s+(\d{1,2})\s*(?:%|percent)/.exec(text);
    if (tip) return { ...noIntent, kind: "tip", messageIds, tipPercent: tip[1]! };
    if (/\b(?:just us|only us|that's everyone|thats everyone|nobody else|no one else)\b/.test(text)) {
      return { ...noIntent, kind: "correction", messageIds, closeSeats: true };
    }
  }
  if (!/\b(?:split|splitting|owe|venmo me|pay me)\b/.test(text)) return noIntent;
  const total = /\$\s?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?/.exec(newest.text)?.[0] ?? null;
  const count = /\bsplit\s+(?:it\s+)?(\d{1,2}|two|three|four|five|six)\b|\b(\d{1,2}|two|three|four|five|six)\s+ways\b/.exec(text);
  const said = count?.[1] ?? count?.[2] ?? null;
  if (total === null && said === null) return noIntent;
  return { ...noIntent, kind: "start", messageIds, total, count: said };
}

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
    this.log.push({ id, senderId: "bluff", senderName: "bluff", text, at, replyTo: options.replyTo, reactions: [] });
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

  async download(): Promise<Uint8Array> {
    throw new Error("The demo has no media");
  }
}

// --- The sandbox -----------------------------------------------------------------------------------

export interface DemoSandbox {
  readonly groupId: string;
  state(): DemoStateResponse;
  sendMessage(memberId: string, text: string, replyTo?: string): Promise<DemoStateResponse>;
  sendReaction(memberId: string, messageId: string, emoji: string): Promise<DemoStateResponse>;
  moveMarket(action: DemoMarketMove): Promise<DemoStateResponse>;
  reset(): Promise<DemoStateResponse>;
  receipt(idOrHash: string): Promise<PublicReceiptResponse | undefined>;
  board(): PublicBoardResponse;
  receiptCardData(idOrHash: string): ReceiptCardData | undefined;
  rivalryCardData(offerId: string): RivalryCardData | undefined;
  boardCardData(): BoardCardData;
  stop(): Promise<void>;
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
  const demoNow = () => Date.now() + offsetMs;
  const log: LoggedMessage[] = [];
  let sequence = 0;
  const nextId = (kind: "m" | "b") => `g${generation}-${kind}${++sequence}`;

  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets);
  const identities = new ChatIdentities(db);
  const splitStorage = new SplitStorage(db);
  const social = new SocialStorage(db);
  const loserPays = new LoserPaysStorage(db);
  const execution = new ExecutionStorage(db);
  const receipts = createReceiptService({ db, env: {}, logger: quiet });
  const catalog = new DemoCatalog(startedAt);
  const executor = new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps });

  // With an OpenAI key, a message the demo's reader doesn't know still gets a real read; without one it's chatter.
  const client = process.env.OPENAI_API_KEY ? new OpenAI({ logLevel: "off", maxRetries: 0 }) : undefined;

  async function readBeliefs(window: ChatWindow, now: number): Promise<Belief[]> {
    const output = window.messages.flatMap((message) => readMessage(message) ?? []);
    const { beliefs } = toBeliefs({ beliefs: output }, window);
    const newest = window.messages.at(-1);
    if (!client || !newest || isCommand(newest.text) || beliefs.some((belief) => belief.messageIds[0] === newest.messageId)) return beliefs;
    const read = await modelReadBeliefs({ groupId: window.groupId, messages: [newest] }, now, { client }).catch(() => []);
    return [...beliefs, ...read];
  }

  async function readMarkets(belief: EventBelief, candidates: readonly EventMarket[], now: number): Promise<MarketRelation[]> {
    const target = claimMarkets.get(belief.claim);
    if (target !== undefined && candidates.some((market) => market.marketId === target)) {
      return candidates.map((market) => ({ marketId: market.marketId, relation: market.marketId === target ? "yes_if_true" : "unrelated" }));
    }
    if (!client) return [];
    return (await modelReadMarkets(belief, candidates, now, { client }).catch(() => undefined))?.relations ?? [];
  }

  const reads: SplitReads = {
    async intent(window, split, names): Promise<IntentReading> {
      const read = readIntent(window, split !== undefined);
      if (read.kind === "none" && client) {
        return readSplitIntent(window, split, names, { client }).catch(() => ({ intent: { kind: "none" as const }, usage: null }));
      }
      return { ...toIntent({ intent: read }, window, split, names), usage: null };
    },
    async receipt() {
      throw new Error("The demo reads no receipt photos");
    },
  };

  const transport = new DemoTransport(log, () => nextId("b"));
  const splits = createSplitHandler({ splits: splitStorage, messages: storage, reads, logger: quiet });
  const loop: ChatLoop = createChatLoop({
    transport, storage, members, identities, wallets, executor, splits, catalog, readBeliefs, readMarkets, logger: quiet,
    random: () => 0, receipts, social, loserPays, execution, publicUrl: "", instant: true,
  });
  const tracker: Tracker = createTracker({
    db, members, quotes: catalog.quotes(), posters: (chatApp) => (chatApp === app ? loop : undefined), logger: quiet,
    social, loserPays, splits: splitStorage, ignoreQuietHours: true, now: demoNow,
  });

  for (const member of demoMembers) {
    wallets.saveMember({
      handle: member.handle, privyUserId: `demo:${member.id}`, walletId: `demo-wallet-${member.id}`, address: demoAddress(member.id),
    }, startedAt);
    wallets.setSigner(member.handle, "active", startedAt);
    members.see(demoGroupId, member.handle, member.name, startedAt);
    members.setName(member.handle, member.name, startedAt);
  }

  const source: GroupSource = {
    db, members, catalog, execution, social, receipts, loserPays, identities, now: demoNow,
    markets: () => catalog.resolvedStates(), groupLabel: () => groupLabel, paperOnly: true,
  };

  /** Each member's cash: $250, less what went into baskets and shares, plus what folds and shares paid back and what resolved. */
  function balances(): Map<string, bigint> {
    const cash = new Map<string, bigint>(demoMembers.map((member) => [member.handle, startingBalanceMicros]));
    const add = (handle: string, micros: bigint) => {
      if (cash.has(handle)) cash.set(handle, cash.get(handle)! + micros);
    };
    const payer = db.prepare("SELECT splitId FROM payment_requests WHERE reference = ?");
    for (const row of db.prepare("SELECT kind, handle, ref, amount_micros FROM paper_executions").all()) {
      const amount = BigInt(row.amount_micros as number | bigint);
      add(String(row.handle), -amount);
      if (row.kind !== "share") continue;
      const request = payer.get(String(row.ref).split("#", 1)[0]!);
      const split = request ? splitStorage.get(String(request.splitId)) : undefined;
      if (split) add(split.split.payerId, amount);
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

  async function sendMessage(memberId: string, text: string, replyTo?: string): Promise<void> {
    const member = memberById(memberId);
    if (replyTo !== undefined && !log.some((message) => message.id === replyTo)) throw new DemoError(404, "no such message");
    const at = await nextAt();
    const messageId = nextId("m");
    log.push({ id: messageId, senderId: member.id, senderName: member.name, text, at, replyTo, reactions: [] });
    const toBluff = replyTo !== undefined && log.find((message) => message.id === replyTo)?.senderId === "bluff";
    const mention = /(?<![\p{L}\p{N}])@?bluff(?![\p{L}\p{N}])/iu;
    const event: InboundMessage = {
      kind: "message", eventId: `${messageId}:event`, groupId: demoGroupId, messageId, handle: member.handle, fallbackName: member.name,
      text, media: [], original: true, at, replyTo, directed: toBluff || mention.test(text),
      directedText: text.replace(mention, "").trim(),
    };
    await loop.receive(event);
    await loop.flush();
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

  /**
   * How far a perp move moves the tracker's clock: a day and a minute, so the next move is due an
   * update, or just past the deadline of a locked bet on this asset, so it's decided now. Never past
   * the window after any locked bet's deadline in which its price can still be read.
   */
  function advanceFor(symbol: string): number {
    const now = demoNow();
    const fixed = loserPays.activeWagers().flatMap((wager) => {
      const { condition } = wager;
      const judgedAtDeadline = condition.kind === "offer_card"
        || (condition.kind === "price_target" && (condition.test === "above" || condition.test === "below"));
      return judgedAtDeadline && wager.deadline >= now ? [{ symbol: condition.symbol, deadline: wager.deadline }] : [];
    });
    const onThis = fixed.filter((wager) => wager.symbol === symbol).map((wager) => wager.deadline);
    let target = onThis.length ? Math.min(...onThis) + 60_000 : now + day + 60_000;
    for (const { deadline } of fixed) {
      if (deadline < target && target > deadline + loserPaysConfig.lateMs) target = deadline + 60_000;
    }
    return Math.max(0, target - now);
  }

  async function moveMarket(action: DemoMarketMove): Promise<void> {
    if (action.kind === "perp") {
      const symbol = action.symbol.toUpperCase();
      const mark = catalog.marks.get(symbol);
      if (mark === undefined) throw new DemoError(404, "no such market");
      const moved = (mark * BigInt(Math.round((100 + action.deltaPct) * 100))) / 10_000n;
      if (moved <= 0n) throw new DemoError(400, "that move goes below zero");
      catalog.marks.set(symbol, moved);
      offsetMs += advanceFor(symbol);
    } else {
      if (!catalog.yesCents.has(action.marketId)) throw new DemoError(404, "no such market");
      if (catalog.resolved.has(action.marketId)) throw new DemoError(409, "that market already resolved");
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

  function messages(): DemoMessage[] {
    const links = receiptLinks();
    return log.slice(-shownMessages).map((message) => {
      const card = message.senderId === "bluff" ? storage.card(demoGroupId, message.id) : undefined;
      const receiptUrl = links.get(message.id);
      return {
        id: message.id, senderId: message.senderId, senderName: message.senderName, text: message.text, at: message.at,
        ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
        reactions: message.reactions.map((reaction) => ({ ...reaction })),
        ...(card ? { isCard: true, offerId: card.offerId } : {}),
        ...(receiptUrl === undefined ? {} : { receiptUrl }),
      };
    });
  }

  function board(): PublicBoardResponse {
    // The demo group is known from its first read; before that (mid-seed) it's an empty board.
    return buildBoard(source, demoGroupId) ?? {
      groupId: demoGroupId, groupLabel, updatedAt: demoNow(), cardPngUrl: `/api/groups/${demoGroupId}/card.png`,
      leaderboard: [], allTalk: [], rivalries: [], wagers: [], receipts: [],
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
    };
  }

  async function seed(): Promise<void> {
    for (const line of openingLines) await sendMessage(line.member, line.text);
  }

  return {
    seed, state, sendMessage, sendReaction, moveMarket, board, source,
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
    reset: () => serial(async () => {
      const old = world;
      world = createWorld(++generation);
      await old.stop();
      await world.seed();
      return world.state();
    }),
    receipt: (idOrHash) => buildReceipt(world.source, idOrHash),
    board: () => world.board(),
    receiptCardData: (idOrHash) => buildReceiptCard(world.source, idOrHash),
    rivalryCardData: (offerId) => buildRivalryCard(world.source, offerId),
    boardCardData: () => buildBoardCard(world.source, demoGroupId) ?? {
      groupLabel, dateLabel: "", topCallers: [], allTalk: [],
    },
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
  /** The most recently used live sandbox, for a read of the demo board with no session. */
  latest(): DemoSandbox | undefined;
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
    latest() {
      sweep();
      return [...sessions.values()].at(-1)?.sandbox;
    },
    async stop() {
      stopped = true;
      const all = [...sessions.values()];
      sessions.clear();
      await creating;
      await Promise.allSettled(all.map((session) => session.sandbox.stop()));
    },
  };
}
