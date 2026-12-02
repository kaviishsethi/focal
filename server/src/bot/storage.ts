import type { DatabaseSync } from "node:sqlite";
import { config, offerKeys } from "../basket/index.ts";
import type { Basket, Belief, EventBelief, OfferKey, PastOffer } from "../basket/index.ts";
import { topicKeys } from "../reader/reader.ts";
import type { ChatMessage, ChatWindow } from "../reader/types.ts";
import { botConfig } from "./config.ts";

export interface GroupMessage extends ChatMessage {
  topicId?: number;
}

const basketBigints = new Set([
  "budget", "maxLoss", "numBaseLots", "priceLimit", "mark", "notional", "feeReserve", "collateral",
  "deposit", "averagePrice", "estimatedContractsMicro", "estimatedPayout",
]);

export class BotStorage {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS messages (
        groupId TEXT NOT NULL, messageId TEXT NOT NULL, memberId TEXT NOT NULL, memberName TEXT NOT NULL,
        text TEXT NOT NULL, at INTEGER NOT NULL, replyTo TEXT, topicId INTEGER,
        PRIMARY KEY (groupId, messageId)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS messages_window ON messages (groupId, at);
      CREATE INDEX IF NOT EXISTS messages_retention ON messages (at);
      CREATE TABLE IF NOT EXISTS beliefs (
        id TEXT PRIMARY KEY, groupId TEXT NOT NULL, memberId TEXT NOT NULL, messageIds TEXT NOT NULL,
        quote TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('price', 'event')),
        subject TEXT, ticker TEXT, assetClass TEXT, direction TEXT, claim TEXT, stance TEXT, topics TEXT,
        horizon TEXT NOT NULL, confidence TEXT NOT NULL, tell TEXT, at INTEGER NOT NULL, createdAt INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS offers (
        id TEXT PRIMARY KEY, beliefId TEXT NOT NULL REFERENCES beliefs(id),
        groupId TEXT NOT NULL, memberId TEXT NOT NULL,
        offeredAt INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('open', 'called', 'ignored')),
        basket TEXT NOT NULL, messageId TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS offers_member ON offers (memberId);
      -- One row per position an offer holds: a price offer's asset and direction, and every event leg's event and
      -- outcome, so a market offered by either kind of basket is never offered twice.
      CREATE TABLE IF NOT EXISTS offer_keys (
        offerId TEXT NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('price', 'event')), key TEXT NOT NULL, side TEXT NOT NULL,
        PRIMARY KEY (offerId, kind, key, side)
      ) STRICT;
    `);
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

  recordCard(id: string, messageId: number): void {
    this.db.prepare("UPDATE offers SET messageId = ? WHERE id = ?").run(String(messageId), id);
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
