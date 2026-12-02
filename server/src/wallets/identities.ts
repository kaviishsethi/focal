// Which member a chat identity belongs to. A member is their phone number, which keys their wallet
// (storage.ts) and is their iMessage handle, so an iMessage phone handle needs no binding. A Telegram
// user ID or an iMessage email handle is bound once, through a one-time setup link:
//   1. the identity calls with no wallet, and its setup link carries a token (issue)
//   2. the member signs in on the setup page, which sends the token to POST /api/setup/link
//   3. link spends the token and binds the identity to the signed-in member's phone handle
// A token is 128 random bits, works once, and expires after 15 minutes. Only its hash is stored.
import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { phoneHandle } from "../imessage/handle.ts";

export type ChatApp = "telegram" | "imessage";

const tokenLifetimeMs = 15 * 60_000;
const hash = (token: string) => createHash("sha256").update(token).digest("base64url");

export class ChatIdentities {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_link_tokens (
        token_hash TEXT PRIMARY KEY, app TEXT NOT NULL, handle TEXT NOT NULL, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS chat_identities (
        app TEXT NOT NULL, handle TEXT NOT NULL, member_handle TEXT NOT NULL, linked_at INTEGER NOT NULL,
        PRIMARY KEY (app, handle)
      ) STRICT;
    `);
  }

  /** True for an iMessage phone handle, which is its own member. */
  static isMember(app: ChatApp, handle: string): boolean {
    return app === "imessage" && phoneHandle.safeParse(handle).success;
  }

  /** The member (their phone handle) behind a chat identity, or undefined until it's bound. */
  member(app: ChatApp, handle: string): string | undefined {
    if (ChatIdentities.isMember(app, handle)) return handle;
    const row = this.db.prepare("SELECT member_handle FROM chat_identities WHERE app = ? AND handle = ?").get(app, handle);
    return row ? String(row.member_handle) : undefined;
  }

  /** A new one-time token for binding this identity. Spent and expired tokens are dropped here. */
  issue(app: ChatApp, handle: string, now: number): string {
    const token = randomBytes(16).toString("base64url");
    this.db.prepare("DELETE FROM chat_link_tokens WHERE expires_at <= ?").run(now);
    this.db.prepare("INSERT INTO chat_link_tokens (token_hash, app, handle, expires_at) VALUES (?, ?, ?, ?)")
      .run(hash(token), app, handle, now + tokenLifetimeMs);
    return token;
  }

  /**
   * Spends a token and binds its identity to the member, replacing any earlier binding. False when
   * the token is unknown, already spent or expired.
   */
  link(token: string, memberHandle: string, now: number): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("DELETE FROM chat_link_tokens WHERE token_hash = ? AND expires_at > ? RETURNING app, handle")
        .get(hash(token), now);
      if (row) this.db.prepare(`
        INSERT INTO chat_identities (app, handle, member_handle, linked_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (app, handle) DO UPDATE SET member_handle = excluded.member_handle, linked_at = excluded.linked_at
      `).run(String(row.app), String(row.handle), memberHandle, now);
      this.db.exec("COMMIT");
      return row !== undefined;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
