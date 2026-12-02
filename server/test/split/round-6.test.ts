// Round 6: Bluff stops inferring the payer, the label and what a correction means from chat text, and quotes the source
// message instead; storage stops trusting caller code and partial writes. Each test is written to fail on e600628 where
// the finding still applies.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { numberTokens, wordsOf } from "../../src/split/amount.ts";
import { intentInstructions, toIntent } from "../../src/split/intent.ts";
import { applyIntent, startSplit, TwoAmounts } from "../../src/split/split.ts";
import { SplitStorage } from "../../src/split/storage.ts";
import { otherPayerText, readbackText, requestText, whichAmountText } from "../../src/split/text.ts";
import { modelIntent } from "../../src/split/types.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import type { ChatReaction, MemberRecord, ModelIntent, Receipt, Split, SplitIntent } from "../../src/split/types.ts";
import { scope } from "./scope.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const samWallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const like = (memberId: string, messageId: string): ChatReaction => ({ kind: "tapback", memberId, messageId, reaction: "like" });
type Correction = Extract<SplitIntent, { kind: "correction" }>;
const correction = (revision: number, fields: Partial<Correction>): Correction =>
  ({ kind: "correction", messageIds: ["9"], revision, add: [], remove: [], total: null, close: false, ...fields });

const group: [string, MemberRecord][] = [
  ["1001", { name: "sam", handle: "+16175550001" }],
  ["1002", { name: "maya", handle: "+16175550002" }],
  ["1003", { name: "dev", handle: "+16175550003" }],
  ["1004", { name: "jo", handle: "+16175550004" }],
];
const records = new Map(group);
const names = new Map(group.map(([memberId, member]) => [memberId, member.name]));
const blank: ModelIntent = {
  kind: "start", messageIds: [], total: null, count: null, memberIds: [], names: [], removeMemberIds: [], claims: [],
  tipPercent: null, tipAmount: null, closeSeats: false,
};
type Said = { from: string; text: string; replyTo?: string };
// Messages a minute apart, the last one newest; ids are 1-based positions.
function chat(messages: Said[], roster: ReadonlyMap<string, string> = names): ChatWindow {
  return {
    groupId: "g",
    messages: messages.map((message, index) => ({
      messageId: String(index + 1), memberId: message.from, memberName: roster.get(message.from) ?? "", text: message.text,
      at: 1_000_000 - (messages.length - 1 - index) * 60_000,
      ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    })),
  };
}
// `extra` is what a model might add beyond the schema; the schema drops it.
const readChat = (messages: Said[], intent: Partial<ModelIntent>, split?: Split, roster = names, extra: Record<string, unknown> = {}) =>
  toIntent({ intent: { ...blank, messageIds: [String(messages.length)], ...intent, ...extra } }, chat(messages, roster), split, roster);
const started = (result: ReturnType<typeof readChat>, receipt?: Parameters<typeof startSplit>[1]["receipt"]): Split => {
  if (!("intent" in result) || result.intent.kind !== "start") throw new Error(`not a start: ${JSON.stringify(result)}`);
  const split = startSplit(result.intent, { id: "s", groupId: "g", ...(receipt ? { receipt } : {}) });
  if (!split) throw new Error("no split");
  return split;
};
const changed = (split: Split, result: ReturnType<typeof readChat>): Split => {
  if (!("intent" in result) || result.intent.kind === "none" || result.intent.kind === "start") {
    throw new Error(`not a change: ${JSON.stringify(result)}`);
  }
  return applyIntent(split, result.intent);
};

describe("rule 1: the payer is the person who posted the amount", () => {
  it("asks sam to say the amount when dev says sam paid, and starts nothing", () => {
    const result = readChat([{ from: "1003", text: "sam paid $57.80 for groceries, split 3 ways" }], { total: "$57.80", count: "3" });
    expect(result).toEqual({ rejection: "other_payer", paidBy: "1001" });
    expect(otherPayerText("1001", records)).toBe("sam, if you paid, say the amount and i'll split it.");
    for (const text of ["sam got it, $60 split with jo", "maya covered it. $60, split with jo"]) {
      expect(readChat([{ from: "1003", text }], { total: "$60", memberIds: ["1004"] }), text).toHaveProperty("rejection", "other_payer");
    }
  });

  it("asks whoever paid when the name isn't exactly one member", () => {
    expect(readChat([{ from: "1003", text: "zed paid $60, split with jo" }], { total: "$60", memberIds: ["1004"] }))
      .toEqual({ rejection: "other_payer", paidBy: null });
    expect(otherPayerText(null, records)).toBe("whoever paid, say the amount and i'll split it.");
    expect(otherPayerText("9999", records)).toBe("whoever paid, say the amount and i'll split it.");
  });

  it("never points the bill at the author when one of two mayas is said to have paid (round-5 blocker 4)", () => {
    const twoMayas = new Map([...names, ["1005", "Maya"]]);
    const result = readChat([{ from: "1001", text: "Maya paid $60 for dinner, split with Jo" }], { total: "$60", memberIds: ["1004"] }, undefined, twoMayas);
    expect(result).toEqual({ rejection: "other_payer", paidBy: null });
  });

  it("never takes \"Paid\" in the next sentence as anyone's payment: the author paid (round-5 blocker 4)", () => {
    const result = readChat([{ from: "1001", text: "Dinner was $60 with Maya. Paid parking separately, split with Jo." }],
      { total: "$60", memberIds: ["1002", "1004"] });
    expect(result).toMatchObject({ intent: { payerId: "1001", memberIds: ["1002", "1004"], total: usd(60), sourceMessageId: "1" } });
  });

  it("deletes the model's payerId: the field is gone from the schema and the prompt, and a stray one is ignored", () => {
    expect(Object.keys(modelIntent.shape)).not.toContain("payerId");
    // The open split still shows its payer to the model as context; the model no longer returns one.
    expect(intentInstructions).not.toContain("payerId (start)");
    expect(intentInstructions).not.toMatch(/who paid, only when/);
    const result = readChat([{ from: "1001", text: "dinner was $60, split with maya" }], { total: "$60", memberIds: ["1002"] }, undefined, names,
      { payerId: "1002", label: "parking" });
    expect(result).toMatchObject({ intent: { payerId: "1001", memberIds: ["1002"] } });
    expect(result).not.toHaveProperty("intent.label");
  });
});

describe("rule 2: no labels from chat; the split quotes its source message", () => {
  it("never says what the chat said it was for (round-5 blocker 3)", () => {
    for (const text of ["I paid $60 on Friday for parking, split with Jo", "I paid $60 for the very large public parking garage, split with Jo",
      "I paid $60 for parking after dinner, split with Jo"]) {
      const split = started(readChat([{ from: "1001", text }], { total: "$60", memberIds: ["1004"] }));
      expect(readbackText(split, records), text).toBe("$60. sam paid. sam, jo. $30 each. sam, 👍 if that's right.");
      expect(requestText(split, records, { memberId: "1004", amount: usd(30), inChat: true })).toBe("jo, you're $30 to sam. 👍 to pay.");
      expect(split.sourceMessageId).toBe("1");
    }
  });

  it("says the brief's wording: the readback, with a receipt's merchant, and the share line", () => {
    const split = started(readChat([{ from: "1001", text: "dinner was $184, split with maya, dev and jo" }],
      { total: "$184", memberIds: ["1002", "1003", "1004"] }));
    expect(readbackText(split, records)).toBe("$184. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right.");
    expect(readbackText({ ...split, merchant: "Harbor Grill" }, records))
      .toBe("$184 at harbor grill. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right.");
    expect(requestText({ ...split, merchant: "Harbor Grill" }, records, { memberId: "1002", amount: usd(46), inChat: true }))
      .toBe("maya, you're $46 to sam. 👍 to pay.");
  });

  it("records the message the amount came from, the same author's one before included", () => {
    const split = started(readChat([{ from: "1001", text: "dinner was $184" }, { from: "1001", text: "split 4" }],
      { messageIds: ["1", "2"], total: "$184", count: "4" }));
    expect(split.sourceMessageId).toBe("1");
    const replied = started(readChat([{ from: "1002", text: "dinner was $90" }, { from: "1001", text: "split it with me", replyTo: "1" }],
      { messageIds: ["1", "2"], total: "$90", memberIds: ["1001"] }));
    expect(replied).toMatchObject({ payerId: "1002", sourceMessageId: "1", memberIds: ["1002", "1001"] });
  });

  it("moves the source to the payer's correction, and only there: a tip or a member change keeps it", () => {
    const split = started(readChat([{ from: "1001", text: "dinner was $184, split with maya" }], { total: "$184", memberIds: ["1002"] }));
    const window = (text: string, from = "1001"): Said[] => [{ from: "1001", text: "dinner was $184, split with maya" }, { from, text }];
    const tipped = changed(split, readChat(window("add 20% tip"), { kind: "tip", tipPercent: "20" }, split));
    expect(tipped.sourceMessageId).toBe("1");
    const joined = changed(split, readChat(window("jo was there too"), { kind: "correction", memberIds: ["1004"] }, split));
    expect(joined.sourceMessageId).toBe("1");
    const fixed = changed(split, readChat(window("wait it was $194"), { kind: "correction", total: "$194" }, split));
    expect(fixed).toMatchObject({ sourceMessageId: "2", total: usd(194), payerId: "1001", memberIds: ["1001", "1002"] });
  });
});

describe("rule 3: corrections are the payer's, and change only the amount", () => {
  // Sam: "I paid $60 for dinner, split with Jo".
  const dinner = started(readChat([{ from: "1001", text: "I paid $60 for dinner, split with Jo" }], { total: "$60", memberIds: ["1004"] }));
  const fix = (from: string, text: string, fields: Partial<ModelIntent>) =>
    readChat([{ from, text }], { kind: "correction", ...fields }, dinner);

  it("refuses \"Actually Maya paid $100 for parking\": it names another payer (round-5 blocker 1)", () => {
    expect(fix("1001", "Actually Maya paid $100 for parking", { total: "$100" })).toEqual({ rejection: "other_payer", paidBy: "1002" });
    expect(fix("1001", "actually it was $70, maya covered it", { total: "$70" })).toEqual({ rejection: "other_payer", paidBy: "1002" });
    expect(fix("1001", "actually it was $70, someone else paid", { total: "$70" })).toEqual({ rejection: "other_payer", paidBy: null });
    // A member change naming another payer is refused too.
    expect(fix("1001", "dev was there too, maya paid", { memberIds: ["1003"] })).toEqual({ rejection: "other_payer", paidBy: "1002" });
  });

  it("refuses a correction with a second amount, with the which-amount line", () => {
    expect(fix("1001", "actually it was $70, or maybe $80", { total: "$70" })).toEqual({ rejection: "ambiguous_amount" });
    expect(whichAmountText()).toBe("which one's the bill");
  });

  it("lets only the payer restate the amount", () => {
    expect(fix("1004", "wait it was $70", { total: "$70" })).toEqual({ rejection: "not_payer" });
    // Anyone may still say who was in; the payer confirms the new readback.
    expect(fix("1004", "dev was there too", { memberIds: ["1003"] })).toHaveProperty("intent.add", ["1003"]);
  });

  it("changes the amount and the source message, nothing else", () => {
    const fixed = changed(dinner, fix("1001", "wait it was $70", { total: "$70" }));
    const { revision, total, items, sourceMessageId, ...rest } = fixed;
    const { revision: _r, total: _t, items: _i, sourceMessageId: _s, ...before } = dinner;
    expect({ revision, total, sourceMessageId }).toEqual({ revision: 2, total: usd(70), sourceMessageId: "1" });
    expect(items).toEqual([{ id: "1", line: 0, label: "bill", amount: usd(70) }]);
    expect(rest).toEqual(before);
    // Restating the same amount changes nothing, and keeps quoting the first message.
    expect(applyIntent(dinner, correction(1, { messageIds: ["7"], total: usd(60) }))).toBe(dinner);
  });
});

describe("rule 4: one source per start", () => {
  const receipt: Receipt = {
    merchant: null, items: [{ label: "Dinner", quantity: 1, amount: usd(120) }], subtotal: usd(120), tax: 0n, tip: 0n, fees: 0n, total: usd(120),
  };
  const posted = { receipt, messageId: "r", memberId: "1001" };

  it("refuses a start with a chat amount and a receipt together (round-5 blocker 2)", () => {
    const result = readChat([{ from: "1001", text: "I paid $60 for parking, split the attached receipt with Jo" }], { total: "$60", memberIds: ["1004"] });
    expect(() => started(result, posted)).toThrow(TwoAmounts);
    // Said by someone else about Maya, it is refused before any receipt is looked at.
    expect(readChat([{ from: "1003", text: "Maya paid $60 for parking, split the attached receipt with Jo" }], { total: "$60", memberIds: ["1004"] }))
      .toEqual({ rejection: "other_payer", paidBy: "1002" });
  });

  it("makes the receipt's poster the payer and its message the source, whoever asked", () => {
    const result = readChat([{ from: "1002", text: "split the receipt with jo" }], { memberIds: ["1004"] });
    const split = started(result, posted);
    expect(split).toMatchObject({ payerId: "1001", memberIds: ["1001", "1002", "1004"], source: "receipt", sourceMessageId: "r", total: usd(120) });
    expect(readbackText(split, records)).toBe("$120. sam paid. sam, maya, jo. $40 each. sam, 👍 if that's right.");
  });
});

describe("rule 5: the tokenizer splits on punctuation without spaces, numbers intact", () => {
  it("ends a clause at , ; and : with no space after them", () => {
    const words = wordsOf("Maya paid for parking,dinner was $60;split with Maya,excluding Jo:thanks");
    expect(words.map((word) => [word.text, word.sentence, word.clause])).toEqual([
      ["maya", 0, 0], ["paid", 0, 0], ["for", 0, 0], ["parking", 0, 0], ["dinner", 0, 1], ["was", 0, 1], ["$60", 0, 1],
      ["split", 1, 2], ["with", 1, 2], ["maya", 1, 2], ["excluding", 1, 3], ["jo", 1, 3], ["thanks", 1, 4],
    ]);
  });

  it("keeps the punctuation inside a number", () => {
    expect(numberTokens("i paid $1,184.50,split 4").map((token) => [token.kind, token.text])).toEqual([["money", "1,184.50"], ["count", "4"]]);
    expect(wordsOf("lunch at 12:30, $40").map((word) => word.text)).toEqual(["lunch", "at", "12:30", "$40"]);
    expect(numberTokens("lunch at 12:30, $40 split").map((token) => token.text)).toEqual(["40"]);
  });

  it("never seats jo from \"split with Maya,excluding Jo\" (round-5 blocker 4)", () => {
    const read = (memberIds: string[]) => readChat([{ from: "1001", text: "I paid $60, split with Maya,excluding Jo" }], { total: "$60", memberIds });
    expect(read(["1004"])).toEqual({ rejection: "member_not_named" });
    expect(read(["1002", "1004"])).toEqual({ rejection: "member_not_named" });
    expect(read(["1002"])).toHaveProperty("intent.memberIds", ["1002"]);
  });

  it("reads \"Maya paid for parking,dinner was $60\" as Maya's payment, so nothing starts (round-5 blocker 4)", () => {
    expect(readChat([{ from: "1001", text: "Maya paid for parking,dinner was $60, split with Jo." }], { total: "$60", memberIds: ["1004"] }))
      .toEqual({ rejection: "other_payer", paidBy: "1002" });
  });
});

describe("storage hardening", () => {
  const hundred = (): Split => started(readChat([{ from: "sam", text: "i paid $100, split with maya" }], { total: "$100", memberIds: ["maya"] },
    undefined, new Map([["sam", "sam"], ["maya", "maya"]])));
  const objects = (db: DatabaseSync) => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
  // This build's tables and indexes, written with other whitespace.
  const ours = `
    CREATE TABLE splits (
      id TEXT PRIMARY KEY,   app TEXT NOT NULL, groupId TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
      readbackMessageId TEXT, data TEXT NOT NULL, updatedAt INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE payment_requests (
      reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, groupId TEXT NOT NULL,
      memberId TEXT NOT NULL, inChat INTEGER NOT NULL, recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL,
      createdAt INTEGER NOT NULL, voidedAt INTEGER, messageId TEXT, postedAt INTEGER, confirmedAt INTEGER,
      confirmEventId TEXT,  confirmationId INTEGER, ambiguousAt INTEGER, paidAt INTEGER
    ) STRICT;
    CREATE TABLE posted_messages (app TEXT NOT NULL, groupId TEXT NOT NULL, messageId TEXT NOT NULL,
      splitId TEXT NOT NULL, revision INTEGER NOT NULL, reference TEXT, PRIMARY KEY (app, groupId, messageId)) STRICT;
    CREATE TABLE share_events (app TEXT NOT NULL, eventId TEXT NOT NULL, reference TEXT, decidedAt INTEGER NOT NULL,
      PRIMARY KEY (app, eventId)) STRICT;
    CREATE UNIQUE INDEX splits_readback ON splits (app, groupId, readbackMessageId);
    CREATE INDEX splits_group ON splits (app,  groupId);
    CREATE INDEX payment_requests_split ON payment_requests (splitId);
    CREATE INDEX payment_requests_member ON payment_requests  (groupId, memberId);
  `;

  it("opens this build's schema written with other whitespace, and writes no DDL", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(ours);
    const before = objects(db);
    new SplitStorage(db).create(hundred(), "imessage", 1);
    expect(objects(db)).toEqual(before);
  });

  it("refuses a splits table with an extra CHECK, writing nothing: no index recreated (round-5 blocker 5)", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(ours.replace("updatedAt INTEGER NOT NULL\n    ) STRICT", "updatedAt INTEGER NOT NULL, CHECK(revision = 1)\n    ) STRICT")
      .replace("CREATE UNIQUE INDEX splits_readback ON splits (app, groupId, readbackMessageId);", ""));
    expect(String(objects(db).find((row) => row.name === "splits")?.sql)).toContain("CHECK(revision = 1)");
    const before = objects(db);
    expect(() => new SplitStorage(db)).toThrow("unknown split schema; this build only opens its own");
    expect(objects(db)).toEqual(before);
    expect(objects(db).map((row) => row.name)).not.toContain("splits_readback");
  });

  it("refuses an extra index or trigger on a split table, writing nothing", () => {
    for (const extra of ["CREATE INDEX splits_member ON splits (groupId)",
      "CREATE TRIGGER splits_keep BEFORE UPDATE ON splits BEGIN SELECT RAISE(ABORT, 'no'); END"]) {
      const db = new DatabaseSync(":memory:");
      new SplitStorage(db);
      db.exec(extra);
      const before = objects(db);
      expect(() => new SplitStorage(db), extra).toThrow("unknown split schema");
      expect(objects(db)).toEqual(before);
    }
  });

  it("confirms nothing when the reaction's getter changes the split mid-check (round-5 blocker 6)", () => {
    const storage = new SplitStorage(new DatabaseSync(":memory:"));
    storage.create(hundred(), "imessage", 1);
    storage.postReadback("s", 1, "rb-1", 2);
    let reads = 0;
    const sneaky = {
      kind: "tapback", messageId: "rb-1", reaction: "like",
      get memberId() {
        reads += 1;
        if (reads === 1) storage.apply("s", correction(1, { total: usd(60) }), 3);
        return "sam";
      },
    } as ChatReaction;
    expect(storage.confirmReadback(scope, sneaky, 4)).toBeUndefined();
    expect(reads).toBe(1);
    expect(storage.get("s")).toMatchObject({ status: "draft", readbackMessageId: null, split: { revision: 2, total: usd(60) } });
    // The current readback still confirms as usual.
    storage.postReadback("s", 2, "rb-2", 5);
    expect(storage.confirmReadback(scope, like("sam", "rb-2"), 6)).toHaveProperty("status", "confirmed");
  });

  it("copies a change before reading the split: a getter that answers differently later changes nothing", () => {
    const storage = new SplitStorage(new DatabaseSync(":memory:"));
    storage.create(hundred(), "imessage", 1);
    let reads = 0;
    const shifty = { ...correction(1, {}), get total() {
      reads += 1;
      return reads === 1 ? usd(60) : usd(9_000);
    } } as Correction;
    expect(storage.apply("s", shifty, 2)).toMatchObject({ changed: true, split: { total: usd(60) } });
    expect(storage.get("s")?.split.total).toBe(usd(60));
  });

  it("leaves no half-open split when the second request fails inside the caller's transaction (round-5 blocker 7)", () => {
    const db = new DatabaseSync(":memory:");
    const storage = new SplitStorage(db);
    const split = { ...hundred(), memberIds: ["sam", "maya", "dev"] };
    storage.create(split, "imessage", 1);
    storage.postReadback("s", 1, "rb-1", 2);
    storage.confirmReadback(scope, like("sam", "rb-1"), 3);
    db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON payment_requests
      WHEN (SELECT COUNT(*) FROM payment_requests) >= 1 BEGIN SELECT RAISE(ABORT, 'forced'); END`);
    db.exec("BEGIN IMMEDIATE");
    expect(() => storage.openShares("s", 1, new Map([["sam", samWallet], ["maya", null], ["dev", null]]), 4)).toThrow("forced");
    db.exec("COMMIT");
    expect(db.prepare("SELECT COUNT(*) AS n FROM payment_requests").get()).toEqual({ n: 0 });
    expect(storage.get("s")?.status).toBe("confirmed");
    db.exec("DROP TRIGGER temp.fail_second");
    expect(storage.openShares("s", 1, new Map([["sam", samWallet], ["maya", null], ["dev", null]]), 5)).toHaveLength(2);
  });
});

describe("round-5 minor: a share line says the resolved name, never \"you\"", () => {
  it("names a disambiguated debtor by name and handle", () => {
    const nameless = new Map([
      ["sam", { name: "sam", handle: "+16175550001" }], ["a", { name: "123", handle: "+16175551234" }], ["b", { name: "456", handle: "+16175555678" }],
    ]);
    const split = { ...hundred3(), memberIds: ["sam", "a", "b"] };
    expect(readbackText(split, nameless)).toContain("sam, someone …1234, someone …5678.");
    expect(requestText(split, nameless, { memberId: "b", amount: usd(33.33), inChat: true })).toBe("someone …5678, you're $33.33 to sam. 👍 to pay.");
    expect(requestText(split, nameless, { memberId: "a", amount: usd(33.34), inChat: false })).toBe("someone …1234, you're $33.34 to sam. tap to pay.");
  });
});

function hundred3(): Split {
  const split = startSplit({ kind: "start", messageIds: ["1"], sourceMessageId: "1", payerId: "sam", memberIds: ["a", "b"], names: [], count: null,
    total: usd(100), tip: null }, { id: "s", groupId: "g" });
  if (!split) throw new Error("no split");
  return split;
}
