import type { DatabaseSync } from "node:sqlite";
import { config, offerKeys } from "../basket/index.ts";
import type { Basket, Belief, EventBelief, OfferKey, PastOffer } from "../basket/index.ts";
import { topicKeys } from "../reader/reader.ts";
import type { ChatMessage, ChatWindow } from "../reader/types.ts";
import type { ChatApp } from "../wallets/identities.ts";
import { botConfig } from "./config.ts";
import { sentAfter } from "./transport.ts";

export interface GroupMessage extends ChatMessage {
  topicId?: number;
}

export interface Card {
  offerId: string;
  offeredAt: number;
  messageId: string;
  /** When it was posted; set by newestCard, which an unthreaded call goes through. */
  postedAt?: number;
}

/** What one of focal's "how much?" lines asked about: a bare amount in reply to it is that call. */
export interface Ask {
  card: Card;
  verb: "call" | "fade";
  /** The one leg asked about ("how much? say call 20 perp."). */
  keep?: "perp" | "event";
}

/** A card's offer as the group's history reads it. */
export interface GroupOffer {
  id: string;
  beliefId: string;
  memberId: string;
  offeredAt: number;
  messageId: string | null;
  basket: Basket;
}

/**
 * A variant offer: a card's basket changed for one member's call, kept as its own offer so execution
 * and tracking read it like any other. "fade:" is the card's other side, "leg:" one leg of a two-leg
 * card. It carries its card's message (updates reply there), never a postedAt, and no offer keys, so
 * it is never a card itself, never found as the newest card, and never counts in offer history.
 */
export type VariantKind = "fade" | "leg";
export const variantId = (kind: VariantKind, id: string) => `${kind}:${id}`;
export const isVariant = (offerId: string) => offerId.includes(":");
export const isFadeOffer = (offerId: string) => offerId.startsWith("fade:");

/** Only a card's own offer (a UUID) is a card; a variant's ID has a colon. */
const cardOnly = "instr(id, ':') = 0";

const basketBigints = new Set([
  "numBaseLots", "priceLimit", "mark", "notional", "feeReserve", "collateral",
  "deposit", "averagePrice", "estimatedContractsMicro", "estimatedPayout",
  "usdcMicros", "entryPriceMicros", "estimatedTokensAtomic",
]);

const offerColumns = "id beliefId groupId memberId offeredAt status basket messageId postedAt";
const v2OfferColumns = "id beliefId groupId memberId offeredAt status basket messageId";
const legacyOfferColumns = "id beliefId groupId memberId kind key side offeredAt status basket messageId";

// Tables other modules keep in the same database file.
const sharedTables = new Set([
  "imessage_webhook_events", "imessage_inbox", "imessage_members", "imessage_messages", "imessage_message_aliases", "imessage_chats", "imessage_state", "imessage_requests",
  "member_wallets", "money_confirmations", "money_reservations",
  "legacy_money_confirmations", "legacy_money_reservations",
  "chat_members", "member_names", "chat_calls", "paper_executions", "chat_link_tokens", "chat_identities",
  "execution_steps", "execution_positions", "execution_runs", "basket_tracking", "basket_resolutions",
  "execution_closes", "execution_close_attempts", "paper_closes", "belief_receipts", "belief_snapshots", "card_fades", "social_roasts",
  "tab_expenses", "tab_shares", "tab_settlements", "tab_nudges", "tab_bank_quips",
  "frozen_forecasts", "belief_verdicts", "forecast_deliveries", "forecast_digests", "forecast_standings", "member_agents", "dm_free_used",
  // Left in older databases by bills and loser-pays bets, which are gone: tolerated, never read or written.
  "splits", "payment_requests", "posted_messages", "share_events", "loser_pays_wagers",
]);
const botColumns = {
  messages: "groupId messageId memberId memberName text at replyTo topicId original",
  beliefs: "id groupId memberId messageIds quote kind subject ticker assetClass direction claim stance topics horizon confidence tell at createdAt",
  offers: offerColumns,
  offer_keys: "offerId kind key side",
  reads: "groupId app readThrough",
  asks: "groupId messageId offerId verb keep postedAt",
  nudges: "groupId memberId at",
};
const v3ReadColumns = "groupId app readAt";
const v4MessageColumns = "groupId messageId memberId memberName text at replyTo topicId";

/** A card's basket as offered, from the offers table on `db`. */
export function readBasket(db: DatabaseSync, id: string): Basket | undefined {
  const row = db.prepare("SELECT basket FROM offers WHERE id = ?").get(id);
  if (!row) return undefined;
  return decodeBasket(String(row.basket));
}

/** A basket from its stored JSON (encodeBasket). */
export const decodeBasket = (text: string): Basket => JSON.parse(text, (key, value) => basketBigints.has(key) ? BigInt(value) : value);
/** A basket as stored: JSON with its bigints as strings. */
export const encodeBasket = (basket: Basket) => JSON.stringify(basket, (_key, value) => typeof value === "bigint" ? value.toString() : value);

/** The card a variant was made from (the offer itself for a card), or undefined for no such offer. */
export function parentOffer(db: DatabaseSync, offerId: string): string | undefined {
  if (!isVariant(offerId)) return db.prepare("SELECT 1 FROM offers WHERE id = ?").get(offerId) ? offerId : undefined;
  const row = db.prepare(`
    SELECT p.id FROM offers v JOIN offers p ON p.groupId = v.groupId AND p.messageId = v.messageId AND instr(p.id, ':') = 0
    WHERE v.id = ? LIMIT 1
  `).get(offerId);
  return row ? String(row.id) : undefined;
}

export class UnknownBotSchemaError extends Error {
  constructor() {
    super("Unknown focal SQLite schema. Move data/focal.sqlite aside before starting the bot.");
  }
}

function schemaVersion(db: DatabaseSync, version: unknown): 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 {
  const objects = db.prepare("SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*'").all();
  const tables = new Set<string>();
  const columns = db.prepare("SELECT name FROM pragma_table_xinfo(?) ORDER BY cid");
  const columnNames = (table: string) => columns.all(table).map(({ name }) => name).join(" ");
  for (const { name, type } of objects) {
    if (type !== "table" || typeof name !== "string") throw new UnknownBotSchemaError();
    if (sharedTables.has(name)) continue;
    if (name === "jupiter_catalog_v1" && columnNames(name) === "category payload") continue;
    if (!Object.hasOwn(botColumns, name)) throw new UnknownBotSchemaError();
    tables.add(name);
  }
  if (version === 0 && tables.size === 0) return 0;
  const matches = (table: keyof typeof botColumns, expected = botColumns[table]) =>
    columnNames(table) === expected;
  if (matches("messages", version === 5 || version === 6 || version === 7 || version === 8 ? botColumns.messages : v4MessageColumns) && matches("beliefs")) {
    if ((version === 0 || version === 1) && tables.size === 3 && matches("offers", legacyOfferColumns)) return 1;
    if ((version === 0 || version === 2) && tables.size === 4 && matches("offers", v2OfferColumns) && matches("offer_keys")) return 2;
    if (version === 3 && tables.size === 5 && matches("offers") && matches("offer_keys") && matches("reads", v3ReadColumns)) return 3;
    if (version === 4 && tables.size === 5 && matches("offers") && matches("offer_keys") && matches("reads")) return 4;
    if (version === 5 && tables.size === 5 && matches("offers") && matches("offer_keys") && matches("reads")) return 5;
    if (version === 6 && tables.size === 5 && matches("offers") && matches("offer_keys") && matches("reads")) return 6;
    if (version === 7 && tables.size === 6 && matches("offers") && matches("offer_keys") && matches("reads") && matches("asks")) return 7;
    if (version === 8 && tables.size === 7 && matches("offers") && matches("offer_keys") && matches("reads") && matches("asks")
      && matches("nudges")) return 8;
  }
  throw new UnknownBotSchemaError();
}

function initializeSchema(db: DatabaseSync): void {
  // Suspend FK actions during the rebuild so dropping the old offers table preserves the backfilled keys.
  db.exec("PRAGMA secure_delete = ON; PRAGMA foreign_keys = OFF;");
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      const { user_version: version } = db.prepare("PRAGMA user_version").get()!;
      const schema = schemaVersion(db, version);
      if (schema === 0) db.exec(`
        CREATE TABLE messages (
          groupId TEXT NOT NULL, messageId TEXT NOT NULL, memberId TEXT NOT NULL, memberName TEXT NOT NULL,
          text TEXT NOT NULL, at INTEGER NOT NULL, replyTo TEXT, topicId INTEGER,
          PRIMARY KEY (groupId, messageId)
        ) STRICT;
        CREATE INDEX messages_window ON messages (groupId, at);
        CREATE INDEX messages_retention ON messages (at);
        CREATE TABLE beliefs (
          id TEXT PRIMARY KEY, groupId TEXT NOT NULL, memberId TEXT NOT NULL, messageIds TEXT NOT NULL,
          quote TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('price', 'event')),
          subject TEXT, ticker TEXT, assetClass TEXT, direction TEXT, claim TEXT, stance TEXT, topics TEXT,
          horizon TEXT NOT NULL, confidence TEXT NOT NULL, tell TEXT, at INTEGER NOT NULL, createdAt INTEGER NOT NULL
        ) STRICT;
      `);
      if (schema < 2) {
        db.exec(`
          -- One row per position, so an event held by either kind of basket counts in offer history.
          CREATE TABLE offer_keys (
            offerId TEXT NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('price', 'event')), key TEXT NOT NULL, side TEXT NOT NULL,
            PRIMARY KEY (offerId, kind, key, side)
          ) STRICT;
        `);
        if (schema === 1) db.exec(`
          INSERT INTO offer_keys (offerId, kind, key, side)
            SELECT id, kind, key, side FROM offers;
        `);
        db.exec(`
          CREATE TABLE offers_v2 (
            id TEXT PRIMARY KEY, beliefId TEXT NOT NULL REFERENCES beliefs(id),
            groupId TEXT NOT NULL, memberId TEXT NOT NULL,
            offeredAt INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('open', 'called', 'ignored')),
            basket TEXT NOT NULL, messageId TEXT
          ) STRICT;
        `);
        if (schema === 1) db.exec(`
          INSERT INTO offers_v2 (id, beliefId, groupId, memberId, offeredAt, status, basket, messageId)
            SELECT id, beliefId, groupId, memberId, offeredAt, status, basket, messageId FROM offers;
          DROP TABLE offers;
        `);
        db.exec(`
          ALTER TABLE offers_v2 RENAME TO offers;
          CREATE INDEX offers_member ON offers (memberId);
        `);
      }
      if (version !== 2 && version !== 3 && version !== 4) db.exec(`
        UPDATE offers SET status = 'ignored' WHERE status = 'open' AND CASE
          WHEN NOT json_valid(basket) THEN 1
          WHEN json_type(basket, '$.legs') IS NOT 'array' OR json_array_length(basket, '$.legs') = 0 THEN 1
          ELSE EXISTS (
            SELECT 1 FROM json_each(basket, '$.legs') AS leg WHERE CASE
              WHEN leg.type <> 'object' THEN 1
              WHEN json_extract(leg.value, '$.kind') = 'perp' THEN 0
              WHEN json_extract(leg.value, '$.kind') = 'event' THEN json_type(leg.value, '$.rulesHash') IS NULL
              ELSE 1
            END
          )
        END;
      `);
      // v3: when each card was posted (null for cards posted before v3, which only a direct reply
      // reaches), and each group's last read, so a read the process stopped before runs on start.
      if (schema < 3) db.exec(`
        ALTER TABLE offers ADD COLUMN postedAt INTEGER;
        CREATE TABLE reads (groupId TEXT PRIMARY KEY, app TEXT NOT NULL, readThrough INTEGER) STRICT;
      `);
      // v4: a read is recorded as the last stored message (by rowid) it included, not a time, so a
      // message stored late with an older timestamp is still read after a restart. A v3 group is read
      // again once.
      if (schema === 3) db.exec(`
        ALTER TABLE reads RENAME COLUMN readAt TO readThrough;
        UPDATE reads SET readThrough = NULL;
      `);
      // v5: whether each message is the member's own typed words (InboundMessage.original). Messages stored before v5
      // are taken as not.
      if (schema < 5) db.exec(`
        ALTER TABLE messages ADD COLUMN original INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = 5;
      `);
      // v6: a card names its instruments and a call sizes them, so an open card offered with amounts
      // (its basket has a budget) is expired.
      if (schema < 6) db.exec(`
        UPDATE offers SET status = 'ignored' WHERE status = 'open'
          AND CASE WHEN json_valid(basket) THEN json_type(basket, '$.budget') IS NOT NULL ELSE 1 END;
        PRAGMA user_version = 6;
      `);
      // v7: focal's "how much?" lines, each under its posted message, so a bare amount in reply to one is its call.
      if (schema < 7) db.exec(`
        CREATE TABLE asks (
          groupId TEXT NOT NULL, messageId TEXT NOT NULL, offerId TEXT NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
          verb TEXT NOT NULL CHECK (verb IN ('call', 'fade')), keep TEXT CHECK (keep IN ('perp', 'event')),
          postedAt INTEGER NOT NULL, PRIMARY KEY (groupId, messageId)
        ) STRICT;
        CREATE INDEX asks_retention ON asks (postedAt);
        PRAGMA user_version = 7;
      `);
      // v8: when focal last sent each take's author to setup right after their card, per group, so it's once a day.
      if (schema < 8) db.exec(`
        CREATE TABLE nudges (
          groupId TEXT NOT NULL, memberId TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (groupId, memberId)
        ) STRICT;
        PRAGMA user_version = 8;
      `);
      if (schema === 1 && (db.prepare("PRAGMA foreign_key_check(offers)").get()
        || db.prepare("PRAGMA foreign_key_check(offer_keys)").get())) {
        throw new UnknownBotSchemaError();
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

export class BotStorage {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    initializeSchema(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS dm_free_used (
        handle TEXT PRIMARY KEY,
        used INTEGER NOT NULL DEFAULT 0
      ) STRICT;
    `);
  }

  /** Lifetime free-preview DM replies used by an unfunded handle (never reset by the 48h message sweep). */
  dmFreeUsed(handle: string): number {
    const row = this.db.prepare("SELECT used FROM dm_free_used WHERE handle = ?").get(handle) as { used?: number } | undefined;
    return row?.used ?? 0;
  }

  /** Atomically increments and returns the lifetime free-preview DM reply count for an unfunded handle. */
  incrementDmFreeUsed(handle: string): number {
    const row = this.db.prepare(`
      INSERT INTO dm_free_used (handle, used) VALUES (?, 1)
      ON CONFLICT (handle) DO UPDATE SET used = dm_free_used.used + 1
      RETURNING used
    `).get(handle) as { used?: number } | undefined;
    return row?.used ?? 1;
  }

  /**
   * Stores a message once. With `awaitRead`, the group is marked as waiting for a read on that chat
   * app in the same transaction, so a stop between the two can't lose the read.
   */
  addMessage(groupId: string, message: GroupMessage & { original?: boolean }, awaitRead?: ChatApp): boolean {
    const { messageId, memberId, memberName, text, at, replyTo, topicId, original = false } = message;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const added = this.db.prepare(`
        INSERT INTO messages (groupId, messageId, memberId, memberName, text, at, replyTo, topicId, original)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (groupId, messageId) DO NOTHING
      `).run(groupId, messageId, memberId, memberName, text, at, replyTo ?? null, topicId ?? null, original ? 1 : 0).changes === 1;
      if (added && awaitRead) {
        this.db.prepare("INSERT INTO reads (groupId, app) VALUES (?, ?) ON CONFLICT DO NOTHING").run(groupId, awaitRead);
      }
      this.db.exec("COMMIT");
      return added;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Records a finished read through `through`: the last stored message (window().through) it included. */
  recordRead(groupId: string, app: ChatApp, through: number): void {
    this.db.prepare(`
      INSERT INTO reads (groupId, app, readThrough) VALUES (?, ?, ?)
      ON CONFLICT DO UPDATE SET readThrough = max(coalesce(readThrough, excluded.readThrough), excluded.readThrough)
    `).run(groupId, app, through);
  }

  /**
   * The app's groups with a message stored after the last one their last read included, still inside
   * the read window.
   */
  unreadGroups(app: ChatApp, now: number): string[] {
    return this.db.prepare(`
      SELECT groupId FROM reads WHERE app = ? AND EXISTS (
        SELECT 1 FROM messages WHERE messages.groupId = reads.groupId AND messages.at BETWEEN ? AND ?
        AND messages.rowid > coalesce(reads.readThrough, 0)
      ) ORDER BY groupId
    `).all(app, now - botConfig.read.windowMs, now).map(({ groupId }) => String(groupId));
  }

  /**
   * The read window ending at `now`, `through`: the last stored message it includes (0 for none), and
   * `typed`: the IDs of its messages that are the member's own typed words (not a forward or a caption).
   */
  window(groupId: string, now: number): ChatWindow & { messages: readonly GroupMessage[]; through: number; typed: ReadonlySet<string> } {
    const rows = this.db.prepare(`
      SELECT rowid, messageId, memberId, memberName, text, at, replyTo, topicId, original
      FROM messages WHERE groupId = ? AND at BETWEEN ? AND ?
      ORDER BY at DESC, CAST(messageId AS INTEGER) DESC LIMIT ?
    `).all(groupId, now - botConfig.read.windowMs, now, botConfig.read.windowSize) as unknown as
      (Omit<GroupMessage, "replyTo" | "topicId"> & { rowid: number; replyTo: string | null; topicId: number | null; original: number })[];
    return {
      groupId,
      through: rows.reduce((last, row) => Math.max(last, Number(row.rowid)), 0),
      typed: new Set(rows.filter((row) => row.original === 1).map((row) => row.messageId)),
      messages: rows.reverse().map(({ rowid: _rowid, replyTo, topicId, original: _original, ...message }) => ({
        ...message,
        replyTo: replyTo ?? undefined,
        topicId: topicId ?? undefined,
      })),
    };
  }

  addBelief(belief: Belief, now: number): boolean {
    const { id, groupId, memberId, messageIds, quote, kind, horizon, confidence, tell, at } = belief;
    const price = belief.kind === "price" ? belief : undefined;
    const event = belief.kind === "event" ? belief : undefined;
    return this.db.prepare(`
      INSERT INTO beliefs (id, groupId, memberId, messageIds, quote, kind, subject, ticker, assetClass, direction,
        claim, stance, topics, horizon, confidence, tell, at, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING
    `).run(id, groupId, memberId, JSON.stringify(messageIds), quote, kind, price?.subject ?? null, price?.ticker ?? null,
      price?.assetClass ?? null, price?.direction ?? null, event?.claim ?? null, event?.stance ?? null,
      event ? JSON.stringify(event.topics) : null, horizon, confidence, tell, at, now).changes === 1;
  }

  // A re-read of an event take: an event belief already stored for the same message and stance sharing any topic.
  isEventReread(belief: EventBelief): boolean {
    const topics = new Set(topicKeys(belief.topics));
    const rows = this.db.prepare(`
      SELECT topics FROM beliefs
      WHERE groupId = ? AND kind = 'event' AND stance = ? AND json_extract(messageIds, '$[0]') = ?
    `).all(belief.groupId, belief.stance, belief.messageIds[0] ?? null) as unknown as { topics: string }[];
    return rows.some((row) => topicKeys(JSON.parse(row.topics) as string[]).some((topic) => topics.has(topic)));
  }

  /** The member's offers across every chat, for decideOffer. */
  history(memberId: string): PastOffer[] {
    return this.scopedHistory(memberId).map(({ groupId: _groupId, ...offer }) => offer);
  }

  /** history, each offer with the group it was offered in (a DM's is its private scope), for the DM's cap. */
  scopedHistory(memberId: string): (PastOffer & { groupId: string })[] {
    const rows = this.db.prepare(`
      SELECT offers.id, offers.groupId, offeredAt, status, kind, key, side FROM offers JOIN offer_keys ON offer_keys.offerId = offers.id
      WHERE memberId = ? ORDER BY offers.id, offer_keys.rowid
    `).all(memberId) as unknown as
      { id: string; groupId: string; offeredAt: number; status: PastOffer["status"]; kind: string; key: string; side: string }[];
    const offers = new Map<string, PastOffer & { keys: OfferKey[]; groupId: string }>();
    for (const { id, groupId, offeredAt, status, kind, key, side } of rows) {
      const offer = offers.get(id) ?? { keys: [], offeredAt, status, groupId: String(groupId) };
      offers.set(id, offer);
      offer.keys.push(kind === "price"
        ? { kind, symbol: key, direction: side === "down" ? "down" : "up" }
        : { kind: "event", eventId: key, outcome: side === "no" ? "no" : "yes" });
    }
    return [...offers.values()];
  }

  reserveOffer(id: string, basket: Basket): void {
    const { belief, offeredAt } = basket;
    const keys = offerKeys(basket);
    this.db.exec("BEGIN");
    try {
      this.db.prepare(`
        INSERT INTO offers (id, beliefId, groupId, memberId, offeredAt, status, basket) VALUES (?, ?, ?, ?, ?, 'open', ?)
      `).run(id, belief.id, belief.groupId, belief.memberId, offeredAt, encodeBasket(basket));
      const insertKey = this.db.prepare("INSERT INTO offer_keys (offerId, kind, key, side) VALUES (?, ?, ?, ?)");
      // An event key's side is its leg's outcome, so repeats follow the position rather than the stance.
      for (const key of keys) {
        if (key.kind === "price") insertKey.run(id, key.kind, key.symbol, key.direction);
        else insertKey.run(id, key.kind, key.eventId, key.outcome);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  basket(id: string): Basket | undefined {
    return readBasket(this.db, id);
  }

  /** Records a card's message once it's posted, at `postedAt` by focal's clock after the send returned. */
  recordCard(id: string, messageId: string, postedAt: number): void {
    this.db.prepare("UPDATE offers SET messageId = ?, postedAt = ? WHERE id = ?").run(messageId, postedAt, id);
  }

  /** Replaces an open offer's stored basket (e.g. when a DM user adjusts perp leverage before investing). */
  updateBasket(id: string, basket: Basket): boolean {
    return this.db.prepare("UPDATE offers SET basket = ? WHERE id = ? AND status = 'open'").run(encodeBasket(basket), id).changes === 1;
  }

  /**
   * Keeps `basket` (a card's basket changed for one member: faded, or down to one leg) as variant
   * offer `id` of the posted card `card`, under the member who called it. Its offeredAt is the
   * card's, so it lives exactly as long. A redelivered call with the same ID keeps the first.
   */
  reserveVariant(id: string, card: Card, memberId: string, basket: Basket): void {
    if (!isVariant(id)) throw new RangeError("A variant offer's ID names its kind");
    this.db.prepare(`
      INSERT INTO offers (id, beliefId, groupId, memberId, offeredAt, status, basket, messageId)
        SELECT ?, beliefId, groupId, ?, offeredAt, 'open', ?, messageId FROM offers WHERE id = ? AND messageId = ?
      ON CONFLICT (id) DO NOTHING
    `).run(id, memberId, encodeBasket(basket), card.offerId, card.messageId);
  }

  /** The card and every variant made from it: one member holds at most one of them. */
  relatedOffers(offerId: string): string[] {
    const parent = parentOffer(this.db, offerId) ?? offerId;
    return this.db.prepare(`
      SELECT v.id FROM offers p JOIN offers v ON v.id = p.id OR (v.groupId = p.groupId AND v.messageId = p.messageId)
      WHERE p.id = ? ORDER BY v.rowid
    `).all(parent).map((row) => String(row.id));
  }

  /** Every card the group was offered (variants left out), oldest first. */
  offersForGroup(groupId: string): GroupOffer[] {
    return this.db.prepare(`
      SELECT id, beliefId, memberId, offeredAt, messageId, basket FROM offers WHERE groupId = ? AND ${cardOnly}
      ORDER BY offeredAt, rowid
    `).all(groupId).map((row) => ({
      id: String(row.id), beliefId: String(row.beliefId), memberId: String(row.memberId), offeredAt: Number(row.offeredAt),
      messageId: row.messageId === null ? null : String(row.messageId), basket: decodeBasket(String(row.basket)),
    }));
  }

  /** A stored belief's quote, author and first message. */
  beliefById(id: string): { id: string; groupId: string; memberId: string; quote: string; messageId: string | null; at: number } | undefined {
    const row = this.db.prepare("SELECT id, groupId, memberId, quote, json_extract(messageIds, '$[0]') AS messageId, at FROM beliefs WHERE id = ?").get(id);
    return row && {
      id: String(row.id), groupId: String(row.groupId), memberId: String(row.memberId), quote: String(row.quote),
      messageId: row.messageId === null ? null : String(row.messageId), at: Number(row.at),
    };
  }

  /** The posted card with this message ID in the group. */
  card(groupId: string, messageId: string): Card | undefined {
    return this.cardRow(`
      SELECT id, offeredAt, messageId FROM offers WHERE groupId = ? AND messageId = ? AND ${cardOnly} LIMIT 1
    `, groupId, messageId);
  }

  /**
   * The card a reply is for: the card itself or, when the reply names the take a card was threaded
   * under, that take's card, only when the take has exactly one card and the reply was sent after it
   * by the chat's own order (sentAfter). An order that can't be told matches nothing.
   */
  cardForReply(app: ChatApp, groupId: string, replyTo: string, call: { messageId: string; at: number }): Card | undefined {
    const card = this.card(groupId, replyTo);
    if (card) return card;
    const rows = this.db.prepare(`
      SELECT offers.id, offeredAt, offers.messageId, postedAt FROM offers JOIN beliefs ON beliefs.id = offers.beliefId
      WHERE offers.groupId = ? AND json_extract(beliefs.messageIds, '$[0]') = ? AND instr(offers.id, ':') = 0 LIMIT 2
    `).all(groupId, replyTo);
    const [only] = rows;
    if (rows.length !== 1 || !only || only.messageId === null || only.postedAt === null) return;
    if (sentAfter(app, { messageId: String(only.messageId), postedAt: Number(only.postedAt) }, call) !== true) return;
    return { offerId: String(only.id), offeredAt: Number(only.offeredAt), messageId: String(only.messageId) };
  }

  /**
   * The card an unthreaded call is for: the group's newest card (including withdrawn/expired ones, which
   * staleness maps to "gone" so an unthreaded call never silently lands on an older card) that the call
   * was sent after by the chat's own order (sentAfter): message IDs on Telegram, messages.dev's sent time on
   * iMessage, where ties between cards go to the one stored last. When the newest card the call could
   * follow can't be ordered against it, the call matches nothing.
   */
  newestCard(app: ChatApp, groupId: string, call: { messageId: string; at: number }): Card | undefined {
    const rows = this.db.prepare(`
      SELECT id, offeredAt, messageId, postedAt FROM offers
      WHERE groupId = ? AND messageId IS NOT NULL AND postedAt IS NOT NULL AND status != 'ignored'
      ORDER BY postedAt DESC, rowid DESC
    `).all(groupId).map((row) => ({
      offerId: String(row.id), offeredAt: Number(row.offeredAt), messageId: String(row.messageId), postedAt: Number(row.postedAt),
    }));
    if (app === "telegram") {
      // Newest first by message ID; one that isn't a Telegram ID can't be ordered, so nothing matches.
      if (rows.some((row) => !/^[1-9]\d{0,17}$/.test(row.messageId))) return undefined;
      rows.sort((a, b) => (BigInt(a.messageId) < BigInt(b.messageId) ? 1 : -1));
    }
    for (const card of rows) {
      const after = sentAfter(app, { messageId: card.messageId, postedAt: card.postedAt }, call);
      if (after === undefined) return undefined;
      if (after) return card;
    }
    return undefined;
  }

  /**
   * Whether the group logged a take after `postedAt` (the card an unthreaded call resolved to) that the
   * call can't be told to have come after the card of: the group moved on from the card posted then,
   * so the call or fade can't be taken as meant for it. A take counts unless the chat's order puts it
   * after the call (sentAfter); it then moved the group on when it has no card, or none that the call
   * was sent after: a card still queued, or one posted only once the call was already sent.
   */
  hasBeliefAfter(app: ChatApp, groupId: string, postedAt: number, call: { messageId: string; at: number }): boolean {
    const rows = this.db.prepare(`
      SELECT beliefs.id, json_extract(beliefs.messageIds, '$[0]') AS takeId, beliefs.at, offers.messageId, offers.postedAt
      FROM beliefs LEFT JOIN offers ON offers.beliefId = beliefs.id AND instr(offers.id, ':') = 0 AND offers.status != 'ignored'
      WHERE beliefs.groupId = ? AND beliefs.createdAt > ?
    `).all(groupId, postedAt);
    const takes = new Map<string, boolean>();
    for (const row of rows) {
      const id = String(row.id);
      const take = { messageId: row.takeId === null ? "" : String(row.takeId), postedAt: Number(row.at) };
      // Said after the call by the chat's order: not what the call was answering.
      if (sentAfter(app, take, call) === false) continue;
      const followed = row.messageId !== null && row.postedAt !== null
        && sentAfter(app, { messageId: String(row.messageId), postedAt: Number(row.postedAt) }, call) === true;
      takes.set(id, (takes.get(id) ?? false) || followed);
    }
    return [...takes.values()].some((followed) => !followed);
  }

  /** Removes an offer's repeat-blocking keys once its position is folded, while keeping the offer row for history. */
  clearOfferKeys(id: string): void {
    const parent = parentOffer(this.db, id);
    this.db.prepare("DELETE FROM offer_keys WHERE offerId = ?").run(id);
    if (parent && parent !== id) this.db.prepare("DELETE FROM offer_keys WHERE offerId = ?").run(parent);
  }

  markCalled(id: string): void {
    this.db.prepare("UPDATE offers SET status = 'called' WHERE id = ?").run(id);
  }

  /** An offer's status ('open', 'called' or 'ignored'), or undefined for no such offer. */
  offerStatus(id: string): "open" | "called" | "ignored" | undefined {
    const row = this.db.prepare("SELECT status FROM offers WHERE id = ?").get(id);
    return row ? String(row.status) as "open" | "called" | "ignored" : undefined;
  }

  /**
   * The group's uncalled cards whose take is one of these messages: each card's offer, its belief, the
   * take's author and the take's message.
   */
  openCardsForTakes(groupId: string, messageIds: readonly string[]): { offerId: string; beliefId: string; memberId: string; messageId: string }[] {
    if (!messageIds.length) return [];
    const wanted = new Set(messageIds);
    return this.db.prepare(`
      SELECT offers.id, offers.beliefId, beliefs.memberId, json_extract(beliefs.messageIds, '$[0]') AS messageId
      FROM offers JOIN beliefs ON beliefs.id = offers.beliefId
      WHERE offers.groupId = ? AND offers.status = 'open' AND instr(offers.id, ':') = 0
      ORDER BY offers.rowid
    `).all(groupId).flatMap((row) => row.messageId !== null && wanted.has(String(row.messageId))
      ? [{ offerId: String(row.id), beliefId: String(row.beliefId), memberId: String(row.memberId), messageId: String(row.messageId) }]
      : []);
  }

  /** Takes an uncalled offer back: it's ignored, so no call can land on it. False when it wasn't open. */
  withdrawOffer(id: string): boolean {
    return this.db.prepare("UPDATE offers SET status = 'ignored' WHERE id = ? AND status = 'open'").run(id).changes === 1;
  }

  /** Records a "how much?" line once it's posted, under its message, against the card it asked about. */
  recordAsk(groupId: string, messageId: string, { card, verb, keep }: Ask, postedAt: number): void {
    this.db.prepare(`
      INSERT INTO asks (groupId, messageId, offerId, verb, keep, postedAt) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(groupId, messageId, card.offerId, verb, keep ?? null, postedAt);
  }

  /** The "how much?" line with this message ID in the group, and the posted card it asked about. */
  ask(groupId: string, messageId: string): Ask | undefined {
    const row = this.db.prepare(`
      SELECT offers.id, offers.offeredAt, offers.messageId, asks.verb, asks.keep FROM asks JOIN offers ON offers.id = asks.offerId
      WHERE asks.groupId = ? AND asks.messageId = ? AND offers.messageId IS NOT NULL
    `).get(groupId, messageId);
    if (!row) return undefined;
    const card = { offerId: String(row.id), offeredAt: Number(row.offeredAt), messageId: String(row.messageId) };
    return { card, verb: row.verb === "fade" ? "fade" : "call", ...row.keep !== null && { keep: row.keep === "event" ? "event" : "perp" } };
  }

  private cardRow(sql: string, ...params: (string | number)[]): Card | undefined {
    const row = this.db.prepare(sql).get(...params);
    return row ? { offerId: String(row.id), offeredAt: Number(row.offeredAt), messageId: String(row.messageId) } : undefined;
  }

  /**
   * Claims a member's setup nudge in a group: true, and recorded at `now`, unless they got one there less than
   * nudgeGapMs ago.
   */
  claimNudge(groupId: string, memberId: string, now: number): boolean {
    return this.db.prepare(`
      INSERT INTO nudges (groupId, memberId, at) VALUES (?, ?, ?)
      ON CONFLICT (groupId, memberId) DO UPDATE SET at = excluded.at WHERE nudges.at <= excluded.at - ?
    `).run(groupId, memberId, now, botConfig.nudgeGapMs).changes === 1;
  }

  releaseOffer(id: string): void {
    this.db.prepare("DELETE FROM offers WHERE id = ? AND messageId IS NULL").run(id);
  }

  sweep(now: number): void {
    this.db.prepare("DELETE FROM messages WHERE at < ?").run(now - botConfig.retentionMs);
    this.db.prepare("DELETE FROM asks WHERE postedAt < ?").run(now - botConfig.retentionMs);
    this.db.prepare("DELETE FROM nudges WHERE at <= ?").run(now - botConfig.nudgeGapMs);
    // The same boundary as offerExpired: expired once now - offeredAt reaches the lifetime.
    this.db.prepare("UPDATE offers SET status = 'ignored' WHERE status = 'open' AND ? - offeredAt >= ?")
      .run(now, config.offerLifetimeMs);
  }
}
