// Who is in each group, what Bluff calls them, and each call's progress.
//
// A member's name comes from Bluff's own record, never from the model: the name from setup (on
// their wallet record), else the one they gave with "call me sam", else the transport's fallback
// ("…1234" on iMessage).
import type { DatabaseSync } from "node:sqlite";
import type { WalletStorage } from "../wallets/storage.ts";
import type { GroupMember } from "./bills.ts";

/**
 * What became of a call. Only "done", "ambiguous" and a claimed call still in flight (no outcome yet)
 * mean the member is in.
 */
export type CallOutcome =
  | "done" | "ambiguous" | "insufficient_funds" | "below_minimum" | "failed"
  | "already_in" | "expired" | "too_big" | "no_wallet" | "paused"
  /** A plain call, fade or 👍: Bluff asked how much. */
  | "no_amount";

/** A call claimed under a confirmation but never finished, because the process stopped in between. */
export interface UnfinishedCall {
  offerId: string;
  /** The member's phone handle, which the confirmation is under. */
  handle: string;
  confirmationId: number;
  amountMicros: bigint;
}

const holding = "(outcome IN ('done', 'ambiguous') OR (outcome IS NULL AND confirmation_id IS NOT NULL))";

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
        event_id TEXT PRIMARY KEY, offer_id TEXT NOT NULL, handle TEXT NOT NULL, outcome TEXT, at INTEGER NOT NULL,
        confirmation_id INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS chat_calls_member ON chat_calls (offer_id, handle);
    `);
    const columns = db.prepare("SELECT name FROM pragma_table_info('chat_calls')").all().map((c) => c.name);
    if (!columns.includes("confirmation_id")) db.exec("ALTER TABLE chat_calls ADD COLUMN confirmation_id INTEGER");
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
   * Whether this chat event was already handled. A call the process stopped in the middle of comes
   * back as unfinished, to be finished under its confirmation.
   */
  seenCall(eventId: string): { unfinished?: UnfinishedCall } | undefined {
    const select = this.db.prepare(`
      SELECT c.offer_id, c.handle, c.outcome, c.confirmation_id, m.amount_micros FROM chat_calls c
      LEFT JOIN money_confirmations m ON m.id = c.confirmation_id WHERE c.event_id = ?
    `);
    select.setReadBigInts(true);
    const row = select.get(eventId);
    if (!row) return;
    if (row.outcome !== null || row.confirmation_id === null || row.amount_micros === null) return {};
    return { unfinished: {
      offerId: String(row.offer_id), handle: String(row.handle), confirmationId: Number(row.confirmation_id),
      amountMicros: BigInt(row.amount_micros as bigint),
    } };
  }

  /** Whether the member holds a basket from this card, or has a call on it in flight. */
  holds(offerId: string, handle: string): boolean {
    return this.db.prepare(`SELECT 1 FROM chat_calls WHERE offer_id = ? AND handle = ? AND ${holding}`).get(offerId, handle) !== undefined;
  }

  /** Who holds (or has in flight) each of these offers, oldest call first, each handle once. */
  holders(offerIds: readonly string[]): string[] {
    const select = this.db.prepare(`SELECT handle FROM chat_calls WHERE offer_id = ? AND ${holding} ORDER BY at, rowid`);
    return [...new Set(offerIds.flatMap((offerId) => select.all(offerId).map((row) => String(row.handle))))];
  }

  /** Whether the member holds (or has in flight) any of these offers: a card and its variants. */
  holdsAny(offerIds: readonly string[], handle: string): boolean {
    return offerIds.some((offerId) => this.holds(offerId, handle));
  }

  /** Records a call that stopped before any confirmation, once per chat event. */
  refuseCall(eventId: string, offerId: string, handle: string, outcome: CallOutcome, at: number): void {
    this.db.prepare(`
      INSERT INTO chat_calls (event_id, offer_id, handle, outcome, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(eventId, offerId, handle, outcome, at);
  }

  /**
   * Claims the call for this chat event and records the member's confirmation (`confirm`, which
   * joins this transaction) together, so a crash leaves both or neither. "already_in" when the
   * member holds this card already, or any of `related` (the card and its variants: a member holds
   * one basket per card, whichever side or leg); then nothing is confirmed.
   */
  claimCall(
    eventId: string, offerId: string, handle: string, at: number, confirm: () => number, related: readonly string[] = [offerId],
  ): { confirmationId: number } | "seen" | "already_in" {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let result: { confirmationId: number } | "seen" | "already_in";
      if (this.db.prepare("SELECT 1 FROM chat_calls WHERE event_id = ?").get(eventId)) {
        result = "seen";
      } else if (this.holdsAny([offerId, ...related], handle)) {
        this.refuseCall(eventId, offerId, handle, "already_in", at);
        result = "already_in";
      } else {
        const confirmationId = confirm();
        this.db.prepare("INSERT INTO chat_calls (event_id, offer_id, handle, outcome, at, confirmation_id) VALUES (?, ?, ?, NULL, ?, ?)")
          .run(eventId, offerId, handle, at, confirmationId);
        result = { confirmationId };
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
