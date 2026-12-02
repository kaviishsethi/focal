import type { DatabaseSync } from "node:sqlite";
import type { ChatEvent, ParsedEvent } from "./events.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
const pairLimit = 30;
/**
 * Sends a minute from the line across every chat. Linq limits each pair to 30 a minute, and with no
 * participant list a chat's recipients may be incomplete, so the line as a whole stays under one pair's limit.
 */
const lineSendLimit = 30;
const lineLimit = 7_000;
/** Linq retries a delivery for up to 30 minutes; dedupe rows are kept 30 minutes past that. */
const dedupeRetentionMs = 60 * minute;
/** Processed and failed inbox events are kept for a week. */
const inboxRetentionMs = 7 * day;

export interface InboxEvent {
  seq: number;
  eventId: string;
  chatId: string;
  event: ChatEvent;
  attempts: number;
  nextAt: number;
}

export class IMessageStorage {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS linq_webhook_events (event_id TEXT PRIMARY KEY, received_at INTEGER) STRICT;
      CREATE TABLE IF NOT EXISTS linq_inbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, chat_id TEXT NOT NULL,
        event TEXT NOT NULL, received_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed')),
        attempts INTEGER NOT NULL, next_at INTEGER NOT NULL, finished_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS linq_inbox_pending ON linq_inbox (state, chat_id, seq);
      CREATE TABLE IF NOT EXISTS imessage_members (
        handle TEXT PRIMARY KEY, display_name TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS linq_line_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, line TEXT NOT NULL, at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS linq_line_window ON linq_line_messages (line, at);
      CREATE INDEX IF NOT EXISTS linq_line_retention ON linq_line_messages (at);
      CREATE TABLE IF NOT EXISTS linq_pair_messages (
        id INTEGER NOT NULL REFERENCES linq_line_messages(id) ON DELETE CASCADE,
        line TEXT NOT NULL, recipient TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (id, recipient)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS linq_pair_window ON linq_pair_messages (line, recipient, at);
      CREATE INDEX IF NOT EXISTS linq_pair_retention ON linq_pair_messages (at);
    `);
    const columns = db.prepare("SELECT name FROM pragma_table_info('linq_webhook_events')").all().map((c) => c.name);
    if (!columns.includes("received_at")) db.exec("ALTER TABLE linq_webhook_events ADD COLUMN received_at INTEGER");
  }

  /**
   * Dedupes a verified webhook and, in the same transaction, stores its event in the inbox to be
   * processed after the 200. Bluff's own events are deduped but never stored. False for a repeat.
   */
  acceptEvent(eventId: string, parsed: ParsedEvent | undefined, now = Date.now()): boolean {
    return this.transaction(() => {
      const { changes } = this.db.prepare(
        "INSERT INTO linq_webhook_events (event_id, received_at) VALUES (?, ?) ON CONFLICT DO NOTHING",
      ).run(eventId, now);
      if (changes === 0) return false;
      // An event ID still in the inbox (kept a week) is a late repeat: it was counted the first time.
      if (this.db.prepare("SELECT 1 FROM linq_inbox WHERE event_id = ?").get(eventId)) return false;
      if (!parsed) return true;
      const { event, memberHandle, receivingLine, fromMe } = parsed;
      if (memberHandle !== undefined) {
        this.db.prepare("INSERT INTO imessage_members (handle) VALUES (?) ON CONFLICT DO NOTHING").run(memberHandle);
      }
      if (receivingLine !== undefined && !fromMe) {
        this.prune(now);
        const sentAt = event.type === "message.received" ? event.sentAt : null;
        const at = Math.min(sentAt ?? now, now);
        if (at > now - day) this.addLineMessage(receivingLine, at);
      }
      if (fromMe) return true;
      return this.db.prepare(`
        INSERT INTO linq_inbox (event_id, chat_id, event, received_at, state, attempts, next_at)
        VALUES (?, ?, ?, ?, 'pending', 0, ?) ON CONFLICT DO NOTHING
      `).run(eventId, event.chatId, JSON.stringify(event), now, now).changes === 1;
    });
  }

  /** Chats with events waiting, each with the time its next event is due. */
  pendingChats(): { chatId: string; nextAt: number }[] {
    return this.db.prepare(`
      SELECT chat_id, next_at FROM linq_inbox AS head WHERE state = 'pending'
      AND seq = (SELECT MIN(seq) FROM linq_inbox WHERE state = 'pending' AND chat_id = head.chat_id)
    `).all().map((row) => ({ chatId: String(row.chat_id), nextAt: Number(row.next_at) }));
  }

  /** The chat's oldest waiting event: events are processed in order, per chat. */
  nextEvent(chatId: string): InboxEvent | undefined {
    const row = this.db.prepare(`
      SELECT seq, event_id, chat_id, event, attempts, next_at FROM linq_inbox
      WHERE state = 'pending' AND chat_id = ? ORDER BY seq LIMIT 1
    `).get(chatId);
    return row && {
      seq: Number(row.seq), eventId: String(row.event_id), chatId: String(row.chat_id),
      event: JSON.parse(String(row.event)) as ChatEvent, attempts: Number(row.attempts), nextAt: Number(row.next_at),
    };
  }

  finishEvent(seq: number, state: "done" | "failed", at: number): void {
    this.db.prepare("UPDATE linq_inbox SET state = ?, finished_at = ? WHERE seq = ?").run(state, at, seq);
  }

  retryEvent(seq: number, attempts: number, nextAt: number): void {
    this.db.prepare("UPDATE linq_inbox SET attempts = ?, next_at = ? WHERE seq = ?").run(attempts, nextAt, seq);
  }

  pruneInbox(now: number): void {
    this.db.prepare("DELETE FROM linq_inbox WHERE state != 'pending' AND finished_at <= ?").run(now - inboxRetentionMs);
    this.db.prepare("DELETE FROM linq_webhook_events WHERE received_at IS NULL OR received_at <= ?")
      .run(now - dedupeRetentionMs);
  }

  reserveSend(line: string, recipients: readonly string[], now: number): { id: number | bigint } | { retryAt: number } {
    return this.transaction(() => {
      this.prune(now);
      const lineWindow = this.db.prepare(`
        SELECT at FROM linq_line_messages WHERE line = ? ORDER BY at DESC LIMIT 1 OFFSET ?
      `).get(line, lineLimit - 1);
      let retryAt = lineWindow ? Number(lineWindow.at) + day : now;
      // Each send has a pair row per recipient (at least one), so distinct IDs are the line's sends.
      const lineSends = this.db.prepare(`
        SELECT at FROM (SELECT DISTINCT id, at FROM linq_pair_messages WHERE line = ?) ORDER BY at DESC LIMIT 1 OFFSET ?
      `).get(line, lineSendLimit - 1);
      if (lineSends) retryAt = Math.max(retryAt, Number(lineSends.at) + minute);

      const pairWindow = this.db.prepare(`
        SELECT at FROM linq_pair_messages WHERE line = ? AND recipient = ? ORDER BY at DESC LIMIT 1 OFFSET ?
      `);
      for (const recipient of recipients) {
        const row = pairWindow.get(line, recipient, pairLimit - 1);
        if (row) retryAt = Math.max(retryAt, Number(row.at) + minute);
      }
      if (retryAt > now) return { retryAt };

      const id = this.addLineMessage(line, now);
      const insertPair = this.db.prepare("INSERT INTO linq_pair_messages VALUES (?, ?, ?, ?)");
      for (const recipient of recipients) insertPair.run(id, line, recipient, now);
      return { id };
    });
  }

  releaseSend(id: number | bigint): void {
    this.db.prepare("DELETE FROM linq_line_messages WHERE id = ?").run(id);
  }

  private addLineMessage(line: string, at: number): number | bigint {
    return this.db.prepare("INSERT INTO linq_line_messages (line, at) VALUES (?, ?)").run(line, at).lastInsertRowid;
  }

  private prune(now: number): void {
    this.db.prepare("DELETE FROM linq_pair_messages WHERE at <= ?").run(now - minute);
    this.db.prepare("DELETE FROM linq_line_messages WHERE at <= ?").run(now - day);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
