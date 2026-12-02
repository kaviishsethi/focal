import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { confirms, reactedTo, readbackWords, shareWords } from "./confirm.ts";
import { splitConfig } from "./config.ts";
import { paymentRequests } from "./pay.ts";
import type { PaymentRequest } from "./pay.ts";
import { allocate, applyIntent, StaleSplit, unresolved } from "./split.ts";
import type { ChatReaction, ChatScope, ShareConfirmation, Split, SplitIntent, SplitStatus, Tip } from "./types.ts";

export type StoredRequest = Omit<PaymentRequest, "url"> & {
  mint: string;
  createdAt: number;
  voidedAt: number | null;
  // Bluff's message carrying this member's line, once posted, and when its send returned (Bluff's clock).
  messageId: string | null;
  postedAt: number | null;
  confirmedAt: number | null;
  // The chat event that confirmed it, and the amount guard's confirmation its payment runs under. Together they are the
  // pending-payment mark: set with the confirmation, cleared only by a payment proven not to have moved anything.
  confirmEventId: string | null;
  confirmationId: number | null;
  // The executor couldn't say whether the payment moved money. The split stays frozen until it is reconciled.
  ambiguousAt: number | null;
  paidAt: number | null;
};

// A member's confirmation of their own line, claimed together with the amount guard's confirmation. `resumed` when this
// is the same chat event again after a stop before its payment's outcome was recorded: the payment is finished under
// the same confirmation, never started afresh.
export interface ShareClaim {
  confirmation: ShareConfirmation;
  request: StoredRequest;
  confirmationId: number;
  resumed: boolean;
}

// What became of a claimed payment: paid, proven not to have moved anything, or unknown.
export type PaymentOutcome = "paid" | "failed" | "ambiguous";

export interface StoredSplit {
  split: Split;
  status: SplitStatus;
  // Bluff's readback of the current revision, once posted. Cleared by any change, so a 👍 on an old one confirms nothing.
  readbackMessageId: string | null;
}

// split_closed: money is out, or may be, so the split can't change. A share is paid or its payment has started, or a
// Solana Pay link was handed out: that link pays the payer directly and can't be taken back.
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
    id TEXT PRIMARY KEY, app TEXT NOT NULL, groupId TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
    readbackMessageId TEXT, data TEXT NOT NULL, updatedAt INTEGER NOT NULL) STRICT` },
  { type: "table", name: "payment_requests", sql: `CREATE TABLE payment_requests (
    reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, groupId TEXT NOT NULL,
    memberId TEXT NOT NULL, inChat INTEGER NOT NULL, recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL,
    createdAt INTEGER NOT NULL, voidedAt INTEGER, messageId TEXT, postedAt INTEGER, confirmedAt INTEGER,
    confirmEventId TEXT, confirmationId INTEGER, ambiguousAt INTEGER, paidAt INTEGER) STRICT` },
  // Every message Bluff posted for a split, by its scope: a readback of one revision, or one share's line. Never changed.
  { type: "table", name: "posted_messages", sql: `CREATE TABLE posted_messages (
    app TEXT NOT NULL, groupId TEXT NOT NULL, messageId TEXT NOT NULL, splitId TEXT NOT NULL, revision INTEGER NOT NULL,
    reference TEXT, PRIMARY KEY (app, groupId, messageId)) STRICT` },
  // The first decision on each chat event aimed at a share: the share it confirmed, or null for none. Never changed, so
  // a redelivered event is decided the same way, whatever has changed since.
  { type: "table", name: "share_events", sql: `CREATE TABLE share_events (
    app TEXT NOT NULL, eventId TEXT NOT NULL, reference TEXT, decidedAt INTEGER NOT NULL,
    PRIMARY KEY (app, eventId)) STRICT` },
  { type: "index", name: "splits_readback", sql: "CREATE UNIQUE INDEX splits_readback ON splits (app, groupId, readbackMessageId)" },
  { type: "index", name: "splits_group", sql: "CREATE INDEX splits_group ON splits (app, groupId)" },
  { type: "index", name: "payment_requests_split", sql: "CREATE INDEX payment_requests_split ON payment_requests (splitId)" },
  { type: "index", name: "payment_requests_member", sql: "CREATE INDEX payment_requests_member ON payment_requests (groupId, memberId)" },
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

// A caller's scope, copied the same way, or undefined when it has no app or group: a target with no scope confirms
// nothing and matches nothing.
function plainScope(scope: ChatScope | undefined): ChatScope | undefined {
  if (scope === null || typeof scope !== "object") return undefined;
  const { app, groupId } = scope;
  if (typeof app !== "string" || typeof groupId !== "string" || app === "" || groupId === "") return undefined;
  return { app, groupId };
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
// settling   the shares of that revision are open (openShares); each member confirms their own line (confirmShare),
//            which claims its payment; the payment's outcome is recorded (settlePayment)
// settled    every share of that revision is paid (markPaid)
// Any change to the split is a compare-and-set on its stored revision, and returns it to draft: the readback and every
// open share and confirmation of the old revision are void. Once a share is paid, its payment has started and isn't
// proven to have moved nothing, or a Solana Pay link is out, the split can't change. A split lives in one scope (chat
// app and group), and every message Bluff posts is bound for good, in that scope, to the one readback revision or share
// it carries, so a reaction to it can never confirm anything else, nor a message with the same ID in another group. References are voided, never deleted, so a later step can still match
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

  // Stores a new split, in draft, in the split's group on `app`. The split is copied (encoded) before anything is
  // written.
  create(split: Split, app: string, now: number): void {
    const data = encode(split);
    const { id, groupId, revision } = decode(data);
    const scope = plainScope({ app, groupId });
    if (!scope) throw new TypeError("A split needs a chat app and a group");
    this.transaction(() => {
      this.db.prepare("INSERT INTO splits (id, app, groupId, revision, status, data, updatedAt) VALUES (?, ?, ?, ?, 'draft', ?, ?)")
        .run(id, scope.app, scope.groupId, revision, data, now);
    });
  }

  get(splitId: string): StoredSplit | undefined {
    const row = this.db.prepare("SELECT * FROM splits WHERE id = ?").get(splitId);
    return row && this.stored(row);
  }

  // The group's newest split that isn't settled and changed at or after `since`.
  openSplit(scope: ChatScope, since: number): StoredSplit | undefined {
    const where = plainScope(scope);
    if (!where) return undefined;
    const row = this.db.prepare(`
      SELECT * FROM splits WHERE app = ? AND groupId = ? AND status <> 'settled' AND updatedAt >= ? ORDER BY rowid DESC LIMIT 1
    `).get(where.app, where.groupId, Number(since));
    return row && this.stored(row);
  }

  // The split whose current readback is this message in this scope, whatever its status.
  readbackSplit(scope: ChatScope, messageId: string): StoredSplit | undefined {
    const where = plainScope(scope);
    if (!where) return undefined;
    const posted = this.posted(where, String(messageId));
    if (!posted || posted.reference !== null) return undefined;
    const stored = this.get(posted.splitId);
    return stored?.readbackMessageId === posted.messageId && stored.split.revision === posted.revision ? stored : undefined;
  }

  // The member's posted lines in this scope that are open shares of their split's current revision, not yet confirmed.
  openLines(scope: ChatScope, memberId: string): StoredRequest[] {
    const where = plainScope(scope);
    if (!where) return [];
    return this.rows(`
      SELECT payment_requests.* FROM payment_requests JOIN splits ON splits.id = payment_requests.splitId
      WHERE splits.app = ? AND payment_requests.groupId = ? AND payment_requests.memberId = ? AND payment_requests.inChat = 1
        AND payment_requests.voidedAt IS NULL AND payment_requests.messageId IS NOT NULL
        AND payment_requests.confirmedAt IS NULL AND payment_requests.revision = splits.revision AND splits.status = 'settling'
      ORDER BY payment_requests.rowid
    `, where.app, where.groupId, String(memberId));
  }

  private stored(row: Record<string, SQLOutputValue>): StoredSplit {
    return {
      split: decode(String(row.data)),
      status: String(row.status) as SplitStatus,
      readbackMessageId: row.readbackMessageId === null ? null : String(row.readbackMessageId),
    };
  }

  // The split's own scope, as stored.
  private scopeOf(splitId: string): ChatScope {
    const row = this.db.prepare("SELECT app, groupId FROM splits WHERE id = ?").get(splitId);
    if (!row) throw new StaleSplit("No split with that id");
    return { app: String(row.app), groupId: String(row.groupId) };
  }

  // Applies an intent to the stored split, only if it was read against the stored revision: an intent from an older
  // snapshot is stale even when applying it would make a newer revision. A change that changes nothing (a member who's
  // already in, the same bill) keeps the revision and every confirmation. A real change returns the split to draft.
  // Once a share is paid, or its payment has started, the split can't change.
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
      this.bind(this.scopeOf(splitId), messageId, splitId, revision, null);
      this.db.prepare("UPDATE splits SET readbackMessageId = ?, updatedAt = ? WHERE id = ?").run(messageId, now, splitId);
    });
  }

  // The payer's 👍 on the current readback, or their "yes" or "right" in reply to it, in the split's scope, confirms
  // the split. Anything else, from anyone else, on any other message, or in any other scope, confirms nothing and
  // returns undefined. The reaction is copied before anything is read, and `confirmed` is set by compare-and-set on the
  // revision, the draft status and the readback the reaction is on, so nothing that changed since the checks is
  // confirmed.
  confirmReadback(scope: ChatScope, reaction: ChatReaction, now: number): StoredSplit | undefined {
    const where = plainScope(scope);
    if (!where) return undefined;
    const said = plainReaction(reaction);
    return this.transaction(() => {
      const posted = this.posted(where, reactedTo(said));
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

  // Records Bluff's posted line for a member who confirms in the chat, and when its send returned. The message stays
  // bound to this share, and the share to this message: the same pair again is a retry, and any other pairing is
  // refused.
  postShareLine(reference: string, messageId: string, postedAt: number): void {
    this.transaction(() => {
      const request = this.request(reference);
      if (!request || !request.inChat || !this.isCurrentShare(reference, request.revision)) {
        throw new StaleSplit("No open share with that reference");
      }
      if (request.messageId !== null && request.messageId !== messageId) throw new Error("That share's line is already posted");
      this.bind(this.scopeOf(request.splitId), messageId, request.splitId, request.revision, reference);
      this.db.prepare("UPDATE payment_requests SET messageId = ?, postedAt = coalesce(postedAt, ?) WHERE reference = ?")
        .run(messageId, Number(postedAt), reference);
    });
  }

  // Chat event `eventId`, from the member, aimed at one of their lines in `scope`: their 👍 on it or their "pay" in reply
  // to it (`reaction`), or a bare "pay" whose line couldn't be told (null). Each event is decided once, and the decision
  // is kept, so a redelivered event is decided the same way whatever has changed since: a "no match" stays one.
  //
  // A confirmation is claimed in one transaction: the share's confirmation, the amount guard's confirmation (`record`,
  // which must join this transaction on the same connection and returns its id, or undefined when the member has no
  // wallet identity), and the pending-payment mark. From then until the payment's outcome is recorded the split is
  // frozen. The same event again, with its payment still unresolved, resumes it under the same confirmation; once the
  // outcome is recorded it confirms nothing.
  confirmShare(
    scope: ChatScope, eventId: string, reaction: ChatReaction | null, now: number,
    record: (request: StoredRequest) => number | undefined,
  ): ShareClaim | undefined {
    const where = plainScope(scope);
    const event = String(eventId);
    if (!where || event === "") return undefined;
    const said = reaction === null ? null : plainReaction(reaction);
    return this.transaction((): ShareClaim | undefined => {
      const decided = this.db.prepare("SELECT reference FROM share_events WHERE app = ? AND eventId = ?").get(where.app, event);
      if (decided) {
        const request = decided.reference === null ? undefined : this.request(String(decided.reference));
        if (!request || request.confirmEventId !== event || request.confirmationId === null || request.paidAt !== null
          || request.ambiguousAt !== null || request.groupId !== where.groupId) return undefined;
        return { confirmation: this.confirmationOf(request), request, confirmationId: request.confirmationId, resumed: true };
      }
      const decide = (reference: string | null) => this.db.prepare(
        "INSERT INTO share_events (app, eventId, reference, decidedAt) VALUES (?, ?, ?, ?)",
      ).run(where.app, event, reference, now);
      if (said === null) {
        decide(null);
        return undefined;
      }
      const posted = this.posted(where, reactedTo(said));
      // Not aimed at a share: nothing to decide here.
      if (!posted?.reference) return undefined;
      const request = this.request(posted.reference);
      const confirmable = request?.messageId === posted.messageId && request.confirmedAt === null && request.inChat
        && request.groupId === where.groupId && this.isCurrentShare(request.reference, posted.revision)
        && confirms(said, { messageId: request.messageId, memberId: request.memberId }, shareWords);
      if (!request || !confirmable) {
        decide(null);
        return undefined;
      }
      const confirmationId = record(request);
      if (confirmationId === undefined) {
        decide(null);
        return undefined;
      }
      const { changes } = this.db.prepare(`
        UPDATE payment_requests SET confirmedAt = ?, confirmEventId = ?, confirmationId = ?
        WHERE reference = ? AND confirmedAt IS NULL AND confirmationId IS NULL
      `).run(now, event, Number(confirmationId), request.reference);
      if (changes !== 1) throw new StaleSplit("That share was confirmed underneath");
      decide(request.reference);
      const claimed = this.request(request.reference)!;
      return { confirmation: this.confirmationOf(claimed), request: claimed, confirmationId: Number(confirmationId), resumed: false };
    });
  }

  // Records a claimed payment's outcome under the confirmation it was claimed with. "paid" records the payment (as
  // markPaid). "failed" means the executor proved nothing moved: the share's confirmation and pending mark are cleared,
  // so the member can confirm it again (with a new chat event) and the split is no longer frozen by it. "ambiguous"
  // keeps everything frozen until it is reconciled with "paid" or "failed". A paid share never moves again.
  settlePayment(reference: string, confirmationId: number, outcome: PaymentOutcome, now: number): void {
    this.transaction(() => {
      const request = this.request(String(reference));
      if (!request || request.confirmationId !== Number(confirmationId)) throw new StaleSplit("No payment under that confirmation");
      if (request.paidAt !== null) return;
      if (outcome === "paid") {
        this.markPaid(request.reference, now);
      } else if (outcome === "failed") {
        this.db.prepare(`
          UPDATE payment_requests SET confirmedAt = NULL, confirmEventId = NULL, confirmationId = NULL, ambiguousAt = NULL
          WHERE reference = ? AND confirmationId = ? AND paidAt IS NULL
        `).run(request.reference, request.confirmationId);
      } else if (outcome === "ambiguous") {
        this.db.prepare("UPDATE payment_requests SET ambiguousAt = coalesce(ambiguousAt, ?) WHERE reference = ?").run(now, request.reference);
      } else {
        throw new TypeError("Unknown payment outcome");
      }
    });
  }

  private confirmationOf(request: StoredRequest): ShareConfirmation {
    return { memberId: request.memberId, splitId: request.splitId, revision: request.revision, amount: request.amount };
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

  // A share is paid, a payment has started and isn't proven to have moved nothing, or a Solana Pay link was handed out.
  // Any of them and the split can't change.
  private moneyOut(splitId: string): boolean {
    return this.db.prepare(`
      SELECT 1 FROM payment_requests
      WHERE splitId = ? AND voidedAt IS NULL AND (paidAt IS NOT NULL OR inChat = 0 OR confirmationId IS NOT NULL)
    `).get(splitId) !== undefined;
  }

  private posted(scope: ChatScope, messageId: string):
    { messageId: string; splitId: string; revision: number; reference: string | null } | undefined {
    const row = this.db.prepare("SELECT * FROM posted_messages WHERE app = ? AND groupId = ? AND messageId = ?")
      .get(scope.app, scope.groupId, messageId);
    return row && {
      messageId: String(row.messageId), splitId: String(row.splitId), revision: Number(row.revision),
      reference: row.reference === null ? null : String(row.reference),
    };
  }

  // Binds a posted message, in its split's scope, to one readback revision (reference null) or one share. The same
  // binding again is a retry.
  private bind(scope: ChatScope, messageId: string, splitId: string, revision: number, reference: string | null): void {
    const posted = this.posted(scope, messageId);
    if (!posted) {
      this.db.prepare(`
        INSERT INTO posted_messages (app, groupId, messageId, splitId, revision, reference) VALUES (?, ?, ?, ?, ?, ?)
      `).run(scope.app, scope.groupId, messageId, splitId, revision, reference);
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

  private rows(sql: string, ...keys: string[]): StoredRequest[] {
    const optional = (value: SQLOutputValue | undefined) => (value === null || value === undefined ? null : Number(value));
    const text = (value: SQLOutputValue | undefined) => (value === null || value === undefined ? null : String(value));
    return this.db.prepare(sql).all(...keys).map((row) => ({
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
      messageId: text(row.messageId),
      postedAt: optional(row.postedAt),
      confirmedAt: optional(row.confirmedAt),
      confirmEventId: text(row.confirmEventId),
      confirmationId: optional(row.confirmationId),
      ambiguousAt: optional(row.ambiguousAt),
      paidAt: optional(row.paidAt),
    }));
  }
}
