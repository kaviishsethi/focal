// The Take Studio and the Live Arena: a take typed on the web (or pasted from X) goes through the same intake as a
// chat's (sources/intake.ts): the same reader, the same basket, the same payoff, a stamped receipt. Takes live in
// their own database. Private chat takes do not appear here. Members confirm calls in their group chat.
// POST /api/takes/:id/verify checks a proposed order against the guards.
//
// A link to a post on X (in `text` or `url`) is read through X's oEmbed (x-post.ts) and goes through the same intake.
//
// A take that reads as a broad investing belief ("AI infrastructure dominates the next 12 months") also gets a
// researched portfolio (portfolio/index.ts): its basket is the take's, and the take says its holdings, allocation and
// what was left out. POST /api/portfolio/build asks for one whatever the words, at an amount when given.
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { marksOf, partsOf, payoff, previewAmount } from "../basket/index.ts";
import type { Basket, Belief, EventMarket, MarketRelation, Payoff } from "../basket/index.ts";
import type { CatalogProvider } from "../bot/catalog.ts";
import type { ChatMembers } from "../bot/members.ts";
import { decodeBasket, encodeBasket } from "../bot/storage.ts";
import type { TakeCardData } from "../cards/index.ts";
import type { ReceiptService } from "../receipts/index.ts";
import {
  buildPortfolioFromBelief, formatPortfolioCard, isPortfolioPrompt, portfolioMinimum, sizePortfolio,
} from "../portfolio/index.ts";
import type { PortfolioLeftOut, PortfolioProposal } from "../portfolio/index.ts";
import type { BeliefClient } from "../reader/reader.ts";
import type { ChatWindow } from "../reader/types.ts";
import { TakeIntakeService } from "../sources/intake.ts";
import type { SourceKind, TakeEvaluation } from "../sources/types.ts";
import { cardLeg, payoffView, usd } from "./dashboard.ts";
import type { CardLeg, DashboardSummaryResponse, PayoffView } from "./dashboard.ts";
import { previewGuards } from "./guard-preview.ts";
import type { GuardInput, GuardVerificationResponse } from "./guard-preview.ts";
import { shortHash } from "./public-api.ts";
import { postUrl, readPost } from "./x-post.ts";

// The JSON contract, copied verbatim into web/src/public-api.ts: change both together.
export interface PublicTakeBelief {
  kind: "price" | "event";
  /** A price take's asset ("nvidia"), or an event take's claim. */
  subject: string;
  direction: "up" | "down" | null;
  stance: "yes" | "no" | null;
  horizon: string;
  confidence: "high" | "medium" | "low";
  /** The hedge as typed ("lowkey"), or null. */
  tell: string | null;
}

export interface PublicPortfolioHolding {
  /** The Phoenix or spot symbol, or the event's Jupiter market ID. */
  symbol: string;
  name: string;
  venueKind: "perp" | "event" | "spot";
  side: "long" | "short" | "yes" | "no";
  targetBps: number;
  allocationPct: number;
  /** One plain line on why it fits the belief. */
  rationale: string;
  /** Its leg on the take's basket; null for a spot holding. */
  leg: CardLeg | null;
}

/** A researched portfolio for a broad belief: the take's legs, payoff and least call are its basket's. */
export interface PublicPortfolio {
  id: string;
  name: string;
  thesis: string;
  summary: string;
  engine: "model" | "deterministic";
  holdings: PublicPortfolioHolding[];
  leftOut: PortfolioLeftOut[];
  coverage: string;
  shortfall: string | null;
  /** The chat card's text (formatPortfolioCard) at the take's preview amount. */
  cardText: string;
  asOf: number;
}

export interface PublicTakeResponse {
  id: string;
  source: SourceKind;
  quote: string;
  authorName: string;
  url: string | null;
  beliefs: PublicTakeBelief[];
  legs: CardLeg[];
  minCallUsd: number | null;
  previewUsd: number | null;
  payoff: PayoffView | null;
  receiptId: string | null;
  cardPngUrl: string;
  callersCount: number;
  fadersCount: number;
  createdAt: number;
  /** Why there's no basket (no take in the words, no market for it); absent with one. */
  noOfferReason?: string;
  /** One of Bluff's curated opening takes: its call and fade counts start from seeded demo numbers. */
  demo?: true;
  /** The researched portfolio, when the take reads as a broad investing belief or one was asked for. */
  portfolio?: PublicPortfolio;
}

export interface PublicTakesResponse {
  takes: PublicTakeResponse[];
}

export interface PublicTakeActResponse {
  takeId: string;
  positionId: string;
  /** What Bluff said in the demo chat. */
  message: string;
  summary: DashboardSummaryResponse;
}

const sourceKinds = ["imessage", "telegram", "web", "x"] as const;
/** A take's words, or a link to a post on X in `text` or `url` to read them from. */
export const takeBody = z.object({
  text: z.string().trim().min(3).max(280).optional(),
  source: z.enum(sourceKinds).optional(),
  authorName: z.string().trim().min(1).max(32).optional(),
  url: z.url({ protocol: /^https?$/ }).max(300).optional(),
}).strict().refine((body) => body.text !== undefined || (body.url !== undefined && postUrl(body.url) !== undefined));
export type TakeInput = z.infer<typeof takeBody>;
/** POST /api/portfolio/build: a belief, and the amount to preview it at (the least call when that's more). */
export const portfolioBody = z.object({
  belief: z.string().trim().min(3).max(280),
  amountUsd: z.number().optional(),
}).strict();
/** A take ready to read: its words in hand. */
type ReadyTake = TakeInput & { text: string };

/** Submissions taken per minute, across everyone: each one may be a model call and a receipt. */
const perMinute = 20;
/** Submitted takes kept; curated ones are always kept. */
const kept = 500;
/** Takes the arena lists. */
const listed = 50;

/**
 * The arena's opening takes, read and priced like any other on first use. Their call and fade counts start from these
 * seeded demo numbers (the response says `demo: true`), so the arena opens with sides taken; real ones add on top.
 */
const curatedTakes: readonly (Required<Pick<ReadyTake, "text" | "source" | "authorName">> & { callers: number; faders: number })[] = [
  { source: "x", authorName: "@jensenmaxi", text: "lol jensen's cooking again, i'm not selling nvda", callers: 14, faders: 6 },
  { source: "x", authorName: "@satsstacker", text: "btc hits 100k this month, easy", callers: 9, faders: 17 },
  { source: "web", authorName: "bear market barry", text: "btc dumping this week, i'm short", callers: 7, faders: 11 },
  { source: "web", authorName: "rate watcher", text: "fed cuts rates in december, lock it", callers: 22, faders: 8 },
  { source: "x", authorName: "@solmaxi", text: "sol mooning to 300", callers: 12, faders: 15 },
  { source: "web", authorName: "ipo skeptic", text: "openai ipo before 2027? no way", callers: 18, faders: 5 },
];
const seededCounts = new Map(curatedTakes.map(({ text, callers, faders }) => [text, { callers, faders }]));

export interface TakeStudioDeps {
  /** Its own database: the bot's guards its schema, so the arena keeps a file of its own. */
  db: DatabaseSync;
  /** The catalog to price with right now. */
  catalog: () => CatalogProvider;
  readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]>;
  readMarkets: (belief: Extract<Belief, { kind: "event" }>, candidates: readonly EventMarket[], now: number) => Promise<MarketRelation[]>;
  receipts?: Pick<ReceiptService, "stamp" | "get">;
  /** Names a take's author on its receipt page. */
  members?: Pick<ChatMembers, "see">;
  now?: () => number;
  /** Reads a post on X (x-post.ts); a test's stand-in for X's oEmbed. */
  fetch?: typeof fetch;
  logger?: Pick<Console, "warn">;
  /** Includes seeded takes and sandbox action counts in isolated tests. */
  includeSeeded?: boolean;
  /** The model a portfolio build reads with; without one, the deterministic theme engine builds it. */
  portfolioClient?: BeliefClient | null;
}

/** A refused submission: 429 when the studio is busy. */
export class TakeLimitError extends Error {}

export function createTakeStudio({
  db, catalog, readBeliefs, readMarkets, receipts, members, now = Date.now, fetch: fetchImpl = fetch, logger = console, includeSeeded = false,
  portfolioClient = null,
}: TakeStudioDeps) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS public_takes (
      id TEXT PRIMARY KEY, curated INTEGER NOT NULL, created_at INTEGER NOT NULL, body TEXT NOT NULL,
      callers INTEGER NOT NULL DEFAULT 0, faders INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS public_takes_newest ON public_takes (created_at);
  `);
  // The card's basket, for a preview of a call on it; older takes are read again for theirs on first use.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('public_takes') WHERE name = 'basket'").get()) {
    db.exec("ALTER TABLE public_takes ADD COLUMN basket TEXT");
  }
  const recent: number[] = [];

  function intake(input: ReadyTake, id: string, at: number): Promise<TakeEvaluation> {
    const source = input.source ?? "web";
    const service = new TakeIntakeService({ catalog: catalog(), readBeliefs, readMarkets, history: () => [], now });
    return service.evaluate(input.text, {
      source, externalId: id, url: input.url, groupId: `${source}:arena`, authorHandle: `${source}:${id}`,
      authorName: input.authorName ?? "anon", at,
    });
  }

  /**
   * The take's portfolio: built when asked ("always"), or when the words read as a broad belief ("auto"). An automatic
   * build that fails is warned and left out; an asked-for one throws.
   */
  async function portfolioFor(
    text: string, mode: "auto" | "always", at: number, origin: { groupId: string; memberId: string; messageId: string },
  ): Promise<PortfolioProposal | undefined> {
    const current = catalog().forTime(at);
    if (mode === "auto" && !isPortfolioPrompt(text, current)) return undefined;
    try {
      return await buildPortfolioFromBelief({ text, catalog: current, openai: portfolioClient, now: at, preferSpot: true, origin, logger });
    } catch (error) {
      if (mode === "always") throw error;
      logger.warn("take portfolio failed");
      return undefined;
    }
  }

  async function evaluate(
    input: ReadyTake, curated: boolean, ask: { portfolio: "auto" | "always"; amountMicros?: bigint } = { portfolio: "auto" },
  ): Promise<PublicTakeResponse> {
    const id = randomBytes(8).toString("base64url");
    const at = now();
    const source = input.source ?? "web";
    const authorName = input.authorName ?? "anon";
    const groupId = `${source}:arena`;
    const authorHandle = `${source}:${id}`;
    const evaluation = await intake(input, id, at);
    const portfolio = await portfolioFor(input.text, ask.portfolio, at, { groupId, memberId: authorHandle, messageId: id });
    members?.see(groupId, authorHandle, authorName, at);
    // A portfolio's basket is the take's; with no belief read from the words, its holdings' beliefs are the take's.
    const portfolioBasket = portfolio?.basket ?? undefined;
    const beliefs = evaluation.beliefs.length || !portfolioBasket ? evaluation.beliefs : partsOf(portfolioBasket).map(({ belief }) => belief);
    for (const belief of beliefs) {
      void receipts?.stamp(belief).catch(() => logger.warn("take receipt failed"));
    }
    const primary = (portfolioBasket ? undefined : evaluation.offer?.beliefs[0]) ?? beliefs[0];
    const receipt = primary && receipts?.get(primary.id);
    const offer = portfolio && portfolioBasket
      ? { basket: portfolioBasket, ...portfolioPreview(portfolio, ask.amountMicros, at) }
      : evaluation.offer;
    const take: PublicTakeResponse = {
      id, source, quote: input.text, authorName, url: input.url ?? null,
      beliefs: beliefs.map((belief) => ({
        kind: belief.kind,
        subject: belief.kind === "price" ? (belief.subject ?? belief.ticker ?? "") : belief.claim,
        direction: belief.kind === "price" ? belief.direction : null,
        stance: belief.kind === "event" ? belief.stance : null,
        horizon: belief.horizon, confidence: belief.confidence, tell: belief.tell,
      })),
      legs: offer?.basket.legs.map(cardLeg) ?? [],
      minCallUsd: offer ? usd(offer.minimumMicros) : null,
      previewUsd: offer ? usd(offer.previewMicros) : null,
      payoff: offer ? payoffView(offer.payoff) : null,
      receiptId: receipt ? shortHash(receipt) : null,
      cardPngUrl: `/api/takes/${id}/card.png`,
      callersCount: 0, fadersCount: 0, createdAt: at,
      ...evaluation.reason && !portfolioBasket && { noOfferReason: evaluation.reason },
      ...portfolio && { portfolio: publicPortfolio(portfolio, offer?.previewMicros ?? 0n, marksOf(catalog().forTime(at))) },
    };
    db.prepare("INSERT INTO public_takes (id, curated, created_at, body, basket) VALUES (?, ?, ?, ?, ?)")
      .run(id, curated ? 1 : 0, at, JSON.stringify(take), offer ? encodeBasket(offer.basket) : null);
    if (!curated) {
      db.prepare(`DELETE FROM public_takes WHERE curated = 0 AND id NOT IN (
        SELECT id FROM public_takes WHERE curated = 0 ORDER BY created_at DESC LIMIT ?)`).run(kept);
    }
    return take;
  }

  /**
   * A portfolio with a basket: its least call, the amount its payoff is shown at (`amountMicros` when that's at least
   * the least call, else the card's preview amount), and that payoff.
   */
  function portfolioPreview(
    proposal: PortfolioProposal, amountMicros: bigint | undefined, at: number,
  ): { minimumMicros: bigint; previewMicros: bigint; payoff: Payoff } {
    const minimumMicros = portfolioMinimum(proposal)!;
    const previewMicros = amountMicros !== undefined && amountMicros >= minimumMicros ? amountMicros : previewAmount(minimumMicros);
    const sized = sizePortfolio(proposal, previewMicros).basket;
    if (sized?.kind !== "sized") throw new RangeError("A preview is at or above the portfolio's minimum");
    return { minimumMicros, previewMicros, payoff: payoff(sized.basket, marksOf(catalog().forTime(at))) };
  }

  /** A submission past the per-minute limit throws TakeLimitError; otherwise it's counted. */
  function admit(): void {
    const at = now();
    while (recent.length && recent[0]! <= at - 60_000) recent.shift();
    if (recent.length >= perMinute) throw new TakeLimitError("too many takes right now. try again in a minute.");
    recent.push(at);
  }

  let seeded: Promise<void> | undefined;
  /** The curated takes, read and priced once per database. */
  function seed(): Promise<void> {
    seeded ??= (async () => {
      if (db.prepare("SELECT 1 FROM public_takes WHERE curated = 1 LIMIT 1").get()) return;
      for (const { text, source, authorName } of curatedTakes) await evaluate({ text, source, authorName }, true);
    })().catch((error: unknown) => {
      seeded = undefined;
      throw error;
    });
    return seeded;
  }

  function read(row: Record<string, unknown>): PublicTakeResponse {
    const take = JSON.parse(String(row.body)) as PublicTakeResponse;
    if (!includeSeeded) return { ...take, callersCount: 0, fadersCount: 0 };
    const seeded = row.curated === 1 ? seededCounts.get(take.quote) : undefined;
    return {
      ...take, callersCount: Number(row.callers) + (seeded?.callers ?? 0), fadersCount: Number(row.faders) + (seeded?.faders ?? 0),
      ...seeded && { demo: true },
    };
  }

  function get(id: string): PublicTakeResponse | undefined {
    const row = db.prepare("SELECT body, curated, callers, faders FROM public_takes WHERE id = ? AND (curated = 0 OR ?)").get(id, Number(includeSeeded));
    return row ? read(row) : undefined;
  }

  /** The take's card basket: as stored, or (a take kept before baskets were) read again and kept. */
  async function basketOf(take: PublicTakeResponse): Promise<Basket | undefined> {
    if (take.legs.length === 0) return undefined;
    const row = db.prepare("SELECT basket FROM public_takes WHERE id = ?").get(take.id);
    if (typeof row?.basket === "string") return decodeBasket(row.basket);
    const { offer } = await intake({ text: take.quote, source: take.source, authorName: take.authorName }, take.id, take.createdAt);
    if (offer) db.prepare("UPDATE public_takes SET basket = ? WHERE id = ?").run(encodeBasket(offer.basket), take.id);
    return offer?.basket;
  }

  /** The words to read: a post on X read for them when a link is all there is. Throws PostReadError. */
  async function words(input: TakeInput): Promise<ReadyTake> {
    const textLink = input.text === undefined ? undefined : postUrl(input.text);
    const link = textLink ?? (input.url === undefined ? undefined : postUrl(input.url));
    if (input.text !== undefined && textLink === undefined) {
      // Words given with a post's link (the extension reads the post itself): no fetch, the link names the author.
      return link === undefined ? { ...input, text: input.text } : {
        ...input, text: input.text, source: input.source ?? "x", url: link,
        authorName: input.authorName ?? `@${new URL(link).pathname.split("/")[1]}`,
      };
    }
    const post = await readPost(link!, fetchImpl);
    return { text: post.text, source: "x", authorName: post.handle, url: post.url };
  }

  return {
    /**
     * Reads and prices a take, stamps its receipt and keeps it. Throws TakeLimitError past the per-minute limit, and
     * PostReadError when a post on X can't be read.
     */
    async submit(input: TakeInput): Promise<PublicTakeResponse> {
      admit();
      const ready = await words(input);
      // The curated takes go in first, so a submission is always newer than them.
      if (includeSeeded) await seed();
      return evaluate(ready, false);
    },

    /**
     * A researched portfolio for a belief, whatever its words, kept as a take: its basket priced at `amountMicros` (the
     * least call when that's more), its holdings, allocation and what was left out. Throws TakeLimitError past the
     * per-minute limit.
     */
    async buildPortfolio(input: { belief: string; amountMicros?: bigint }): Promise<PublicTakeResponse> {
      admit();
      if (includeSeeded) await seed();
      return evaluate({ text: input.belief, source: "web" }, false, { portfolio: "always", amountMicros: input.amountMicros });
    },

    /** The arena: the newest takes, curated and submitted. */
    async list(): Promise<PublicTakesResponse> {
      if (includeSeeded) await seed();
      const rows = db.prepare("SELECT body, curated, callers, faders FROM public_takes WHERE curated = 0 OR ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
        .all(Number(includeSeeded), listed);
      return { takes: rows.map(read) };
    },

    get,

    /**
     * What a call or fade on the take would put where, checked against the guards; undefined when the take has no
     * basket. Throws GuardPlanError when there's no plan to check (no other side, no leg to drop).
     */
    async verify(take: PublicTakeResponse, input: GuardInput): Promise<GuardVerificationResponse | undefined> {
      const basket = await basketOf(take);
      if (!basket) return undefined;
      const at = now();
      return previewGuards(basket, input, catalog().forTime(at), at);
    },

    /** Counts a call or fade someone made on the take. */
    count(id: string, side: "call" | "fade"): void {
      db.prepare(`UPDATE public_takes SET ${side === "call" ? "callers = callers + 1" : "faders = faders + 1"} WHERE id = ?`).run(id);
    },

    /** The take's share card. */
    cardData(id: string): TakeCardData | undefined {
      const take = get(id);
      if (!take) return undefined;
      const receipt = take.receiptId === null ? undefined : receipts?.get(take.receiptId);
      return {
        quote: take.quote, authorName: take.authorName, source: take.source,
        legs: take.legs.map(({ label }) => label),
        minCallLabel: take.minCallUsd === null ? null : `min $${take.minCallUsd.toFixed(2).replace(/\.00$/, "")}`,
        previewLabel: take.previewUsd === null ? null : `$${take.previewUsd.toFixed(0)}`,
        scenarios: take.payoff?.scenarios.map(({ label, pnlUsd }) => ({
          label, pnlLabel: `${pnlUsd > 0 ? "+" : pnlUsd < 0 ? "-" : ""}$${Math.abs(pnlUsd).toFixed(2)}`,
        })) ?? [],
        noOfferLine: take.noOfferReason === undefined ? null : noOfferLine(take.noOfferReason),
        callersCount: take.callersCount, fadersCount: take.fadersCount,
        receiptHash: receipt ? `${receipt.commitmentHash.slice(0, 6)}...${receipt.commitmentHash.slice(-4)}` : null,
        onChainSignature: receipt?.status === "stamped" ? receipt.signature : null,
      };
    },
  };
}

export type TakeStudio = ReturnType<typeof createTakeStudio>;

/** A portfolio as the API says it: plain numbers, each holding's leg as a card shows it, and the chat card's text. */
export function publicPortfolio(proposal: PortfolioProposal, previewMicros: bigint, marks: ReadonlyMap<string, bigint>): PublicPortfolio {
  return {
    id: proposal.id, name: proposal.name, thesis: proposal.thesis, summary: proposal.summary, engine: proposal.engine,
    holdings: proposal.holdings.map(({ symbol, name, venueKind, side, targetBps, rationale, leg }) => ({
      symbol, name, venueKind, side, targetBps, allocationPct: targetBps / 100, rationale, leg: leg ? cardLeg(leg) : null,
    })),
    leftOut: proposal.leftOut, coverage: proposal.coverage, shortfall: proposal.shortfall ?? null,
    cardText: formatPortfolioCard(proposal, previewMicros, marks), asOf: proposal.asOf,
  };
}

/** Why a take has no basket, as the card says it. */
export function noOfferLine(reason: string): string {
  if (reason === "no_take") return "no take in there. just vibes.";
  if (reason === "unknown_subject" || reason === "no_market" || reason === "no_price") return "nothing to back this one with yet.";
  return "no basket for this one right now.";
}
