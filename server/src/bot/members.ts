// Who is in each group, what Bluff calls them, and each call's progress.
//
// A member's name comes from Bluff's own record, never from the model: the name from setup (on
// their wallet record), else the one they gave with "call me sam", else the transport's fallback
// ("…1234" on iMessage).
import type { DatabaseSync } from "node:sqlite";
import type { WalletStorage } from "../wallets/storage.ts";
import type { GroupMember } from "./splits.ts";

/** What became of a call. Only "done", "ambiguous" and a call still in flight (null) mean the member is in. */
export type CallOutcome =
  | "done" | "ambiguous" | "insufficient_funds" | "below_minimum" | "failed"
  | "already_in" | "expired" | "too_big" | "no_wallet" | "paused";

export class ChatMembers {
  private readonly db: DatabaseSync;
  private readonly wallets: Pick<WalletStorage, "member" | "setDisplayName">;

  constructor(db: DatabaseSync, wallets: Pick<WalletStorage, "member" | "setDisplayName">) {
    this.db = db;
    this.wallets = wallets;
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_members (
        group_id TEXT NOT NULL, handle TEXT NOT NULL, fallback TEXT NOT NULL, seen_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, handle)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS member_names (
        handle TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS chat_calls (
        event_id TEXT PRIMARY KEY, offer_id TEXT NOT NULL, handle TEXT NOT NULL, outcome TEXT, at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS chat_calls_member ON chat_calls (offer_id, handle);
    `);
  }

  see(groupId: string, handle: string, fallback: string, at: number): void {
    this.db.prepare(`
      INSERT INTO chat_members (group_id, handle, fallback, seen_at) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET fallback = excluded.fallback, seen_at = excluded.seen_at
    `).run(groupId, handle, fallback, at);
  }

  leave(groupId: string, handle: string): void {
    this.db.prepare("DELETE FROM chat_members WHERE group_id = ? AND handle = ?").run(groupId, handle);
  }

  handles(groupId: string): string[] {
    return this.db.prepare("SELECT handle FROM chat_members WHERE group_id = ? ORDER BY handle")
      .all(groupId).map(({ handle }) => String(handle));
  }

  list(groupId: string): GroupMember[] {
    return this.db.prepare("SELECT handle, fallback FROM chat_members WHERE group_id = ? ORDER BY handle")
      .all(groupId).map(({ handle, fallback }) => ({ handle: String(handle), name: this.name(String(handle), String(fallback)) }));
  }

  name(handle: string, fallback: string): string {
    const chosen = this.db.prepare("SELECT name FROM member_names WHERE handle = ?").get(handle);
    return this.wallets.member(handle)?.displayName ?? (chosen ? String(chosen.name) : fallback);
  }

  /** "call me sam": a name that already passed displayName() from the setup API. */
  setName(handle: string, name: string, at: number): void {
    this.db.prepare(`
      INSERT INTO member_names (handle, name, updated_at) VALUES (?, ?, ?)
      ON CONFLICT DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at
    `).run(handle, name, at);
    if (this.wallets.member(handle)) this.wallets.setDisplayName(handle, name, at);
  }

  /**
   * Starts a call, once per chat event. "seen" is a redelivered event, which does nothing again.
   * "already_in" is a member who holds a basket from this card, or has a call on it in flight.
   */
  beginCall(eventId: string, offerId: string, handle: string, at: number): "new" | "seen" | "already_in" {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let result: "new" | "seen" | "already_in";
      if (this.db.prepare("SELECT 1 FROM chat_calls WHERE event_id = ?").get(eventId)) {
        result = "seen";
      } else {
        const holding = this.db.prepare(`
          SELECT 1 FROM chat_calls WHERE offer_id = ? AND handle = ? AND (outcome IS NULL OR outcome IN ('done', 'ambiguous'))
        `).get(offerId, handle);
        result = holding ? "already_in" : "new";
        this.db.prepare("INSERT INTO chat_calls (event_id, offer_id, handle, outcome, at) VALUES (?, ?, ?, ?, ?)")
          .run(eventId, offerId, handle, holding ? "already_in" : null, at);
      }
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** A call's outcome: null while it's in flight (or was, when the process stopped), undefined for no such call. */
  callOutcome(eventId: string): CallOutcome | null | undefined {
    const row = this.db.prepare("SELECT outcome FROM chat_calls WHERE event_id = ?").get(eventId);
    return row ? (row.outcome as CallOutcome | null) : undefined;
  }

  finishCall(eventId: string, outcome: CallOutcome): void {
    this.db.prepare("UPDATE chat_calls SET outcome = ? WHERE event_id = ?").run(outcome, eventId);
  }
}
