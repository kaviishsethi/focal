// What iMessage through messages.dev keeps in SQLite: the deduped, durable webhook inbox; every
// message's GUID against its msg_ ID (and Bluff's own against the outbox item they were sent from);
// whether each chat is a group (and whether messages.dev said so, or it was only assumed); and the API requests made
// in the last hour.
import type { DatabaseSync } from "node:sqlite";
import type { ChatEvent, LineMessage, ParsedEvent } from "./events.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
/** messages.dev doesn't document its redelivery; dedupe rows are kept an hour, and the inbox catches later repeats. */
const dedupeRetentionMs = hour;
/** Processed and failed inbox events, and the line's message IDs, are kept for a week. */
const retentionMs = 7 * day;
/** messages.dev allows 1,000 API requests an hour per key. */
export const hourlyRequests = 1_000;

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
      CREATE TABLE IF NOT EXISTS imessage_webhook_events (event_id TEXT PRIMARY KEY, received_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS imessage_inbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, chat_id TEXT NOT NULL,
        event TEXT NOT NULL, received_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed')),
        attempts INTEGER NOT NULL, next_at INTEGER NOT NULL, finished_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS imessage_inbox_pending ON imessage_inbox (state, chat_id, seq);
      CREATE TABLE IF NOT EXISTS imessage_members (
        handle TEXT PRIMARY KEY, display_name TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS imessage_messages (
        message_id TEXT PRIMARY KEY, guid TEXT NOT NULL, chat_id TEXT NOT NULL, from_me INTEGER NOT NULL,
        outbox_id TEXT UNIQUE, sent_at INTEGER NOT NULL, received_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS imessage_messages_guid ON imessage_messages (guid);
      CREATE INDEX IF NOT EXISTS imessage_messages_retention ON imessage_messages (received_at);
      CREATE TABLE IF NOT EXISTS imessage_message_aliases (
        guid TEXT PRIMARY KEY, message_id TEXT NOT NULL, received_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS imessage_message_aliases_retention ON imessage_message_aliases (received_at);
      CREATE TABLE IF NOT EXISTS imessage_chats (chat_id TEXT PRIMARY KEY, is_group INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS imessage_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS imessage_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS imessage_requests_window ON imessage_requests (at);
    `);
    // verified: 1 when messages.dev answered for the chat; NULL when it was assumed a group (not among its newest
    // chats), or recorded before this column. The group's tab changes nothing until a chat is verified.
    const chatColumns = db.prepare("SELECT name FROM pragma_table_info('imessage_chats')").all().map((c) => c.name);
    if (!chatColumns.includes("verified")) db.exec("ALTER TABLE imessage_chats ADD COLUMN verified INTEGER");
    if (!chatColumns.includes("raw_chat_id")) db.exec("ALTER TABLE imessage_chats ADD COLUMN raw_chat_id TEXT");
  }

  /**
   * Records a verified delivery and, in the same transaction, stores its event in the inbox to be
   * processed after the 200. A message's IDs are kept even for Bluff's own, which are deduped but never
   * stored for processing. False for a repeat.
   */
  acceptEvent({ eventId, event, message, memberHandle }: ParsedEvent, now = Date.now()): boolean {
    return this.transaction(() => {
      if (message) {
        this.db.prepare(`
          INSERT INTO imessage_messages (message_id, guid, chat_id, from_me, outbox_id, sent_at, received_at)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
        `).run(message.messageId, message.guid, message.chatId, message.fromMe ? 1 : 0, message.outboxId ?? null,
          message.sentAt, now);
      }
      const { changes } = this.db.prepare(
        "INSERT INTO imessage_webhook_events (event_id, received_at) VALUES (?, ?) ON CONFLICT DO NOTHING",
      ).run(eventId, now);
      if (changes === 0) return false;
      // An event ID still in the inbox (kept a week) is a late repeat: it was counted the first time.
      if (this.db.prepare("SELECT 1 FROM imessage_inbox WHERE event_id = ?").get(eventId)) return false;
      if (memberHandle !== undefined) {
        this.db.prepare("INSERT INTO imessage_members (handle) VALUES (?) ON CONFLICT DO NOTHING").run(memberHandle);
      }
      if (!event) return true;
      return this.db.prepare(`
        INSERT INTO imessage_inbox (event_id, chat_id, event, received_at, state, attempts, next_at)
        VALUES (?, ?, ?, ?, 'pending', 0, ?) ON CONFLICT DO NOTHING
      `).run(eventId, event.chatId, JSON.stringify(event), now, now).changes === 1;
    });
  }

  /** Chats with events waiting, each with the time its next event is due. */
  pendingChats(): { chatId: string; nextAt: number }[] {
    return this.db.prepare(`
      SELECT chat_id, next_at FROM imessage_inbox AS head WHERE state = 'pending'
      AND seq = (SELECT MIN(seq) FROM imessage_inbox WHERE state = 'pending' AND chat_id = head.chat_id)
    `).all().map((row) => ({ chatId: String(row.chat_id), nextAt: Number(row.next_at) }));
  }

  /** The chat's oldest waiting event: events are processed in order, per chat. */
  nextEvent(chatId: string): InboxEvent | undefined {
    const row = this.db.prepare(`
      SELECT seq, event_id, chat_id, event, attempts, next_at FROM imessage_inbox
      WHERE state = 'pending' AND chat_id = ? ORDER BY seq LIMIT 1
    `).get(chatId);
    return row && {
      seq: Number(row.seq), eventId: String(row.event_id), chatId: String(row.chat_id),
      event: JSON.parse(String(row.event)) as ChatEvent, attempts: Number(row.attempts), nextAt: Number(row.next_at),
    };
  }

  finishEvent(seq: number, state: "done" | "failed", at: number): void {
    this.db.prepare("UPDATE imessage_inbox SET state = ?, finished_at = ? WHERE seq = ?").run(state, at, seq);
  }

  retryEvent(seq: number, attempts: number, nextAt: number): void {
    this.db.prepare("UPDATE imessage_inbox SET attempts = ?, next_at = ? WHERE seq = ?").run(attempts, nextAt, seq);
  }

  /** Removes a dedupe row when transient processing failed so catch-up or retry can redeliver the event. */
  unacceptEvent(eventId: string): void {
    this.db.prepare("DELETE FROM imessage_webhook_events WHERE event_id = ?").run(eventId);
  }

  /** Maps an extra Apple GUID (late echo or companion attachment bubble) onto an existing stored message_id. */
  aliasMessageGuid(guid: string, messageId: string, now = Date.now()): void {
    this.db.prepare(`
      INSERT INTO imessage_message_aliases (guid, message_id, received_at) VALUES (?, ?, ?)
      ON CONFLICT(guid) DO UPDATE SET message_id = excluded.message_id, received_at = excluded.received_at
    `).run(guid, messageId, now);
  }

  getState(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM imessage_state WHERE key = ?").get(key);
    return row ? String(row.value) : undefined;
  }

  setState(key: string, value: string): void {
    this.db.prepare("INSERT INTO imessage_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  pruneInbox(now: number): void {
    this.db.prepare("DELETE FROM imessage_inbox WHERE state != 'pending' AND finished_at <= ?").run(now - retentionMs);
    this.db.prepare("DELETE FROM imessage_webhook_events WHERE received_at <= ?").run(now - dedupeRetentionMs);
    this.db.prepare("DELETE FROM imessage_messages WHERE received_at <= ?").run(now - retentionMs);
    this.db.prepare("DELETE FROM imessage_message_aliases WHERE received_at <= ?").run(now - retentionMs);
  }

  /** The message Bluff's outbox item became, once messages.dev's message.sent has arrived. */
  sentMessage(outboxId: string): LineMessage | undefined {
    const row = this.db.prepare(`
      SELECT message_id, guid, chat_id, outbox_id, sent_at FROM imessage_messages WHERE outbox_id = ? AND from_me = 1
    `).get(outboxId);
    return row && {
      messageId: String(row.message_id), guid: String(row.guid), chatId: String(row.chat_id), fromMe: true,
      outboxId: String(row.outbox_id), sentAt: Number(row.sent_at),
    };
  }

  /** A message's msg_ ID from its GUID, alias GUID, or msg_ ID, and whether focal sent it; undefined when unseen. */
  lineMessage(id: string): { messageId: string; fromMe: boolean } | undefined {
    const row = this.db.prepare(`
      SELECT message_id, from_me FROM imessage_messages WHERE message_id = ? OR guid = ? ORDER BY message_id = ? DESC LIMIT 1
    `).get(id, id, id);
    if (row) return { messageId: String(row.message_id), fromMe: row.from_me === 1 };
    const alias = this.db.prepare(`
      SELECT m.message_id, m.from_me FROM imessage_message_aliases a
      JOIN imessage_messages m ON m.message_id = a.message_id
      WHERE a.guid = ? LIMIT 1
    `).get(id);
    return alias && { messageId: String(alias.message_id), fromMe: alias.from_me === 1 };
  }

  isGroup(chatId: string): boolean | undefined {
    const row = this.db.prepare("SELECT is_group FROM imessage_chats WHERE chat_id = ?").get(chatId);
    return row && row.is_group === 1;
  }

  /** Records whether a chat is a group and optionally its raw Photon chatId ("iMessage;+;chat...") for restarts. */
  setGroup(chatId: string, isGroup: boolean, verified = true, rawChatId?: string): void {
    this.db.prepare(`
      INSERT INTO imessage_chats (chat_id, is_group, verified, raw_chat_id) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET
        is_group = excluded.is_group,
        verified = excluded.verified,
        raw_chat_id = COALESCE(excluded.raw_chat_id, imessage_chats.raw_chat_id)
    `).run(chatId, isGroup ? 1 : 0, verified ? 1 : null, rawChatId ?? null);
  }

  rawChatId(chatId: string): string | undefined {
    const row = this.db.prepare("SELECT raw_chat_id FROM imessage_chats WHERE chat_id = ?").get(chatId);
    return row && row.raw_chat_id != null ? String(row.raw_chat_id) : undefined;
  }

  /** Whether messages.dev has said this chat is a group: true, false, or undefined while only assumed or unknown. */
  verifiedGroup(chatId: string): boolean | undefined {
    const row = this.db.prepare("SELECT is_group, verified FROM imessage_chats WHERE chat_id = ?").get(chatId);
    return row && row.verified === 1 ? row.is_group === 1 : undefined;
  }

  /**
   * Counts one API request against the key's hourly limit, or says when one is next allowed. `reserve`
   * requests are held back for sends: what a best-effort request (typing) may not use.
   */
  reserveRequest(now: number, reserve = 0): { retryAt: number } | undefined {
    return this.transaction(() => {
      this.db.prepare("DELETE FROM imessage_requests WHERE at <= ?").run(now - hour);
      const limit = hourlyRequests - reserve;
      const oldest = this.db.prepare("SELECT at FROM imessage_requests ORDER BY at DESC LIMIT 1 OFFSET ?").get(limit - 1);
      if (oldest) return { retryAt: Number(oldest.at) + hour };
      this.db.prepare("INSERT INTO imessage_requests (at) VALUES (?)").run(now);
      return undefined;
    });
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
