// The Take Studio and the Live Arena: a take typed on the web (or pasted from X) goes through the same intake as a
// chat's (sources/intake.ts): the same reader, the same basket, the same payoff, a stamped receipt. Takes live in
// their own table, in their own database file, and only takes submitted here (and Bluff's curated ones) are ever in
// it: nothing from a group chat is ever read into the arena.
//
// A take here is a card nobody can put real money on from the web: Bluff is a chat account, and a live call belongs
// in a group chat, where it's confirmed and tracked. A visitor calls or fades it in their own /demo session instead
// (POST /api/takes/:id/act), where it lands as a position on their demo /dashboard, or previews what a call would put
// where and whether the guards would sign it (POST /api/takes/:id/verify, guard-preview.ts).
//
// A link to a post on X (in `text` or `url`) is read through X's oEmbed (x-post.ts) and goes through the same intake.
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Basket, Belief, EventMarket, MarketRelation } from "../basket/index.ts";
import type { CatalogProvider } from "../bot/catalog.ts";
import type { ChatMembers } from "../bot/members.ts";
import { decodeBasket, encodeBasket } from "../bot/storage.ts";
import type { TakeCardData } from "../cards/index.ts";
import type { ReceiptService } from "../receipts/index.ts";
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
  /** The catalog to price with right now: the live one while it's fresh, else the demo's. */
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
}

/** A refused submission: 429 when the studio is busy. */
export class TakeLimitError extends Error {}

export function createTakeStudio({
  db, catalog, readBeliefs, readMarkets, receipts, members, now = Date.now, fetch: fetchImpl = fetch, logger = console,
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

  async function evaluate(input: ReadyTake, curated: boolean): Promise<PublicTakeResponse> {
    const id = randomBytes(8).toString("base64url");
    const at = now();
    const source = input.source ?? "web";
    const authorName = input.authorName ?? "anon";
    const groupId = `${source}:arena`;
    const authorHandle = `${source}:${id}`;
    const evaluation = await intake(input, id, at);
    members?.see(groupId, authorHandle, authorName, at);
    for (const belief of evaluation.beliefs) {
      void receipts?.stamp(belief).catch(() => logger.warn("take receipt failed"));
    }
    const primary = evaluation.offer?.beliefs[0] ?? evaluation.beliefs[0];
    const receipt = primary && receipts?.get(primary.id);
    const { offer } = evaluation;
    const take: PublicTakeResponse = {
      id, source, quote: input.text, authorName, url: input.url ?? null,
      beliefs: evaluation.beliefs.map((belief) => ({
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
      ...evaluation.reason && { noOfferReason: evaluation.reason },
    };
    db.prepare("INSERT INTO public_takes (id, curated, created_at, body, basket) VALUES (?, ?, ?, ?, ?)")
      .run(id, curated ? 1 : 0, at, JSON.stringify(take), offer ? encodeBasket(offer.basket) : null);
    if (!curated) {
      db.prepare(`DELETE FROM public_takes WHERE curated = 0 AND id NOT IN (
        SELECT id FROM public_takes WHERE curated = 0 ORDER BY created_at DESC LIMIT ?)`).run(kept);
    }
    return take;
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
    const seeded = row.curated === 1 ? seededCounts.get(take.quote) : undefined;
    return {
      ...take, callersCount: Number(row.callers) + (seeded?.callers ?? 0), fadersCount: Number(row.faders) + (seeded?.faders ?? 0),
      ...seeded && { demo: true },
    };
  }

  function get(id: string): PublicTakeResponse | undefined {
    const row = db.prepare("SELECT body, curated, callers, faders FROM public_takes WHERE id = ?").get(id);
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
      const at = now();
      while (recent.length && recent[0]! <= at - 60_000) recent.shift();
      if (recent.length >= perMinute) throw new TakeLimitError("too many takes right now. try again in a minute.");
      recent.push(at);
      const ready = await words(input);
      // The curated takes go in first, so a submission is always newer than them.
      await seed();
      return evaluate(ready, false);
    },

    /** The arena: the newest takes, curated and submitted. */
    async list(): Promise<PublicTakesResponse> {
      await seed();
      const rows = db.prepare("SELECT body, curated, callers, faders FROM public_takes ORDER BY created_at DESC, rowid DESC LIMIT ?")
        .all(listed);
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

/** Why a take has no basket, as the card says it. */
export function noOfferLine(reason: string): string {
  if (reason === "no_take") return "no take in there. just vibes.";
  if (reason === "unknown_subject" || reason === "no_market" || reason === "no_price") return "nothing to back this one with yet.";
  return "no basket for this one right now.";
}
