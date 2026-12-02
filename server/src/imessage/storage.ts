import type { DatabaseSync } from "node:sqlite";

const minute = 60_000;
const day = 24 * 60 * minute;
const pairLimit = 30;
const lineLimit = 7_000;

export class IMessageStorage {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS linq_webhook_events (event_id TEXT PRIMARY KEY) STRICT;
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
  }

  acceptEvent(eventId: string, memberHandle?: string, receivingLine?: string, sentAt?: number | null): boolean {
    return this.transaction(() => {
      const { changes } = this.db.prepare(
        "INSERT INTO linq_webhook_events VALUES (?) ON CONFLICT DO NOTHING",
      ).run(eventId);
      if (changes === 0) return false;
      if (memberHandle !== undefined) {
        this.db.prepare("INSERT INTO imessage_members (handle) VALUES (?) ON CONFLICT DO NOTHING").run(memberHandle);
      }
      if (receivingLine !== undefined) {
        const now = Date.now();
        this.prune(now);
        const at = Math.min(sentAt ?? now, now);
        if (at > now - day) this.addLineMessage(receivingLine, at);
      }
      return true;
    });
  }

  reserveSend(line: string, recipients: readonly string[], now: number): { id: number | bigint } | { retryAt: number } {
    return this.transaction(() => {
      this.prune(now);
      const lineWindow = this.db.prepare(`
        SELECT at FROM linq_line_messages WHERE line = ? ORDER BY at DESC LIMIT 1 OFFSET ?
      `).get(line, lineLimit - 1);
      let retryAt = lineWindow ? Number(lineWindow.at) + day : now;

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
