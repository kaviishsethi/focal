import type { DatabaseSync } from "node:sqlite";
import { config, offerKeys } from "../basket/index.ts";
import type { Basket, Belief, EventBelief, OfferKey, PastOffer } from "../basket/index.ts";
import { topicKeys } from "../reader/reader.ts";
import type { ChatMessage, ChatWindow } from "../reader/types.ts";
import { botConfig } from "./config.ts";

export interface GroupMessage extends ChatMessage {
  topicId?: number;
}

export interface Card {
  offerId: string;
  offeredAt: number;
  messageId: string;
}

const basketBigints = new Set([
  "budget", "maxLoss", "numBaseLots", "priceLimit", "mark", "notional", "feeReserve", "collateral",
  "deposit", "averagePrice", "estimatedContractsMicro", "estimatedPayout",
]);

const offerColumns = "id beliefId groupId memberId offeredAt status basket messageId";
const legacyOfferColumns = "id beliefId groupId memberId kind key side offeredAt status basket messageId";

// Tables other modules keep in the same database file.
const sharedTables = new Set([
  "linq_webhook_events", "linq_inbox", "imessage_members", "linq_line_messages", "linq_pair_messages",
  "member_wallets", "money_confirmations", "money_reservations",
  "chat_members", "member_names", "chat_calls", "paper_executions",
  "splits", "payment_requests", "posted_messages",
]);
const botColumns = {
  messages: "groupId messageId memberId memberName text at replyTo topicId",
  beliefs: "id groupId memberId messageIds quote kind subject ticker assetClass direction claim stance topics horizon confidence tell at createdAt",
  offers: offerColumns,
  offer_keys: "offerId kind key side",
};

export class UnknownBotSchemaError extends Error {
  constructor() {
    super("Unknown Bluff SQLite schema. Move data/bluff.sqlite aside before starting the bot.");
  }
}

function schemaVersion(db: DatabaseSync, version: unknown): 0 | 1 | 2 {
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
  if (matches("messages") && matches("beliefs")) {
    if ((version === 0 || version === 1) && tables.size === 3 && matches("offers", legacyOfferColumns)) return 1;
    if ((version === 0 || version === 2) && tables.size === 4 && matches("offers") && matches("offer_keys")) return 2;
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
      if (version !== 2) db.exec(`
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
        PRAGMA user_version = 2;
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
  }

  addMessage(groupId: string, message: GroupMessage): boolean {
    const { messageId, memberId, memberName, text, at, replyTo, topicId } = message;
    return this.db.prepare(`
      INSERT INTO messages (groupId, messageId, memberId, memberName, text, at, replyTo, topicId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (groupId, messageId) DO NOTHING
    `).run(groupId, messageId, memberId, memberName, text, at, replyTo ?? null, topicId ?? null).changes === 1;
  }

  window(groupId: string, now: number): ChatWindow & { messages: readonly GroupMessage[] } {
    const rows = this.db.prepare(`
      SELECT messageId, memberId, memberName, text, at, replyTo, topicId
      FROM messages WHERE groupId = ? AND at BETWEEN ? AND ?
      ORDER BY at DESC, CAST(messageId AS INTEGER) DESC LIMIT ?
    `).all(groupId, now - botConfig.read.windowMs, now, botConfig.read.windowSize) as unknown as
      (Omit<GroupMessage, "replyTo" | "topicId"> & { replyTo: string | null; topicId: number | null })[];
    return {
      groupId,
      messages: rows.reverse().map(({ replyTo, topicId, ...message }) => ({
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

  history(memberId: string): PastOffer[] {
    const rows = this.db.prepare(`
      SELECT offers.id, offeredAt, status, kind, key, side FROM offers JOIN offer_keys ON offer_keys.offerId = offers.id
      WHERE memberId = ? ORDER BY offers.id, offer_keys.rowid
    `).all(memberId) as unknown as
      { id: string; offeredAt: number; status: PastOffer["status"]; kind: string; key: string; side: string }[];
    const offers = new Map<string, PastOffer & { keys: OfferKey[] }>();
    for (const { id, offeredAt, status, kind, key, side } of rows) {
      const offer = offers.get(id) ?? { keys: [], offeredAt, status };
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
      `).run(id, belief.id, belief.groupId, belief.memberId, offeredAt,
        JSON.stringify(basket, (_key, value) => typeof value === "bigint" ? value.toString() : value));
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
    const row = this.db.prepare("SELECT basket FROM offers WHERE id = ?").get(id);
    if (!row) return undefined;
    return JSON.parse(String(row.basket), (key, value) => basketBigints.has(key) ? BigInt(value) : value);
  }

  recordCard(id: string, messageId: string): void {
    this.db.prepare("UPDATE offers SET messageId = ? WHERE id = ?").run(messageId, id);
  }

  /** The posted card with this message ID in the group. */
  card(groupId: string, messageId: string): Card | undefined {
    return this.cardRow(`
      SELECT id, offeredAt, messageId FROM offers WHERE groupId = ? AND messageId = ? LIMIT 1
    `, groupId, messageId);
  }

  /**
   * The card a reply is for: the card itself, or, when the reply names the take a card was threaded under,
   * the newest card built from that take.
   */
  cardForReply(groupId: string, replyTo: string): Card | undefined {
    return this.card(groupId, replyTo) ?? this.cardRow(`
      SELECT offers.id, offeredAt, offers.messageId FROM offers JOIN beliefs ON beliefs.id = offers.beliefId
      WHERE offers.groupId = ? AND offers.messageId IS NOT NULL AND json_extract(beliefs.messageIds, '$[0]') = ?
      ORDER BY offeredAt DESC LIMIT 1
    `, groupId, replyTo);
  }

  /** The group's newest posted card that hasn't been swept as ignored. */
  newestCard(groupId: string): Card | undefined {
    return this.cardRow(`
      SELECT id, offeredAt, messageId FROM offers WHERE groupId = ? AND messageId IS NOT NULL AND status != 'ignored'
      ORDER BY offeredAt DESC LIMIT 1
    `, groupId);
  }

  markCalled(id: string): void {
    this.db.prepare("UPDATE offers SET status = 'called' WHERE id = ?").run(id);
  }

  private cardRow(sql: string, ...params: string[]): Card | undefined {
    const row = this.db.prepare(sql).get(...params);
    return row ? { offerId: String(row.id), offeredAt: Number(row.offeredAt), messageId: String(row.messageId) } : undefined;
  }

  releaseOffer(id: string): void {
    this.db.prepare("DELETE FROM offers WHERE id = ? AND messageId IS NULL").run(id);
  }

  sweep(now: number): void {
    this.db.prepare("DELETE FROM messages WHERE at < ?").run(now - botConfig.retentionMs);
    // The same boundary as offerExpired: expired once now - offeredAt reaches the lifetime.
    this.db.prepare("UPDATE offers SET status = 'ignored' WHERE status = 'open' AND ? - offeredAt >= ?")
      .run(now, config.offerLifetimeMs);
  }
}
