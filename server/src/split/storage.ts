import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { confirms, reactedTo, readbackWords, shareWords } from "./confirm.ts";
import { splitConfig } from "./config.ts";
import { paymentRequests } from "./pay.ts";
import type { PaymentRequest } from "./pay.ts";
import { allocate, applyIntent, StaleSplit, unresolved } from "./split.ts";
import type { ChatReaction, ShareConfirmation, Split, SplitIntent, SplitStatus } from "./types.ts";

export type StoredRequest = Omit<PaymentRequest, "url"> & {
  mint: string;
  createdAt: number;
  voidedAt: number | null;
  // Bluff's message carrying this member's line, once posted.
  messageId: string | null;
  confirmedAt: number | null;
  paidAt: number | null;
};

export interface StoredSplit {
  split: Split;
  status: SplitStatus;
  // Bluff's readback of the current revision, once posted. Cleared by any change, so a 👍 on an old one confirms nothing.
  readbackMessageId: string | null;
}

// split_closed: money is out, so the split can't change. A share is paid, or a Solana Pay link was handed out: that link
// pays the payer directly and can't be taken back.
export type ApplyResult = { split: Split; changed: boolean } | { rejection: "no_open_split" | "stale_split" | "split_closed" };

const big = "$bigint";
const encode = (split: Split) => JSON.stringify(split, (_, value) => (typeof value === "bigint" ? { [big]: String(value) } : value));
const decode = (data: string): Split => JSON.parse(data, (_, value) =>
  (value !== null && typeof value === "object" && typeof value[big] === "string" ? BigInt(value[big]) : value));

// The only layout this build opens. A database with any of these tables in another shape is refused, never migrated.
const schema = {
  splits: `
    id TEXT PRIMARY KEY, groupId TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
    readbackMessageId TEXT, data TEXT NOT NULL, updatedAt INTEGER NOT NULL`,
  payment_requests: `
    reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, groupId TEXT NOT NULL,
    memberId TEXT NOT NULL, inChat INTEGER NOT NULL, recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL,
    createdAt INTEGER NOT NULL, voidedAt INTEGER, messageId TEXT, confirmedAt INTEGER, paidAt INTEGER`,
  // Every message Bluff posted for a split: a readback of one revision, or one share's line. Never changed.
  posted_messages: `
    messageId TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, reference TEXT`,
} as const;

// A table's columns as SQLite reports them, one line per column: name, type, not null, primary key.
function layout(db: DatabaseSync, table: string): string {
  return db.prepare(`PRAGMA table_xinfo(${table})`).all()
    .map((column) => `${String(column.name)} ${String(column.type)} ${Number(column.notnull)} ${Number(column.pk)}`).join("\n");
}

// The split itself, its place in the confirmation order, and every reference ever issued. No money moves without the
// owner's confirmation in the chat:
// draft      a change, or the start, is stored; Bluff posts the readback of this revision (postReadback)
// confirmed  the payer 👍'd that readback or replied "yes" or "right" to it (confirmReadback)
// settling   the shares of that revision are open (openShares); each member confirms their own line (confirmShare)
// settled    every share of that revision is paid (markPaid)
// Any change to the split is a compare-and-set on its stored revision, and returns it to draft: the readback and every
// open share and confirmation of the old revision are void. Once a share is paid or a Solana Pay link is out, the split
// can't change. Every message Bluff posts is bound for good to the one readback revision or share it carries, so a
// reaction to it can never confirm anything else. References are voided, never deleted, so a later step can still match
// a payment on-chain to a request a change voided.
// Every method runs in its own BEGIN IMMEDIATE transaction, or inside the caller's when one is open.
export class SplitStorage {
  readonly db: DatabaseSync;

  // Opens the split tables, creating them in a database that has none. A database with any of them missing or in another
  // layout (an earlier build's) is refused whole, before anything is written.
  constructor(db: DatabaseSync) {
    this.db = db;
    this.transaction(() => {
      const tables = Object.keys(schema) as (keyof typeof schema)[];
      const present = tables.filter((table) => layout(db, table) !== "");
      if (present.length > 0) {
        const expected = new DatabaseSync(":memory:");
        try {
          for (const table of tables) expected.exec(`CREATE TABLE ${table} (${schema[table]}) STRICT`);
          if (present.length !== tables.length || tables.some((table) => layout(db, table) !== layout(expected, table))) {
            throw new Error("unknown split schema; this build only opens its own");
          }
        } finally {
          expected.close();
        }
      }
      for (const table of tables) db.exec(`CREATE TABLE IF NOT EXISTS ${table} (${schema[table]}) STRICT`);
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS splits_readback ON splits (readbackMessageId);
        CREATE INDEX IF NOT EXISTS payment_requests_split ON payment_requests (splitId);
        CREATE INDEX IF NOT EXISTS payment_requests_message ON payment_requests (messageId);
      `);
    });
  }

  // Stores a new split, in draft.
  create(split: Split, now: number): void {
    this.db.prepare("INSERT INTO splits (id, groupId, revision, status, data, updatedAt) VALUES (?, ?, ?, 'draft', ?, ?)")
      .run(split.id, split.groupId, split.revision, encode(split), now);
  }

  get(splitId: string): StoredSplit | undefined {
    const row = this.db.prepare("SELECT * FROM splits WHERE id = ?").get(splitId);
    return row && {
      split: decode(String(row.data)),
      status: String(row.status) as SplitStatus,
      readbackMessageId: row.readbackMessageId === null ? null : String(row.readbackMessageId),
    };
  }

  // Applies an intent to the stored split, only if it was read against the stored revision: an intent from an older
  // snapshot is stale even when applying it would make a newer revision. A change that changes nothing (a member who's
  // already in, the same bill) keeps the revision and every confirmation. A real change returns the split to draft.
  // Once a share is paid the split can't change.
  apply(splitId: string, intent: Exclude<SplitIntent, { kind: "none" | "start" }>, now: number): ApplyResult {
    return this.transaction(() => {
      const stored = this.get(splitId);
      if (!stored) return { rejection: "no_open_split" };
      if (stored.status === "settled" || this.moneyOut(splitId)) return { rejection: "split_closed" };
      if (intent.revision !== stored.split.revision) return { rejection: "stale_split" };
      const next = applyIntent(stored.split, intent);
      if (next === stored.split) return { split: next, changed: false };
      const { changes } = this.db.prepare(`
        UPDATE splits SET revision = ?, status = 'draft', readbackMessageId = NULL, data = ?, updatedAt = ?
        WHERE id = ? AND revision = ?
      `).run(next.revision, encode(next), now, splitId, stored.split.revision);
      if (changes !== 1) throw new StaleSplit("The split changed underneath");
      this.db.prepare("UPDATE payment_requests SET voidedAt = ? WHERE splitId = ? AND voidedAt IS NULL").run(now, splitId);
      return { split: next, changed: true };
    });
  }

  // Records Bluff's posted readback of `revision`. Only a draft with nothing open or unclaimed has one; a readback of a
  // revision that is no longer current is refused, and Bluff posts the current one instead. The message stays bound to
  // this revision: registering it again for the same revision is a retry, and for anything else is refused.
  postReadback(splitId: string, revision: number, messageId: string, now: number): void {
    this.transaction(() => {
      const stored = this.current(splitId, revision, "draft");
      if (unresolved(stored.split, allocate(stored.split))) throw new Error("The split still has open seats or unclaimed items");
      this.bind(messageId, splitId, revision, null);
      this.db.prepare("UPDATE splits SET readbackMessageId = ?, updatedAt = ? WHERE id = ?").run(messageId, now, splitId);
    });
  }

  // The payer's 👍 on the current readback, or their "yes" or "right" in reply to it, confirms the split. Anything
  // else, from anyone else, or on any other message, confirms nothing and returns undefined.
  confirmReadback(reaction: ChatReaction, now: number): StoredSplit | undefined {
    return this.transaction(() => {
      const posted = this.posted(reactedTo(reaction));
      if (!posted || posted.reference !== null) return undefined;
      const stored = this.get(posted.splitId);
      if (stored?.status !== "draft" || stored.split.revision !== posted.revision || stored.readbackMessageId !== posted.messageId) {
        return undefined;
      }
      if (!confirms(reaction, { messageId: stored.readbackMessageId, memberId: stored.split.payerId }, readbackWords)) return undefined;
      this.db.prepare("UPDATE splits SET status = 'confirmed', updatedAt = ? WHERE id = ?").run(now, stored.split.id);
      return { ...stored, status: "confirmed" };
    });
  }

  // Opens the shares of a confirmed revision, computed here from the stored split. They are the only requests that
  // can be issued, and only once per confirmation. `wallets` is Bluff's record of the members' wallets, fetched before
  // the call, with null for a member who has none (they pay by the Solana Pay link). It is copied before the
  // transaction starts, so no caller code runs inside it. The revision and status are compare-and-set as the split
  // moves on, so nothing is written for a split that changed since it was confirmed.
  openShares(splitId: string, revision: number, wallets: ReadonlyMap<string, string | null>, now: number): PaymentRequest[] {
    const known = new Map(wallets);
    return this.transaction(() => {
      const stored = this.current(splitId, revision, "confirmed");
      const requests = paymentRequests(stored.split, known);
      const { changes } = this.db.prepare("UPDATE splits SET status = ?, updatedAt = ? WHERE id = ? AND revision = ? AND status = 'confirmed'")
        .run(requests.length ? "settling" : "settled", now, splitId, revision);
      if (changes !== 1) throw new StaleSplit(`The split is not at revision ${revision} in confirmed`);
      const insert = this.db.prepare(`
        INSERT INTO payment_requests (reference, splitId, revision, groupId, memberId, inChat, recipient, mint, amount, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const request of requests) {
        insert.run(request.reference, request.splitId, request.revision, request.groupId, request.memberId,
          request.inChat ? 1 : 0, request.recipient, splitConfig.usdcMint, String(request.amount), now);
      }
      return requests;
    });
  }

  // Records Bluff's posted line for a member who confirms in the chat. The message stays bound to this share, and the
  // share to this message: the same pair again is a retry, and any other pairing is refused.
  postShareLine(reference: string, messageId: string): void {
    this.transaction(() => {
      const request = this.request(reference);
      if (!request || !request.inChat || !this.isCurrentShare(reference, request.revision)) {
        throw new StaleSplit("No open share with that reference");
      }
      if (request.messageId !== null && request.messageId !== messageId) throw new Error("That share's line is already posted");
      this.bind(messageId, request.splitId, request.revision, reference);
      this.db.prepare("UPDATE payment_requests SET messageId = ? WHERE reference = ?").run(messageId, reference);
    });
  }

  // A member's 👍 on their own line of the current revision, or their "pay" in reply to it. It returns the
  // confirmation once; anything else returns undefined.
  confirmShare(reaction: ChatReaction, now: number): ShareConfirmation | undefined {
    return this.transaction(() => {
      const posted = this.posted(reactedTo(reaction));
      const request = posted?.reference ? this.request(posted.reference) : undefined;
      if (!request?.messageId || request.messageId !== posted?.messageId || request.confirmedAt !== null) return undefined;
      if (!request.inChat || !this.isCurrentShare(request.reference, posted.revision)) return undefined;
      if (!confirms(reaction, { messageId: request.messageId, memberId: request.memberId }, shareWords)) return undefined;
      this.db.prepare("UPDATE payment_requests SET confirmedAt = ? WHERE reference = ?").run(now, request.reference);
      return { memberId: request.memberId, splitId: request.splitId, revision: request.revision, amount: request.amount };
    });
  }

  // Confirmed shares of the current revision not yet paid: what the transfer step may move, and nothing else.
  confirmations(splitId: string): ShareConfirmation[] {
    const stored = this.get(splitId);
    if (stored?.status !== "settling") return [];
    return this.openRequests(splitId)
      .filter((request) => request.inChat && request.confirmedAt !== null && request.paidAt === null)
      .map(({ memberId, revision, amount }) => ({ memberId, splitId, revision, amount }));
  }

  // True while `reference` is an open share of its split's current revision, `revision`, and the split is settling:
  // the check the transfer step repeats inside its own BEGIN IMMEDIATE, just before it moves a confirmed share.
  isCurrentShare(reference: string, revision: number): boolean {
    const request = this.request(reference);
    if (!request || request.voidedAt !== null || request.revision !== revision) return false;
    const stored = this.get(request.splitId);
    return stored?.status === "settling" && stored.split.revision === revision;
  }

  // Records a payment to a reference. A share Bluff moves from a member's wallet is paid only while it is current and
  // its member confirmed it; anything else throws and records nothing. A Solana Pay payment was made by the member
  // from outside Bluff, so it is recorded whenever it is observed. Once every open share of the current revision is
  // paid, the split is settled. Recording the same payment again changes nothing.
  markPaid(reference: string, now: number): void {
    this.transaction(() => {
      const request = this.request(reference);
      if (!request) throw new Error("No request with that reference");
      if (request.paidAt !== null) return;
      if (request.inChat && (request.confirmedAt === null || !this.isCurrentShare(reference, request.revision))) {
        throw new StaleSplit("That share is not confirmed and current");
      }
      this.db.prepare("UPDATE payment_requests SET paidAt = ? WHERE reference = ? AND paidAt IS NULL").run(now, reference);
      const stored = this.get(request.splitId);
      if (stored?.status !== "settling") return;
      if (this.openRequests(stored.split.id).every((share) => share.paidAt !== null)) {
        this.db.prepare("UPDATE splits SET status = 'settled', updatedAt = ? WHERE id = ?").run(now, stored.split.id);
      }
    });
  }

  // The open requests of the split's current revision.
  openRequests(splitId: string): StoredRequest[] {
    return this.rows(`
      SELECT payment_requests.* FROM payment_requests JOIN splits ON splits.id = payment_requests.splitId
      WHERE payment_requests.splitId = ? AND payment_requests.voidedAt IS NULL AND payment_requests.revision = splits.revision
      ORDER BY payment_requests.rowid
    `, splitId);
  }

  request(reference: string): StoredRequest | undefined {
    return this.rows("SELECT * FROM payment_requests WHERE reference = ?", reference)[0];
  }

  private current(splitId: string, revision: number, status: SplitStatus): StoredSplit {
    const stored = this.get(splitId);
    if (!stored || stored.split.revision !== revision || stored.status !== status) {
      throw new StaleSplit(`The split is not at revision ${revision} in ${status}`);
    }
    return stored;
  }

  // A share is paid, or a Solana Pay link was handed out. Either way the split can't change any more.
  private moneyOut(splitId: string): boolean {
    return this.db.prepare(
      "SELECT 1 FROM payment_requests WHERE splitId = ? AND voidedAt IS NULL AND (paidAt IS NOT NULL OR inChat = 0)",
    ).get(splitId) !== undefined;
  }

  private posted(messageId: string): { messageId: string; splitId: string; revision: number; reference: string | null } | undefined {
    const row = this.db.prepare("SELECT * FROM posted_messages WHERE messageId = ?").get(messageId);
    return row && {
      messageId: String(row.messageId), splitId: String(row.splitId), revision: Number(row.revision),
      reference: row.reference === null ? null : String(row.reference),
    };
  }

  // Binds a posted message to one readback revision (reference null) or one share. The same binding again is a retry.
  private bind(messageId: string, splitId: string, revision: number, reference: string | null): void {
    const posted = this.posted(messageId);
    if (!posted) {
      this.db.prepare("INSERT INTO posted_messages (messageId, splitId, revision, reference) VALUES (?, ?, ?, ?)")
        .run(messageId, splitId, revision, reference);
      return;
    }
    if (posted.splitId !== splitId || posted.revision !== revision || posted.reference !== reference) {
      throw new Error("That message is already posted for something else");
    }
  }

  private transaction<T>(work: () => T): T {
    // Inside the caller's transaction, the work is part of it. (isTransaction is Node 22.16+, newer than @types/node
    // here; without it a nested BEGIN throws, which fails closed.)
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

  private rows(sql: string, key: string): StoredRequest[] {
    const optional = (value: SQLOutputValue | undefined) => (value === null || value === undefined ? null : Number(value));
    return this.db.prepare(sql).all(key).map((row) => ({
      reference: String(row.reference),
      splitId: String(row.splitId),
      revision: Number(row.revision),
      groupId: String(row.groupId),
      memberId: String(row.memberId),
      inChat: Number(row.inChat) === 1,
      recipient: String(row.recipient),
      mint: String(row.mint),
      amount: BigInt(String(row.amount)),
      createdAt: Number(row.createdAt),
      voidedAt: optional(row.voidedAt),
      messageId: row.messageId === null || row.messageId === undefined ? null : String(row.messageId),
      confirmedAt: optional(row.confirmedAt),
      paidAt: optional(row.paidAt),
    }));
  }
}
