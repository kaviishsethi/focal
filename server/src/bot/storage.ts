import type { DatabaseSync } from "node:sqlite";
import { config, offerKey } from "../basket/index.ts";
import type { Basket, Belief, PastOffer } from "../basket/index.ts";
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
        groupId TEXT NOT NULL, memberId TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('price', 'event')),
        key TEXT NOT NULL, side TEXT NOT NULL,
        offeredAt INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('open', 'called', 'ignored')),
        basket TEXT NOT NULL, messageId TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS offers_member ON offers (memberId);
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

  history(memberId: string): PastOffer[] {
    const rows = this.db.prepare(`
      SELECT kind, key, side, offeredAt, status FROM offers WHERE memberId = ?
    `).all(memberId) as unknown as { kind: string; key: string; side: string; offeredAt: number; status: PastOffer["status"] }[];
    return rows.map(({ kind, key, side, offeredAt, status }) => kind === "price"
      ? { kind, symbol: key, direction: side === "down" ? "down" : "up", offeredAt, status }
      : { kind: "event", eventId: key, outcome: side === "no" ? "no" : "yes", offeredAt, status });
  }

  reserveOffer(id: string, basket: Basket): void {
    const { belief, offeredAt } = basket;
    const offer = offerKey(basket);
    // An event offer's side is its leg's outcome, so repeats follow the position rather than the stance.
    const [key, side] = offer.kind === "price" ? [offer.symbol, offer.direction] : [offer.eventId, offer.outcome];
    this.db.prepare(`
      INSERT INTO offers (id, beliefId, groupId, memberId, kind, key, side, offeredAt, status, basket)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `).run(id, belief.id, belief.groupId, belief.memberId, offer.kind, key, side, offeredAt,
      JSON.stringify(basket, (_key, value) => typeof value === "bigint" ? value.toString() : value));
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
    this.db.prepare("UPDATE offers SET status = 'ignored' WHERE status = 'open' AND offeredAt < ?")
      .run(now - config.offerLifetimeMs);
  }
}
