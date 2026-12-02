// Round 5: the correctness check of c40890d. Each test is written to fail on c40890d.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { splitConfig } from "../../src/split/config.ts";
import { toIntent } from "../../src/split/intent.ts";
import { StaleSplit, startSplit } from "../../src/split/split.ts";
import { SplitStorage } from "../../src/split/storage.ts";
import { readbackText, requestText, summaryText } from "../../src/split/text.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import type { ChatReaction, MemberRecord, ModelIntent, Split, SplitIntent } from "../../src/split/types.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const samWallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const mayaWallet = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const like = (memberId: string, messageId: string): ChatReaction => ({ kind: "tapback", memberId, messageId, reaction: "like" });
type Correction = Extract<SplitIntent, { kind: "correction" }>;
const correction = (revision: number, fields: Partial<Correction>): Correction =>
  ({ kind: "correction", messageIds: ["9"], revision, add: [], remove: [], total: null, close: false, ...fields });

function hundred(): Split {
  const split = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds: ["maya"], names: [], count: null,
    total: usd(100), tip: null, label: null }, { id: "s", groupId: "g" });
  if (!split) throw new Error("no split");
  return split;
}

// The group, as Bluff's member record has it and as the chat shows it.
const group: [string, MemberRecord][] = [
  ["1001", { name: "sam", handle: "+16175550001" }],
  ["1002", { name: "Maya", handle: "+16175550002" }],
  ["1004", { name: "jo", handle: "+16175550004" }],
  ["2001", { name: "Maya1", handle: "+16175551234" }],
  ["2002", { name: "Maya2", handle: "+16175555678" }],
];
const records = new Map(group);
const names = new Map(group.map(([memberId, member]) => [memberId, member.name]));
const blank: ModelIntent = {
  kind: "start", messageIds: [], total: null, count: null, payerId: null, memberIds: [], names: [], removeMemberIds: [],
  claims: [], tipPercent: null, tipAmount: null, closeSeats: false,
};
type Said = { from: string; text: string; replyTo?: string };
// Messages a minute apart, the last one newest; ids are 1-based positions.
function chat(messages: Said[]): ChatWindow {
  return {
    groupId: "g",
    messages: messages.map((message, index) => ({
      messageId: String(index + 1), memberId: message.from, memberName: names.get(message.from) ?? "", text: message.text,
      at: 1_000_000 - (messages.length - 1 - index) * 60_000,
      ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    })),
  };
}
// `extra` is what a model might add beyond the schema; the schema drops it.
const readChat = (messages: Said[], intent: Partial<ModelIntent>, extra: Record<string, unknown> = {}) =>
  toIntent({ intent: { ...blank, messageIds: [String(messages.length)], ...intent, ...extra } }, chat(messages), undefined, names);
const started = (result: ReturnType<typeof readChat>): Split => {
  if (!("intent" in result) || result.intent.kind !== "start") throw new Error(`not a start: ${JSON.stringify(result)}`);
  const split = startSplit(result.intent, { id: "s", groupId: "g" });
  if (!split) throw new Error("no split");
  return split;
};

// A database file in a fresh directory, set up by `old`, then handed to `check`.
function withDatabase(old: (db: DatabaseSync) => void, check: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "bluff-split-"));
  try {
    const file = join(dir, "bluff.db");
    const db = new DatabaseSync(file);
    old(db);
    db.close();
    check(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const tables = (db: DatabaseSync) =>
  db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map((row) => String(row.name));

// The first schema, exactly as 857a825 created it.
const schema857a825 = `
  CREATE TABLE IF NOT EXISTS payment_requests (
    reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, groupId TEXT NOT NULL, memberId TEXT NOT NULL,
    recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL, createdAt INTEGER NOT NULL, voidedAt INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS payment_requests_split ON payment_requests (splitId);
`;
// a6b1442: today's splits and payment_requests, and no posted_messages.
const schemaA6b1442 = `
  CREATE TABLE IF NOT EXISTS splits (
    id TEXT PRIMARY KEY, groupId TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
    readbackMessageId TEXT, data TEXT NOT NULL, updatedAt INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS payment_requests (
    reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, groupId TEXT NOT NULL,
    memberId TEXT NOT NULL, inChat INTEGER NOT NULL, recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL,
    createdAt INTEGER NOT NULL, voidedAt INTEGER, messageId TEXT, confirmedAt INTEGER, paidAt INTEGER
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS splits_readback ON splits (readbackMessageId);
`;

describe("round-5 blockers 1 and 4, minor 2: only this build's schema opens", () => {
  it("refuses an 857a825 database with a Solana Pay link out, and writes nothing to it (blocker 4)", () => {
    withDatabase((db) => {
      db.exec(schema857a825);
      db.prepare("INSERT INTO payment_requests (reference, splitId, groupId, memberId, recipient, mint, amount, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run("link-1", "s", "g", "maya", samWallet, splitConfig.usdcMint, "50000000", 1);
    }, (file) => {
      const db = new DatabaseSync(file);
      expect(() => new SplitStorage(db)).toThrow("unknown split schema; this build only opens its own");
      expect(tables(db)).toEqual(["payment_requests"]);
      const columns = db.prepare("PRAGMA table_info(payment_requests)").all().map((column) => String(column.name));
      expect(columns).not.toContain("revision");
      expect(db.prepare("SELECT voidedAt FROM payment_requests").get()).toEqual({ voidedAt: null });
      db.close();
    });
  });

  it("refuses an a6b1442 database, so its readback ids are never bound to a new revision (blocker 1)", () => {
    withDatabase((db) => {
      db.exec(schemaA6b1442);
      db.prepare("INSERT INTO splits (id, groupId, revision, status, readbackMessageId, data, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run("s", "g", 2, "draft", null, "{}", 1);
    }, (file) => {
      const db = new DatabaseSync(file);
      expect(() => new SplitStorage(db)).toThrow("unknown split schema");
      expect(tables(db)).toEqual(["payment_requests", "splits"]);
      db.close();
    });
  });

  it("refuses an a6b1442 database holding a receipt split whose items have no line (minor 2)", () => {
    withDatabase((db) => {
      db.exec(schemaA6b1442);
      const items = [{ id: "1", label: "Miso soup", amount: { $bigint: "5000000" } }, { id: "2", label: "Miso soup", amount: { $bigint: "5010000" } }];
      db.prepare("INSERT INTO splits (id, groupId, revision, status, readbackMessageId, data, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run("s", "g", 1, "draft", null, JSON.stringify({ id: "s", items }), 1);
    }, (file) => {
      const db = new DatabaseSync(file);
      expect(() => new SplitStorage(db)).toThrow("unknown split schema");
      db.close();
    });
  });

  it("refuses any other layout: a missing table, an extra column", () => {
    const storage = new SplitStorage(new DatabaseSync(":memory:"));
    const extra = new DatabaseSync(":memory:");
    new SplitStorage(extra);
    extra.exec("ALTER TABLE posted_messages ADD COLUMN note TEXT");
    expect(() => new SplitStorage(extra)).toThrow("unknown split schema");
    storage.db.exec("DROP TABLE posted_messages");
    expect(() => new SplitStorage(storage.db)).toThrow("unknown split schema");
  });

  it("opens its own schema again, rows and all", () => {
    withDatabase((db) => {
      const storage = new SplitStorage(db);
      storage.create(hundred(), 1);
      storage.postReadback("s", 1, "rb-1", 2);
    }, (file) => {
      const db = new DatabaseSync(file);
      const storage = new SplitStorage(db);
      expect(storage.get("s")).toMatchObject({ status: "draft", readbackMessageId: "rb-1", split: { revision: 1, total: usd(100) } });
      storage.confirmReadback(like("sam", "rb-1"), 3);
      expect(storage.openShares("s", 1, new Map([["sam", samWallet], ["maya", mayaWallet]]), 4).map((request) => request.amount))
        .toEqual([usd(50)]);
      db.close();
    });
  });
});

describe("round-5 blocker 2: the label is the amount's own expense, read by code", () => {
  it("labels sam's $50 parking, not the dinner the next message names", () => {
    const messages = [{ from: "1001", text: "I paid $50 for parking after dinner." }, { from: "1001", text: "Split dinner with Maya." }];
    const result = readChat(messages, { messageIds: ["1", "2"], total: "$50", memberIds: ["1002"] }, { label: "dinner" });
    expect(result).toMatchObject({ intent: { label: "parking", total: usd(50), payerId: "1001", memberIds: ["1002"] } });
    const split = started(result);
    // A group with one maya.
    const trio = new Map(group.slice(0, 3));
    expect(readbackText(split, trio)).toBe("$50 for parking. sam paid. sam, maya. $25 each. sam, 👍 if that's right.");
    expect(requestText(split, trio, { memberId: "1002", amount: usd(25), inChat: true })).toBe("maya, you're $25 to sam for parking. 👍 to pay.");
  });

  it("reads only the fixed patterns, 1 to 4 letter-only words in the amount's clause", () => {
    const label = (text: string, total: string, fields: Partial<ModelIntent> = {}) => {
      const result = readChat([{ from: "1001", text }], { total, ...fields });
      if (!("intent" in result) || result.intent.kind !== "start") throw new Error(`${text}: ${JSON.stringify(result)}`);
      return result.intent.label;
    };
    const cases: [string, string, Partial<ModelIntent>, string | null][] = [
      ["dinner was $184, split 4", "$184", { count: "4" }, "dinner"],
      ["$184 at the thai place, split 4", "$184", { count: "4" }, "the thai place"],
      ["brunch came to $96. split four ways", "$96", { count: "four" }, "brunch"],
      ["the tickets were 54, split with maya", "54", { memberIds: ["1002"] }, "the tickets"],
      ["lunch is $40, split with maya", "$40", { memberIds: ["1002"] }, "lunch"],
      ["the cab cost $42, split with maya", "$42", { memberIds: ["1002"] }, "the cab"],
      ["$30 on gas, split with maya", "$30", { memberIds: ["1002"] }, "gas"],
      ["dinner: $184, split 4", "$184", { count: "4" }, "dinner"],
      ["i paid 40 dollars for pizza, split with maya", "40", { memberIds: ["1002"] }, "pizza"],
      ["ok pizza was $64.20, split with maya", "$64.20", { memberIds: ["1002"] }, "pizza"],
      // No pattern, no label.
      ["split $184 four ways", "$184", { count: "four" }, null],
      ["i paid $184, dinner. split 4", "$184", { count: "4" }, null],
      ["for dinner, i paid $184. split 4", "$184", { count: "4" }, null],
      // "the" alone, or words that say nothing, are no label.
      ["$60 for the bill, split with maya", "$60", { memberIds: ["1002"] }, null],
      ["the bill was $60, split with maya", "$60", { memberIds: ["1002"] }, null],
      // A number, a name, a stop word or a non-letter word ends it.
      ["$60 for two pizzas, split with maya", "$60", { memberIds: ["1002"] }, null],
      ["i paid $60 for maya, split with maya", "$60", { memberIds: ["1002"] }, null],
      ["$60 for drinks and dinner, split with maya", "$60", { memberIds: ["1002"] }, "drinks"],
      ["$60 for joe's, split with maya", "$60", { memberIds: ["1002"] }, null],
      // More than 4 words, or two patterns with two labels: none.
      ["$184 at the big fancy thai place, split 4", "$184", { count: "4" }, null],
      ["dinner was $60 for drinks, split with maya", "$60", { memberIds: ["1002"] }, null],
    ];
    for (const [text, total, fields, want] of cases) expect(label(text, total, fields), text).toBe(want);
  });
});

describe("round-5 blocker 3: the payer and the names tell the truth", () => {
  const maya2 = [{ from: "2002", text: "Maya1 paid for parking, dinner was $60, split with Jo." }];

  it("makes Maya2, the author, the payer: Maya1's payment is in another clause", () => {
    expect(readChat(maya2, { total: "$60", payerId: "2001", memberIds: ["1004"] })).toEqual({ rejection: "payer_not_stated" });
    expect(readChat(maya2, { total: "$60", memberIds: ["1004"] })).toMatchObject({ intent: { payerId: "2002", label: "dinner" } });
    // Said in the amount's own clause, it counts.
    expect(readChat([{ from: "2002", text: "Maya1 paid $60 for dinner, split with Jo." }], { total: "$60", memberIds: ["1004"] }))
      .toHaveProperty("intent.payerId", "2001");
  });

  it("says two members with the same name with the end of their handle, in every line", () => {
    const split = started(readChat(maya2, { total: "$60", memberIds: ["1004"] }));
    expect(readbackText(split, records)).toBe("$60 for dinner. maya …5678 paid. maya …5678, jo. $30 each. maya …5678, 👍 if that's right.");
    expect(requestText(split, records, { memberId: "1004", amount: usd(30), inChat: true })).toBe("jo, you're $30 to maya …5678 for dinner. 👍 to pay.");
    const toMaya1 = { ...split, payerId: "2001", memberIds: ["2001", "2002"] };
    expect(requestText(toMaya1, records, { memberId: "2002", amount: usd(30), inChat: false }))
      .toBe("maya …5678, you're $30 to maya …1234 for dinner. tap to pay.");
    expect(summaryText(toMaya1, records)).toBe("$60. $30 each. maya …1234's covered.");
    // "Maya" (1002) reads as "maya" too, so she is told apart as well, by her record and nothing else.
    expect(readbackText({ ...split, memberIds: ["2002", "1002"] }, records)).toContain("maya …5678, maya …0002.");
  });

  it("tells apart email handles, and renders nothing when two members still read the same", () => {
    const split = { ...hundred(), memberIds: ["sam", "maya"] };
    const email = new Map([["sam", { name: "Maya", handle: "maya.lee@icloud.com" }], ["maya", { name: "maya", handle: "+16175559876" }]]);
    expect(readbackText(split, email)).toBe("$100. maya …alee paid. maya …alee, maya …9876. $50 each. maya …alee, 👍 if that's right.");
    const same = new Map([["sam", { name: "Maya", handle: "+16175559876" }], ["maya", { name: "maya", handle: "+14155559876" }]]);
    expect(() => readbackText(split, same)).toThrow("can't be told apart");
  });
});

describe("round-5 blocker 5: openShares takes data, and re-checks before writing", () => {
  const confirmed = () => {
    const db = new DatabaseSync(":memory:");
    const storage = new SplitStorage(db);
    storage.create(hundred(), 1);
    storage.postReadback("s", 1, "rb-1", 2);
    storage.confirmReadback(like("sam", "rb-1"), 3);
    return { db, storage };
  };
  const requestRows = (db: DatabaseSync) => db.prepare("SELECT COUNT(*) AS n FROM payment_requests").get();

  it("refuses, writing nothing, when a correction lands between fetching wallets and opening", () => {
    const { db, storage } = confirmed();
    const wallets = new Map([["sam", samWallet], ["maya", null]]);
    storage.apply("s", correction(1, { total: usd(60) }), 4);
    expect(() => storage.openShares("s", 1, wallets, 5)).toThrow(StaleSplit);
    expect(requestRows(db)).toEqual({ n: 0 });
    expect(storage.get("s")).toMatchObject({ status: "draft", split: { revision: 2, total: usd(60) } });
  });

  it("refuses inside the caller's transaction too, when the correction is part of it", () => {
    const { db, storage } = confirmed();
    db.exec("BEGIN IMMEDIATE");
    storage.apply("s", correction(1, { total: usd(60) }), 4);
    expect(() => storage.openShares("s", 1, new Map([["sam", samWallet], ["maya", null]]), 5)).toThrow(StaleSplit);
    db.exec("COMMIT");
    expect(requestRows(db)).toEqual({ n: 0 });
    expect(storage.get("s")?.status).toBe("draft");
  });

  // A wallet lookup whose iteration applies a correction on the same connection, and that records whether its `get` ever
  // runs inside a transaction.
  class Reentrant extends Map<string, string | null> {
    readonly insideTransaction: boolean[] = [];
    readonly db: DatabaseSync;
    readonly onRead: () => void;
    constructor(entries: [string, string | null][], db: DatabaseSync, onRead: () => void) {
      super(entries);
      this.db = db;
      this.onRead = onRead;
    }
    override get(key: string) {
      this.insideTransaction.push(Boolean((this.db as DatabaseSync & { isTransaction?: boolean }).isTransaction));
      return super.get(key);
    }
    override [Symbol.iterator]() {
      this.onRead();
      return super[Symbol.iterator]();
    }
  }

  it("runs none of the caller's lookup inside its transaction: a lookup that corrects the split is refused, nothing written", () => {
    const { db, storage } = confirmed();
    const wallets = new Reentrant([["sam", samWallet], ["maya", null]], db, () => storage.apply("s", correction(1, { total: usd(60) }), 4));
    expect(() => storage.openShares("s", 1, wallets, 5)).toThrow(StaleSplit);
    expect(wallets.insideTransaction).not.toContain(true);
    expect(requestRows(db)).toEqual({ n: 0 });
    expect(storage.get("s")).toMatchObject({ status: "draft", split: { revision: 2, total: usd(60) } });
    expect(storage.openRequests("s")).toEqual([]);
  });

  it("refuses a wallet map missing a member, writing nothing", () => {
    const { db, storage } = confirmed();
    expect(() => storage.openShares("s", 1, new Map([["sam", samWallet]]), 4)).toThrow("no wallet lookup");
    expect(requestRows(db)).toEqual({ n: 0 });
    expect(storage.get("s")?.status).toBe("confirmed");
  });
});

describe("round-5 minor 1: the newest message's exclusions win", () => {
  it("never seats jo when sam replies \"not Jo\" to Jo's \"Jo was there\"", () => {
    const messages = [{ from: "1004", text: "Jo was there" }, { from: "1001", text: "I paid $50, split with Maya, not Jo", replyTo: "1" }];
    const read = (memberIds: string[]) => readChat(messages, { messageIds: ["1", "2"], total: "$50", memberIds });
    expect(read(["1004"])).toEqual({ rejection: "member_not_named" });
    expect(read(["1002", "1004"])).toEqual({ rejection: "member_not_named" });
    expect(read(["1002"])).toHaveProperty("intent.memberIds", ["1002"]);
  });

  it("never seats a guest the newest message leaves out", () => {
    const messages = [{ from: "1004", text: "priya was there" }, { from: "1001", text: "I paid $50, split with Maya, without priya", replyTo: "1" }];
    expect(readChat(messages, { messageIds: ["1", "2"], total: "$50", memberIds: ["1002"], names: ["priya"] }))
      .toEqual({ rejection: "member_not_named" });
  });
});
