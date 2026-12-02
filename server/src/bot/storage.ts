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
}

const basketBigints = new Set([
  "budget", "maxLoss", "numBaseLots", "priceLimit", "mark", "notional", "feeReserve", "collateral",
  "deposit", "averagePrice", "estimatedContractsMicro", "estimatedPayout",
]);

const offerColumns = "id beliefId groupId memberId offeredAt status basket messageId postedAt";
const v2OfferColumns = "id beliefId groupId memberId offeredAt status basket messageId";
const legacyOfferColumns = "id beliefId groupId memberId kind key side offeredAt status basket messageId";

// Tables other modules keep in the same database file.
const sharedTables = new Set([
  "imessage_webhook_events", "imessage_inbox", "imessage_members", "imessage_messages", "imessage_chats", "imessage_requests",
  "member_wallets", "money_confirmations", "money_reservations",
  "chat_members", "member_names", "chat_calls", "paper_executions", "chat_link_tokens", "chat_identities",
  "splits", "payment_requests", "posted_messages", "share_events",
  "execution_steps", "execution_positions", "execution_runs", "basket_tracking", "basket_resolutions",
]);
const botColumns = {
  messages: "groupId messageId memberId memberName text at replyTo topicId original",
  beliefs: "id groupId memberId messageIds quote kind subject ticker assetClass direction claim stance topics horizon confidence tell at createdAt",
  offers: offerColumns,
  offer_keys: "offerId kind key side",
  reads: "groupId app readThrough",
};
const v3ReadColumns = "groupId app readAt";
const v4MessageColumns = "groupId messageId memberId memberName text at replyTo topicId";

/** A card's basket as offered, from the offers table on `db`. */
export function readBasket(db: DatabaseSync, id: string): Basket | undefined {
  const row = db.prepare("SELECT basket FROM offers WHERE id = ?").get(id);
  if (!row) return undefined;
  return JSON.parse(String(row.basket), (key, value) => basketBigints.has(key) ? BigInt(value) : value);
}

export class UnknownBotSchemaError extends Error {
  constructor() {
    super("Unknown Bluff SQLite schema. Move data/bluff.sqlite aside before starting the bot.");
  }
}

function schemaVersion(db: DatabaseSync, version: unknown): 0 | 1 | 2 | 3 | 4 | 5 {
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
  if (matches("messages", version === 5 ? botColumns.messages : v4MessageColumns) && matches("beliefs")) {
    if ((version === 0 || version === 1) && tables.size === 3 && matches("offers", legacyOfferColumns)) return 1;
    if ((version === 0 || version === 2) && tables.size === 4 && matches("offers", v2OfferColumns) && matches("offer_keys")) return 2;
    if (version === 3 && tables.size === 5 && matches("offers") && matches("offer_keys") && matches("reads", v3ReadColumns)) return 3;
    if (version === 4 && tables.size === 5 && matches("offers") && matches("offer_keys") && matches("reads")) return 4;
    if (version === 5 && tables.size === 5 && matches("offers") && matches("offer_keys") && matches("reads")) return 5;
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
      // are taken as not, so they never seat anyone in a bare "split 4".
      if (schema < 5) db.exec(`
        ALTER TABLE messages ADD COLUMN original INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = 5;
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

  /** The read window ending at `now`, and `through`: the last stored message it includes (0 for none). */
  window(groupId: string, now: number): ChatWindow & { messages: readonly GroupMessage[]; through: number } {
    const rows = this.db.prepare(`
      SELECT rowid, messageId, memberId, memberName, text, at, replyTo, topicId
      FROM messages WHERE groupId = ? AND at BETWEEN ? AND ?
      ORDER BY at DESC, CAST(messageId AS INTEGER) DESC LIMIT ?
    `).all(groupId, now - botConfig.read.windowMs, now, botConfig.read.windowSize) as unknown as
      (Omit<GroupMessage, "replyTo" | "topicId"> & { rowid: number; replyTo: string | null; topicId: number | null })[];
    return {
      groupId,
      through: rows.reduce((last, row) => Math.max(last, Number(row.rowid)), 0),
      messages: rows.reverse().map(({ rowid: _rowid, replyTo, topicId, ...message }) => ({
        ...message,
        replyTo: replyTo ?? undefined,
        topicId: topicId ?? undefined,
      })),
    };
  }

  /** Who sent their own typed words (original messages) in the group from `since` through `now`: each handle once. */
  speakers(groupId: string, since: number, now: number): string[] {
    return this.db.prepare(`
      SELECT DISTINCT memberId FROM messages WHERE groupId = ? AND original = 1 AND at BETWEEN ? AND ? ORDER BY memberId
    `).all(groupId, since, now).map(({ memberId }) => String(memberId));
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
    return readBasket(this.db, id);
  }

  /** Records a card's message once it's posted, at `postedAt` by Bluff's clock after the send returned. */
  recordCard(id: string, messageId: string, postedAt: number): void {
    this.db.prepare("UPDATE offers SET messageId = ?, postedAt = ? WHERE id = ?").run(messageId, postedAt, id);
  }

  /** The posted card with this message ID in the group. */
  card(groupId: string, messageId: string): Card | undefined {
    return this.cardRow(`
      SELECT id, offeredAt, messageId FROM offers WHERE groupId = ? AND messageId = ? LIMIT 1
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
      WHERE offers.groupId = ? AND json_extract(beliefs.messageIds, '$[0]') = ? LIMIT 2
    `).all(groupId, replyTo);
    const [only] = rows;
    if (rows.length !== 1 || !only || only.messageId === null || only.postedAt === null) return;
    if (sentAfter(app, { messageId: String(only.messageId), postedAt: Number(only.postedAt) }, call) !== true) return;
    return { offerId: String(only.id), offeredAt: Number(only.offeredAt), messageId: String(only.messageId) };
  }

  /**
   * The card an unthreaded call is for: the group's newest card, not swept as ignored, that the call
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
    for (const { postedAt, ...card } of rows) {
      const after = sentAfter(app, { messageId: card.messageId, postedAt }, call);
      if (after === undefined) return undefined;
      if (after) return card;
    }
    return undefined;
  }

  markCalled(id: string): void {
    this.db.prepare("UPDATE offers SET status = 'called' WHERE id = ?").run(id);
  }

  private cardRow(sql: string, ...params: (string | number)[]): Card | undefined {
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
