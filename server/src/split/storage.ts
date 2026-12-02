import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { confirms, reactedTo, readbackWords, shareWords } from "./confirm.ts";
import { splitConfig } from "./config.ts";
import { paymentRequests } from "./pay.ts";
import type { PaymentRequest } from "./pay.ts";
import { allocate, applyIntent, StaleSplit, unresolved } from "./split.ts";
import type { ChatReaction, ShareConfirmation, Split, SplitIntent, SplitStatus, Tip } from "./types.ts";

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

// The only schema this build opens: every split table and index, as SQLite records it in sqlite_master. A database
// with any of them missing, laid out differently, or with anything more on these tables (a CHECK, an index, a trigger),
// is refused, never migrated.
const schema: readonly { type: "table" | "index"; name: string; sql: string }[] = [
  { type: "table", name: "splits", sql: `CREATE TABLE splits (
    id TEXT PRIMARY KEY, groupId TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
    readbackMessageId TEXT, data TEXT NOT NULL, updatedAt INTEGER NOT NULL) STRICT` },
  { type: "table", name: "payment_requests", sql: `CREATE TABLE payment_requests (
    reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, groupId TEXT NOT NULL,
    memberId TEXT NOT NULL, inChat INTEGER NOT NULL, recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL,
    createdAt INTEGER NOT NULL, voidedAt INTEGER, messageId TEXT, confirmedAt INTEGER, paidAt INTEGER) STRICT` },
  // Every message Bluff posted for a split: a readback of one revision, or one share's line. Never changed.
  { type: "table", name: "posted_messages", sql: `CREATE TABLE posted_messages (
    messageId TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, reference TEXT) STRICT` },
  { type: "index", name: "splits_readback", sql: "CREATE UNIQUE INDEX splits_readback ON splits (readbackMessageId)" },
  { type: "index", name: "payment_requests_split", sql: "CREATE INDEX payment_requests_split ON payment_requests (splitId)" },
  { type: "index", name: "payment_requests_message", sql: "CREATE INDEX payment_requests_message ON payment_requests (messageId)" },
];

// Whitespace runs as one space, and none next to a bracket or comma.
function normalised(sql: string): string {
  return sql.replace(/\s+/g, " ").replace(/ ?([(),]) ?/g, "$1").trim();
}

// What sqlite_master holds for the split tables and anything on them, or named like them, but for the indexes SQLite
// makes itself for a primary key (no sql), one line each, sorted.
function recorded(db: DatabaseSync): string[] {
  const names = schema.map((entry) => entry.name);
  const tables = schema.filter((entry) => entry.type === "table").map((entry) => entry.name);
  const marks = (list: readonly string[]) => list.map(() => "?").join(", ");
  return db.prepare(`
    SELECT type, name, sql FROM sqlite_master
    WHERE (name IN (${marks(names)}) OR tbl_name IN (${marks(tables)})) AND sql IS NOT NULL
  `).all(...names, ...tables).map((row) => `${String(row.type)} ${String(row.name)} ${normalised(String(row.sql))}`).sort();
}

// A caller's reaction, copied field by field into plain values, so none of the caller's code (a getter, a proxy) runs
// once storage starts reading.
function plainReaction(reaction: ChatReaction): ChatReaction {
  const { kind } = reaction;
  if (kind === "tapback") {
    const { memberId, messageId, reaction: said, emoji } = reaction as Extract<ChatReaction, { kind: "tapback" }>;
    return { kind, memberId: String(memberId), messageId: String(messageId), reaction: String(said),
      ...(emoji === undefined ? {} : { emoji: String(emoji) }) };
  }
  if (kind !== "reply") throw new TypeError("Unknown reaction");
  const { memberId, replyTo, text } = reaction as Extract<ChatReaction, { kind: "reply" }>;
  return { kind, memberId: String(memberId), replyTo: String(replyTo), text: String(text) };
}

function plainTip(tip: Tip): Tip {
  if ("bps" in tip) {
    const { bps } = tip;
    return { bps: BigInt(bps) };
  }
  const { amount } = tip;
  return { amount: BigInt(amount) };
}

type Change = Exclude<SplitIntent, { kind: "none" | "start" }>;

// A caller's change, copied the same way.
function plainChange(intent: Change): Change {
  const { kind, messageIds, revision } = intent;
  const base = { messageIds: Array.from(messageIds, String), revision: Number(revision) };
  if (kind === "claim") {
    const { claims } = intent as Extract<Change, { kind: "claim" }>;
    return { kind, ...base, claims: Array.from(claims, (entry) => {
      const { itemId, memberIds } = entry;
      return { itemId: String(itemId), memberIds: Array.from(memberIds, String) };
    }) };
  }
  if (kind === "tip") return { kind, ...base, tip: plainTip((intent as Extract<Change, { kind: "tip" }>).tip) };
  if (kind !== "correction") throw new TypeError("Unknown change");
  const { add, remove, total, close } = intent as Extract<Change, { kind: "correction" }>;
  return { kind, ...base, add: Array.from(add, String), remove: Array.from(remove, String),
    total: total === null ? null : BigInt(total), close: close === true };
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
// Every method copies what the caller passes into plain values first, so no caller code runs once it starts reading.
// Every write runs in its own BEGIN IMMEDIATE transaction, or, inside the caller's, under a SAVEPOINT it rolls back to
// on any error, so a failed call leaves nothing behind in the caller's transaction either.
export class SplitStorage {
  readonly db: DatabaseSync;

  // Opens the split tables, creating them in a database that has none of them. Before any DDL, every split table's and
  // index's sql in sqlite_master is compared with this build's, whitespace aside: a database with any of them missing,
  // different, or with more on these tables is refused whole, and nothing is written.
  constructor(db: DatabaseSync) {
    this.db = db;
    this.transaction(() => {
      const found = recorded(db);
      if (found.length === 0) {
        for (const entry of schema) db.exec(entry.sql);
        return;
      }
      const expected = schema.map((entry) => `${entry.type} ${entry.name} ${normalised(entry.sql)}`).sort();
      if (found.join("\n") !== expected.join("\n")) throw new Error("unknown split schema; this build only opens its own");
    });
  }

  // Stores a new split, in draft. The split is copied (encoded) before anything is written.
  create(split: Split, now: number): void {
    const data = encode(split);
    const { id, groupId, revision } = decode(data);
    this.transaction(() => {
      this.db.prepare("INSERT INTO splits (id, groupId, revision, status, data, updatedAt) VALUES (?, ?, ?, 'draft', ?, ?)")
        .run(id, groupId, revision, data, now);
    });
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
  apply(splitId: string, intent: Change, now: number): ApplyResult {
    const change = plainChange(intent);
    return this.transaction(() => {
      const stored = this.get(splitId);
      if (!stored) return { rejection: "no_open_split" };
      if (stored.status === "settled" || this.moneyOut(splitId)) return { rejection: "split_closed" };
      if (change.revision !== stored.split.revision) return { rejection: "stale_split" };
      const next = applyIntent(stored.split, change);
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
  // else, from anyone else, or on any other message, confirms nothing and returns undefined. The reaction is copied
  // before anything is read, and `confirmed` is set by compare-and-set on the revision, the draft status and the
  // readback the reaction is on, so nothing that changed since the checks is confirmed.
  confirmReadback(reaction: ChatReaction, now: number): StoredSplit | undefined {
    const said = plainReaction(reaction);
    return this.transaction(() => {
      const posted = this.posted(reactedTo(said));
      if (!posted || posted.reference !== null) return undefined;
      const stored = this.get(posted.splitId);
      if (stored?.status !== "draft" || stored.split.revision !== posted.revision || stored.readbackMessageId !== posted.messageId) {
        return undefined;
      }
      if (!confirms(said, { messageId: posted.messageId, memberId: stored.split.payerId }, readbackWords)) return undefined;
      const { changes } = this.db.prepare(`
        UPDATE splits SET status = 'confirmed', updatedAt = ?
        WHERE id = ? AND revision = ? AND status = 'draft' AND readbackMessageId = ?
      `).run(now, posted.splitId, posted.revision, posted.messageId);
      return changes === 1 ? { ...stored, status: "confirmed" } : undefined;
    });
  }

  // Opens the shares of a confirmed revision, computed here from the stored split. They are the only requests that
  // can be issued, and only once per confirmation. `wallets` is Bluff's record of the members' wallets, with null for a
  // member who has none (they pay by the Solana Pay link). The chat layer fetches it before opening any transaction of
  // its own; here it is copied with a plain loop into a fresh Map before anything else, so no caller code runs once
  // storage starts. The revision and status are compare-and-set as the split moves on, so nothing is written for a
  // split that changed since it was confirmed.
  openShares(splitId: string, revision: number, wallets: ReadonlyMap<string, string | null>, now: number): PaymentRequest[] {
    const known = new Map<string, string | null>();
    for (const [memberId, wallet] of wallets) known.set(String(memberId), wallet === null ? null : String(wallet));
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
    const said = plainReaction(reaction);
    return this.transaction(() => {
      const posted = this.posted(reactedTo(said));
      const request = posted?.reference ? this.request(posted.reference) : undefined;
      if (!request?.messageId || request.messageId !== posted?.messageId || request.confirmedAt !== null) return undefined;
      if (!request.inChat || !this.isCurrentShare(request.reference, posted.revision)) return undefined;
      if (!confirms(said, { messageId: request.messageId, memberId: request.memberId }, shareWords)) return undefined;
      const { changes } = this.db.prepare("UPDATE payment_requests SET confirmedAt = ? WHERE reference = ? AND confirmedAt IS NULL")
        .run(now, request.reference);
      if (changes !== 1) return undefined;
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
    // Inside the caller's transaction, the work runs under a savepoint, and a failure rolls back to it: the caller's
    // transaction carries on with none of this call's writes. (isTransaction is Node 22.16+, newer than @types/node
    // here; without it a nested BEGIN throws, which fails closed.)
    if ((this.db as DatabaseSync & { isTransaction?: boolean }).isTransaction) {
      this.db.exec("SAVEPOINT split_storage");
      try {
        const result = work();
        this.db.exec("RELEASE split_storage");
        return result;
      } catch (error) {
        this.db.exec("ROLLBACK TO split_storage");
        this.db.exec("RELEASE split_storage");
        throw error;
      }
    }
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
