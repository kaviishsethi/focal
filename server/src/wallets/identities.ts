// Which member a chat identity belongs to. A member is their phone number, which keys their wallet
// (storage.ts) and is their iMessage handle: Privy's SMS sign-in proves it, so an iMessage phone handle
// needs no binding and never gets a token. A Telegram user ID or an iMessage email handle is bound once,
// and only with proof that the member controls it, delivered privately:
//   - an iMessage email gets a "web" token in a 1:1 iMessage to that handle (the loop's sendSetup)
//   - a Telegram user gets a "start" token in a deep link; only that user's own /start in their private
//     chat with the bot redeems it (redeemStart), for a "web" token sent back in that private chat
//   - the setup page shows whose identity a web token is for (describe) and binds it (link) only on the
//     member's explicit confirm, to the signed-in member's phone handle
// A token is 128 random bits, works once, and expires after 15 minutes. Only its hash is stored.
// Issuing a token deletes every older one for that identity, so a superseded link is dead.
import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { phoneHandle } from "../imessage/handle.ts";

export type ChatApp = "telegram" | "imessage";
export type TokenKind = "start" | "web";

const tokenLifetimeMs = 15 * 60_000;
const hash = (token: string) => createHash("sha256").update(token).digest("base64url");

export class ChatIdentities {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_link_tokens (
        token_hash TEXT PRIMARY KEY, app TEXT NOT NULL, handle TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('start', 'web')), expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS chat_link_tokens_identity ON chat_link_tokens (app, handle);
      CREATE TABLE IF NOT EXISTS chat_identities (
        app TEXT NOT NULL, handle TEXT NOT NULL, member_handle TEXT NOT NULL, linked_at INTEGER NOT NULL,
        PRIMARY KEY (app, handle)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS chat_identities_member ON chat_identities (member_handle);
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

  /** The chat identity most recently bound to a member (their phone handle) in this app, or undefined. */
  handleOf(app: ChatApp, memberHandle: string): string | undefined {
    const row = this.db.prepare("SELECT handle FROM chat_identities WHERE app = ? AND member_handle = ? ORDER BY linked_at DESC LIMIT 1")
      .get(app, memberHandle);
    return row ? String(row.handle) : undefined;
  }

  /**
   * A new one-time token for binding this identity, replacing every older one for it. An iMessage
   * phone handle is its own member and never gets one. Expired tokens are dropped here too.
   */
  issue(app: ChatApp, handle: string, now: number, kind: TokenKind): string {
    if (ChatIdentities.isMember(app, handle)) throw new Error("An iMessage phone handle needs no token");
    return this.transaction(() => this.insert(app, handle, now, kind));
  }

  /**
   * Telegram's /start with a start token, from `handle`, the user who sent it. Only the user the
   * token was issued for redeems it: it's spent, and a web token for the same user is returned. For
   * anyone else, or a token that's unknown, spent or expired, undefined, and nothing changes.
   */
  redeemStart(app: ChatApp, token: string, handle: string, now: number): string | undefined {
    return this.transaction(() => {
      const row = this.db.prepare(`
        DELETE FROM chat_link_tokens WHERE token_hash = ? AND app = ? AND handle = ? AND kind = 'start' AND expires_at > ?
        RETURNING handle
      `).get(hash(token), app, handle, now);
      return row ? this.insert(app, handle, now, "web") : undefined;
    });
  }

  /** The identity a live web token is for, without spending it, so the page can ask before binding. */
  describe(token: string, now: number): { app: ChatApp; handle: string } | undefined {
    const row = this.db.prepare("SELECT app, handle FROM chat_link_tokens WHERE token_hash = ? AND kind = 'web' AND expires_at > ?")
      .get(hash(token), now);
    return row ? { app: String(row.app) as ChatApp, handle: String(row.handle) } : undefined;
  }

  /**
   * Spends a web token and binds its identity to the member, replacing any earlier binding. False when
   * the token is unknown, already spent, superseded or expired.
   */
  link(token: string, memberHandle: string, now: number): boolean {
    return this.transaction(() => {
      const row = this.db.prepare(`
        DELETE FROM chat_link_tokens WHERE token_hash = ? AND kind = 'web' AND expires_at > ? RETURNING app, handle
      `).get(hash(token), now);
      if (row) this.db.prepare(`
        INSERT INTO chat_identities (app, handle, member_handle, linked_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (app, handle) DO UPDATE SET member_handle = excluded.member_handle, linked_at = excluded.linked_at
      `).run(String(row.app), String(row.handle), memberHandle, now);
      return row !== undefined;
    });
  }

  /**
   * Drops every binding to these members, so those chat identities must be verified again. Joins the
   * caller's transaction when there is one.
   */
  retire(memberHandles: readonly string[]): void {
    const drop = this.db.prepare("DELETE FROM chat_identities WHERE member_handle = ?");
    for (const memberHandle of memberHandles) drop.run(memberHandle);
  }

  private insert(app: ChatApp, handle: string, now: number, kind: TokenKind): string {
    const token = randomBytes(16).toString("base64url");
    this.db.prepare("DELETE FROM chat_link_tokens WHERE expires_at <= ? OR (app = ? AND handle = ?)").run(now, app, handle);
    this.db.prepare("INSERT INTO chat_link_tokens (token_hash, app, handle, kind, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(hash(token), app, handle, kind, now + tokenLifetimeMs);
    return token;
  }

  /** Runs inside the caller's open transaction, or in its own BEGIN IMMEDIATE when there isn't one. */
  private transaction<T>(work: () => T): T {
    if ((this.db as DatabaseSync & { isTransaction?: boolean }).isTransaction) return work();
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
