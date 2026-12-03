import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { confirms, reactedTo } from "../bills/confirm.ts";
import type { ChatReaction, ChatScope } from "../bills/types.ts";
import { wagerConfirmWords } from "./parse.ts";
import type { CancelReason, LoserPaysWager, WagerCondition, WagerProposal, WagerStatus } from "./types.ts";

// Loser-pays wagers, in their own table. The bill tables are never touched: a settled wager hands the caller a
// settlement, and the bill goes out through BillStorage.
// proposed   stored; Bluff posts its readback (setReadback); each party confirms it with a 👍 or a confirm word (confirm)
// active     both confirmed before the deadline, so it's locked
// settled    the market decided it (markSettled), winner, loser and the bill's id recorded
// cancelled  withdrawn by a party before it locked, or void because Bluff couldn't read the market (cancel)
// A wager's terms never change once stored; a different bet is a new wager with a new readback. Every status change is
// a compare-and-set on the status it moves from, inside one transaction.

const big = "$bigint";
const encode = (condition: WagerCondition) =>
  JSON.stringify(condition, (_, value) => (typeof value === "bigint" ? { [big]: String(value) } : value));
const decode = (data: string): WagerCondition => JSON.parse(data, (_, value) =>
  (value !== null && typeof value === "object" && typeof value[big] === "string" ? BigInt(value[big]) : value));

// The only schema this build opens, as SQLite records it. Anything else under these names is refused, never migrated.
const schema: readonly { type: "table" | "index"; name: string; sql: string }[] = [
  { type: "table", name: "loser_pays_wagers", sql: `CREATE TABLE loser_pays_wagers (
    id TEXT PRIMARY KEY, app TEXT NOT NULL, groupId TEXT NOT NULL, status TEXT NOT NULL, condition TEXT NOT NULL,
    deadline INTEGER NOT NULL, amount TEXT NOT NULL, description TEXT, proposerHandle TEXT NOT NULL,
    opponentHandle TEXT NOT NULL, ifTrueLoserHandle TEXT NOT NULL, ifFalseLoserHandle TEXT NOT NULL,
    sourceMessageId TEXT NOT NULL, readbackMessageId TEXT, proposerConfirmedAt INTEGER, opponentConfirmedAt INTEGER,
    lockedAt INTEGER, winnerHandle TEXT, loserHandle TEXT, settledSplitId TEXT, settledAt INTEGER, cancelledAt INTEGER,
    cancelReason TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL) STRICT` },
  { type: "index", name: "loser_pays_readback",
    sql: "CREATE UNIQUE INDEX loser_pays_readback ON loser_pays_wagers (app, groupId, readbackMessageId)" },
  { type: "index", name: "loser_pays_group", sql: "CREATE INDEX loser_pays_group ON loser_pays_wagers (app, groupId, status)" },
  { type: "index", name: "loser_pays_status", sql: "CREATE INDEX loser_pays_status ON loser_pays_wagers (status)" },
];

function normalised(sql: string): string {
  return sql.replace(/\s+/g, " ").replace(/ ?([(),]) ?/g, "$1").trim();
}

function plainScope(scope: ChatScope | undefined): ChatScope | undefined {
  if (scope === null || typeof scope !== "object") return undefined;
  const { app, groupId } = scope;
  if (typeof app !== "string" || typeof groupId !== "string" || app === "" || groupId === "") return undefined;
  return { app, groupId };
}

function plainReaction(reaction: ChatReaction): ChatReaction {
  if (reaction.kind === "tapback") {
    const { memberId, messageId, reaction: said, emoji } = reaction;
    return { kind: "tapback", memberId: String(memberId), messageId: String(messageId), reaction: String(said),
      ...(emoji === undefined ? {} : { emoji: String(emoji) }) };
  }
  if (reaction.kind !== "reply") throw new TypeError("Unknown reaction");
  const { memberId, replyTo, text } = reaction;
  return { kind: "reply", memberId: String(memberId), replyTo: String(replyTo), text: String(text) };
}

const optionalNumber = (value: SQLOutputValue | undefined) => (value === null || value === undefined ? null : Number(value));
const optionalText = (value: SQLOutputValue | undefined) => (value === null || value === undefined ? null : String(value));

function toWager(row: Record<string, SQLOutputValue>): LoserPaysWager {
  return {
    id: String(row.id), app: String(row.app), groupId: String(row.groupId), status: String(row.status) as WagerStatus,
    condition: decode(String(row.condition)), deadline: Number(row.deadline), amount: BigInt(String(row.amount)),
    description: optionalText(row.description), proposerHandle: String(row.proposerHandle),
    opponentHandle: String(row.opponentHandle), ifTrueLoserHandle: String(row.ifTrueLoserHandle),
    ifFalseLoserHandle: String(row.ifFalseLoserHandle), sourceMessageId: String(row.sourceMessageId),
    readbackMessageId: optionalText(row.readbackMessageId), proposerConfirmedAt: optionalNumber(row.proposerConfirmedAt),
    opponentConfirmedAt: optionalNumber(row.opponentConfirmedAt), lockedAt: optionalNumber(row.lockedAt),
    winnerHandle: optionalText(row.winnerHandle), loserHandle: optionalText(row.loserHandle),
    // The column keeps its name from when a bill was a bill split.
    settledBillId: optionalText(row.settledSplitId), settledAt: optionalNumber(row.settledAt),
    cancelledAt: optionalNumber(row.cancelledAt), cancelReason: optionalText(row.cancelReason) as CancelReason | null,
    createdAt: Number(row.createdAt),
  };
}

// A party's confirmation: the wager as it is after it, and whether it changed anything (a second 👍 from the same party
// doesn't). The wager is locked when its status is active.
export interface WagerConfirmation {
  wager: LoserPaysWager;
  changed: boolean;
}

export class LoserPaysStorage {
  readonly db: DatabaseSync;

  // Opens the wager table, creating it in a database that has none of it. A database with it laid out differently, or
  // with anything more on it, is refused whole, and nothing is written.
  constructor(db: DatabaseSync) {
    this.db = db;
    this.transaction(() => {
      const found = db.prepare(`
        SELECT type, name, sql FROM sqlite_master
        WHERE (name IN (${schema.map(() => "?").join(", ")}) OR tbl_name = 'loser_pays_wagers') AND sql IS NOT NULL
      `).all(...schema.map((entry) => entry.name)).map((row) => `${String(row.type)} ${String(row.name)} ${normalised(String(row.sql))}`).sort();
      if (found.length === 0) {
        for (const entry of schema) db.exec(entry.sql);
        return;
      }
      const expected = schema.map((entry) => `${entry.type} ${entry.name} ${normalised(entry.sql)}`).sort();
      if (found.join("\n") !== expected.join("\n")) throw new Error("unknown loser-pays schema; this build only opens its own");
    });
  }

  // Stores a proposal from `proposerHandle`'s line `sourceMessageId`, as proposed. The two parties must be different
  // members, and each loses on exactly one outcome.
  create(
    proposal: WagerProposal,
    at: { id: string; app: string; groupId: string; proposerHandle: string; sourceMessageId: string },
    now: number,
  ): LoserPaysWager {
    const scope = plainScope({ app: at.app, groupId: at.groupId });
    if (!scope) throw new TypeError("A wager needs a chat app and a group");
    const proposer = String(at.proposerHandle);
    const opponent = String(proposal.opponentHandle);
    const ifTrue = String(proposal.ifTrueLoserHandle);
    const ifFalse = String(proposal.ifFalseLoserHandle);
    const amount = BigInt(proposal.amount);
    if (proposer === opponent) throw new RangeError("A wager needs two members");
    if (ifTrue === ifFalse || ![proposer, opponent].includes(ifTrue) || ![proposer, opponent].includes(ifFalse)) {
      throw new RangeError("Each party loses on exactly one outcome");
    }
    if (amount <= 0n) throw new RangeError("A wager needs an amount");
    const condition = encode(proposal.condition);
    return this.transaction(() => {
      this.db.prepare(`
        INSERT INTO loser_pays_wagers (id, app, groupId, status, condition, deadline, amount, description, proposerHandle,
          opponentHandle, ifTrueLoserHandle, ifFalseLoserHandle, sourceMessageId, createdAt, updatedAt)
        VALUES (?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(String(at.id), scope.app, scope.groupId, condition, Number(proposal.deadline), String(amount),
        proposal.description === null ? null : String(proposal.description), proposer, opponent, ifTrue, ifFalse,
        String(at.sourceMessageId), now, now);
      return this.require(String(at.id));
    });
  }

  get(id: string): LoserPaysWager | undefined {
    const row = this.db.prepare("SELECT * FROM loser_pays_wagers WHERE id = ?").get(String(id));
    return row && toWager(row);
  }

  // Binds Bluff's posted readback to a proposed wager. The same message again is a retry; another message, or a wager
  // past proposed, is refused (false).
  setReadback(id: string, messageId: string, now: number): boolean {
    return this.transaction(() => {
      const { changes } = this.db.prepare(`
        UPDATE loser_pays_wagers SET readbackMessageId = ?, updatedAt = ?
        WHERE id = ? AND status = 'proposed' AND (readbackMessageId IS NULL OR readbackMessageId = ?)
      `).run(String(messageId), now, String(id), String(messageId));
      return changes === 1;
    });
  }

  // The wager whose readback is this message in this scope, whatever its status.
  byReadback(scope: ChatScope, messageId: string): LoserPaysWager | undefined {
    const where = plainScope(scope);
    if (!where) return undefined;
    const row = this.db.prepare("SELECT * FROM loser_pays_wagers WHERE app = ? AND groupId = ? AND readbackMessageId = ?")
      .get(where.app, where.groupId, String(messageId));
    return row && toWager(row);
  }

  // The group's newest proposed wager whose deadline hasn't passed.
  latestOpenForGroup(scope: ChatScope, now: number): LoserPaysWager | undefined {
    const where = plainScope(scope);
    if (!where) return undefined;
    const row = this.db.prepare(`
      SELECT * FROM loser_pays_wagers WHERE app = ? AND groupId = ? AND status = 'proposed' AND deadline > ?
      ORDER BY rowid DESC LIMIT 1
    `).get(where.app, where.groupId, now);
    return row && toWager(row);
  }

  // A party's 👍 on the wager's readback, or a confirm word in reply to it, before the deadline. Anyone else, any
  // other message, any other scope, or a wager past proposed confirms nothing (undefined). The second party's
  // confirmation locks it.
  confirm(scope: ChatScope, reaction: ChatReaction, now: number): WagerConfirmation | undefined {
    const where = plainScope(scope);
    if (!where) return undefined;
    const said = plainReaction(reaction);
    return this.transaction(() => {
      const wager = this.byReadback(where, reactedTo(said));
      if (wager?.status !== "proposed" || wager.readbackMessageId === null || wager.deadline <= now) return undefined;
      const party = said.memberId === wager.proposerHandle ? "proposer" : said.memberId === wager.opponentHandle ? "opponent" : null;
      if (party === null || !confirms(said, { messageId: wager.readbackMessageId, memberId: said.memberId }, wagerConfirmWords)) {
        return undefined;
      }
      const column = party === "proposer" ? "proposerConfirmedAt" : "opponentConfirmedAt";
      if (wager[column] !== null) return { wager, changed: false };
      this.db.prepare(`UPDATE loser_pays_wagers SET ${column} = ?, updatedAt = ? WHERE id = ? AND status = 'proposed' AND ${column} IS NULL`)
        .run(now, now, wager.id);
      this.db.prepare(`
        UPDATE loser_pays_wagers SET status = 'active', lockedAt = ?, updatedAt = ?
        WHERE id = ? AND status = 'proposed' AND proposerConfirmedAt IS NOT NULL AND opponentConfirmedAt IS NOT NULL
      `).run(now, now, wager.id);
      return { wager: this.require(wager.id), changed: true };
    });
  }

  // Every locked wager, across groups, oldest first.
  activeWagers(): LoserPaysWager[] {
    return this.db.prepare("SELECT * FROM loser_pays_wagers WHERE status = 'active' ORDER BY rowid").all().map(toWager);
  }

  // The group's wagers still in play (proposed and active), oldest first.
  byGroup(scope: ChatScope): LoserPaysWager[] {
    const where = plainScope(scope);
    if (!where) return [];
    return this.db.prepare(`
      SELECT * FROM loser_pays_wagers WHERE app = ? AND groupId = ? AND status IN ('proposed', 'active') ORDER BY rowid
    `).all(where.app, where.groupId).map(toWager);
  }

  // Records the market's decision on an active wager: who lost, who won, and the bill it goes out as. Only once:
  // a wager no longer active is left as it is (undefined).
  markSettled(id: string, outcome: { winnerHandle: string; loserHandle: string }, settledBillId: string, now: number):
    LoserPaysWager | undefined {
    const winner = String(outcome.winnerHandle);
    const loser = String(outcome.loserHandle);
    return this.transaction(() => {
      const wager = this.get(id);
      if (wager?.status !== "active") return undefined;
      const parties = [wager.ifTrueLoserHandle, wager.ifFalseLoserHandle];
      if (winner === loser || !parties.includes(winner) || !parties.includes(loser)) throw new RangeError("Not this wager's parties");
      const { changes } = this.db.prepare(`
        UPDATE loser_pays_wagers SET status = 'settled', winnerHandle = ?, loserHandle = ?, settledSplitId = ?, settledAt = ?,
          updatedAt = ?
        WHERE id = ? AND status = 'active'
      `).run(winner, loser, String(settledBillId), now, now, wager.id);
      return changes === 1 ? this.require(wager.id) : undefined;
    });
  }

  // Calls a wager off. A party (byHandle) can withdraw it only while it's proposed; Bluff (byHandle null) can also void
  // an active one it couldn't judge. Anything else is left as it is (undefined).
  cancel(id: string, now: number, reason: CancelReason, byHandle: string | null): LoserPaysWager | undefined {
    return this.transaction(() => {
      const wager = this.get(id);
      if (!wager) return undefined;
      if (byHandle !== null) {
        const by = String(byHandle);
        if (wager.status !== "proposed" || (by !== wager.proposerHandle && by !== wager.opponentHandle)) return undefined;
      } else if (wager.status !== "proposed" && wager.status !== "active") {
        return undefined;
      }
      const { changes } = this.db.prepare(`
        UPDATE loser_pays_wagers SET status = 'cancelled', cancelledAt = ?, cancelReason = ?, updatedAt = ?
        WHERE id = ? AND status = ?
      `).run(now, reason, now, wager.id, wager.status);
      return changes === 1 ? this.require(wager.id) : undefined;
    });
  }

  private require(id: string): LoserPaysWager {
    const wager = this.get(id);
    if (!wager) throw new Error("No wager with that id");
    return wager;
  }

  private transaction<T>(work: () => T): T {
    if ((this.db as DatabaseSync & { isTransaction?: boolean }).isTransaction) {
      this.db.exec("SAVEPOINT loser_pays_storage");
      try {
        const result = work();
        this.db.exec("RELEASE loser_pays_storage");
        return result;
      } catch (error) {
        this.db.exec("ROLLBACK TO loser_pays_storage");
        this.db.exec("RELEASE loser_pays_storage");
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
}
