import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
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

export type ApplyResult = { split: Split; changed: boolean } | { rejection: "no_open_split" | "stale_split" | "split_closed" };

// Columns added since the first schema (857a825), with what an older row gets. A request from before revisions is
// revision 0, older than any split's, and was never confirmable in the chat.
const addedColumns: Record<string, Record<string, string>> = {
  payment_requests: {
    revision: "INTEGER NOT NULL DEFAULT 0",
    inChat: "INTEGER NOT NULL DEFAULT 0",
    messageId: "TEXT",
    confirmedAt: "INTEGER",
    paidAt: "INTEGER",
  },
};

const big = "$bigint";
const encode = (split: Split) => JSON.stringify(split, (_, value) => (typeof value === "bigint" ? { [big]: String(value) } : value));
const decode = (data: string): Split => JSON.parse(data, (_, value) =>
  (value !== null && typeof value === "object" && typeof value[big] === "string" ? BigInt(value[big]) : value));

// The split itself, its place in the confirmation order, and every reference ever issued. No money moves without the
// owner's confirmation in the chat:
// draft      a change, or the start, is stored; Bluff posts the readback of this revision (postReadback)
// confirmed  the payer 👍'd that readback or replied "yes" or "right" to it (confirmReadback)
// settling   the shares of that revision are open (openShares); each member confirms their own line (confirmShare)
// settled    every share is paid (markPaid)
// Any change to the split is a compare-and-set on its stored revision, and returns it to draft: the readback and every
// open share and confirmation of the old revision are void. References are voided, never deleted, so a later step can
// still match a payment on-chain to a request a change voided.
export class SplitStorage {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS splits (
        id TEXT PRIMARY KEY, groupId TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
        readbackMessageId TEXT, data TEXT NOT NULL, updatedAt INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS payment_requests (
        reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, groupId TEXT NOT NULL,
        memberId TEXT NOT NULL, inChat INTEGER NOT NULL, recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL,
        createdAt INTEGER NOT NULL, voidedAt INTEGER, messageId TEXT, confirmedAt INTEGER, paidAt INTEGER
      ) STRICT;
    `);
    for (const [table, columns] of Object.entries(addedColumns)) {
      const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => String(column.name)));
      for (const [name, type] of Object.entries(columns)) {
        if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      }
    }
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS splits_readback ON splits (readbackMessageId);
      CREATE INDEX IF NOT EXISTS payment_requests_split ON payment_requests (splitId);
      CREATE INDEX IF NOT EXISTS payment_requests_message ON payment_requests (messageId);
    `);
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
      if (stored.status === "settled" || this.anyPaid(splitId)) return { rejection: "split_closed" };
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
  // revision that is no longer current is refused, and Bluff posts the current one instead.
  postReadback(splitId: string, revision: number, messageId: string, now: number): void {
    this.transaction(() => {
      const stored = this.current(splitId, revision, "draft");
      if (unresolved(stored.split, allocate(stored.split))) throw new Error("The split still has open seats or unclaimed items");
      this.db.prepare("UPDATE splits SET readbackMessageId = ?, updatedAt = ? WHERE id = ?").run(messageId, now, splitId);
    });
  }

  // The payer's 👍 on the current readback, or their "yes" or "right" in reply to it, confirms the split. Anything
  // else, from anyone else, or on any other message, confirms nothing and returns undefined.
  confirmReadback(reaction: ChatReaction, now: number): StoredSplit | undefined {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT id FROM splits WHERE readbackMessageId = ? AND status = 'draft'").get(reactedTo(reaction));
      const stored = row && this.get(String(row.id));
      if (!stored?.readbackMessageId) return undefined;
      if (!confirms(reaction, { messageId: stored.readbackMessageId, memberId: stored.split.payerId }, readbackWords)) return undefined;
      this.db.prepare("UPDATE splits SET status = 'confirmed', updatedAt = ? WHERE id = ?").run(now, stored.split.id);
      return { ...stored, status: "confirmed" };
    });
  }

  // Opens the shares of a confirmed revision, computed here from the stored split. They are the only requests that
  // can be issued, and only once per confirmation. Members without a Bluff wallet pay by the Solana Pay link.
  openShares(splitId: string, revision: number, walletOf: (memberId: string) => string | undefined, now: number): PaymentRequest[] {
    return this.transaction(() => {
      const stored = this.current(splitId, revision, "confirmed");
      const requests = paymentRequests(stored.split, walletOf);
      const insert = this.db.prepare(`
        INSERT INTO payment_requests (reference, splitId, revision, groupId, memberId, inChat, recipient, mint, amount, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const request of requests) {
        insert.run(request.reference, request.splitId, request.revision, request.groupId, request.memberId,
          request.inChat ? 1 : 0, request.recipient, splitConfig.usdcMint, String(request.amount), now);
      }
      this.db.prepare("UPDATE splits SET status = ?, updatedAt = ? WHERE id = ?")
        .run(requests.length ? "settling" : "settled", now, splitId);
      return requests;
    });
  }

  // Records Bluff's posted line for a member who confirms in the chat.
  postShareLine(reference: string, messageId: string): void {
    const { changes } = this.db.prepare(
      "UPDATE payment_requests SET messageId = ? WHERE reference = ? AND voidedAt IS NULL AND inChat = 1",
    ).run(messageId, reference);
    if (changes !== 1) throw new StaleSplit("No open share with that reference");
  }

  // A member's 👍 on their own line of the current revision, or their "pay" in reply to it. It returns the
  // confirmation once; anything else returns undefined.
  confirmShare(reaction: ChatReaction, now: number): ShareConfirmation | undefined {
    return this.transaction(() => {
      const [request] = this.rows(
        "SELECT * FROM payment_requests WHERE messageId = ? AND voidedAt IS NULL AND inChat = 1 AND confirmedAt IS NULL",
        reactedTo(reaction),
      );
      if (!request?.messageId) return undefined;
      const stored = this.get(request.splitId);
      if (stored?.status !== "settling" || stored.split.revision !== request.revision) return undefined;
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
      .filter((request) => request.revision === stored.split.revision && request.confirmedAt !== null && request.paidAt === null)
      .map(({ memberId, revision, amount }) => ({ memberId, splitId, revision, amount }));
  }

  // Records a payment to a reference. Once every open share of the current revision is paid, the split is settled.
  markPaid(reference: string, now: number): void {
    this.transaction(() => {
      this.db.prepare("UPDATE payment_requests SET paidAt = ? WHERE reference = ? AND paidAt IS NULL").run(now, reference);
      const request = this.request(reference);
      const stored = request && this.get(request.splitId);
      if (stored?.status !== "settling") return;
      const open = this.openRequests(stored.split.id);
      if (open.every((share) => share.revision === stored.split.revision && share.paidAt !== null)) {
        this.db.prepare("UPDATE splits SET status = 'settled', updatedAt = ? WHERE id = ?").run(now, stored.split.id);
      }
    });
  }

  openRequests(splitId: string): StoredRequest[] {
    return this.rows("SELECT * FROM payment_requests WHERE splitId = ? AND voidedAt IS NULL ORDER BY rowid", splitId);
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

  private anyPaid(splitId: string): boolean {
    return this.db.prepare("SELECT 1 FROM payment_requests WHERE splitId = ? AND voidedAt IS NULL AND paidAt IS NOT NULL")
      .get(splitId) !== undefined;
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
