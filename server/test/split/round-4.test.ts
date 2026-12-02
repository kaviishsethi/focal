// Round 4: the re-check's blockers (each written to fail on a6b1442), its minor findings, and the two decisions.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { splitConfig } from "../../src/split/config.ts";
import { toIntent } from "../../src/split/intent.ts";
import { allocate, claim, setTip, StaleSplit, startSplit } from "../../src/split/split.ts";
import { SplitStorage } from "../../src/split/storage.ts";
import { readbackText } from "../../src/split/text.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import type { ChatReaction, ModelIntent, Receipt, Split, SplitIntent } from "../../src/split/types.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const samWallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const mayaWallet = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const like = (memberId: string, messageId: string): ChatReaction => ({ kind: "tapback", memberId, messageId, reaction: "like" });
type Correction = Extract<SplitIntent, { kind: "correction" }>;
const correction = (revision: number, fields: Partial<Correction>): Correction =>
  ({ kind: "correction", messageIds: ["9"], revision, add: [], remove: [], total: null, close: false, ...fields });

function hundred(id = "s"): Split {
  const split = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds: ["maya"], names: [], count: null, total: usd(100), tip: null, label: null },
    { id, groupId: "g" });
  if (!split) throw new Error("no split");
  return split;
}

// sam confirms the $100 readback, and the shares open.
function opened(walletOf: (memberId: string) => string | undefined, storage = new SplitStorage(new DatabaseSync(":memory:"))) {
  const split = hundred();
  storage.create(split, 1);
  storage.postReadback(split.id, 1, "rb-1", 2);
  storage.confirmReadback(like("sam", "rb-1"), 3);
  const requests = storage.openShares(split.id, 1, walletOf, 4);
  return { storage, split, requests };
}

const bothWallets = (memberId: string) => new Map([["sam", samWallet], ["maya", mayaWallet]]).get(memberId);
const samOnly = (memberId: string) => (memberId === "sam" ? samWallet : undefined);

describe("round-4 blockers", () => {
  it("1. won't mark a wallet-backed share paid until its member confirmed it", () => {
    const { storage, split, requests: [maya] } = opened(bothWallets);
    expect(maya).toMatchObject({ memberId: "maya", amount: usd(50), inChat: true });
    expect(() => storage.markPaid(maya!.reference, 5)).toThrow(StaleSplit);
    expect(storage.request(maya!.reference)?.paidAt).toBeNull();
    expect(storage.get(split.id)?.status).toBe("settling");
    storage.postShareLine(maya!.reference, "line-maya");
    storage.confirmShare(like("maya", "line-maya"), 6);
    storage.markPaid(maya!.reference, 7);
    expect(storage.get(split.id)?.status).toBe("settled");
    storage.markPaid(maya!.reference, 8);
    expect(storage.request(maya!.reference)?.paidAt).toBe(7);
  });

  it("2. binds a posted message to one revision or share forever: old reactions can't confirm a corrected split", () => {
    const { storage, split, requests: [maya] } = opened(bothWallets);
    storage.postShareLine(maya!.reference, "line-maya");
    // An identical registration may be retried.
    storage.postShareLine(maya!.reference, "line-maya");
    expect(storage.apply(split.id, correction(1, { total: usd(60) }), 5)).toMatchObject({ changed: true, split: { revision: 2 } });
    // The same message ids registered for revision 2 are refused.
    expect(() => storage.postReadback(split.id, 2, "rb-1", 6)).toThrow();
    expect(() => storage.postReadback(split.id, 2, "line-maya", 6)).toThrow();
    storage.postReadback(split.id, 2, "rb-2", 6);
    storage.postReadback(split.id, 2, "rb-2", 6);
    // Replaying the old reactions confirms nothing.
    expect(storage.confirmReadback(like("sam", "rb-1"), 7)).toBeUndefined();
    expect(storage.get(split.id)?.status).toBe("draft");
    storage.confirmReadback(like("sam", "rb-2"), 8);
    const [maya2] = storage.openShares(split.id, 2, bothWallets, 9);
    expect(maya2?.amount).toBe(usd(30));
    expect(() => storage.postShareLine(maya2!.reference, "line-maya")).toThrow();
    expect(() => storage.postShareLine(maya2!.reference, "rb-2")).toThrow();
    expect(storage.confirmShare(like("maya", "line-maya"), 10)).toBeUndefined();
    expect(storage.confirmations(split.id)).toEqual([]);
    storage.postShareLine(maya2!.reference, "line-maya-2");
    expect(storage.confirmShare(like("maya", "line-maya-2"), 11)).toMatchObject({ revision: 2, amount: usd(30) });
  });

  it("3. freezes a split once a Solana Pay link is out: the $50 link can't be replaced by a $30 one", () => {
    const { storage, split, requests: [maya] } = opened(samOnly);
    expect(maya).toMatchObject({ memberId: "maya", amount: usd(50), inChat: false });
    expect(maya?.url).toMatch(/^solana:.*amount=50&/);
    expect(storage.apply(split.id, correction(1, { total: usd(60) }), 5)).toEqual({ rejection: "split_closed" });
    expect(storage.get(split.id)).toMatchObject({ status: "settling", split: { revision: 1, total: usd(100) } });
    expect(() => storage.openShares(split.id, 2, samOnly, 6)).toThrow(StaleSplit);
    expect(storage.openRequests(split.id).map((request) => [request.reference, request.amount])).toEqual([[maya!.reference, usd(50)]]);
    // The observed Solana Pay payment settles it, on its own path.
    storage.markPaid(maya!.reference, 7);
    expect(storage.get(split.id)?.status).toBe("settled");
  });

  it("4. voids a legacy request when migrating a file database with the exact 857a825 schema", () => {
    const dir = mkdtempSync(join(tmpdir(), "bluff-split-"));
    try {
      const file = join(dir, "bluff.db");
      const old = new DatabaseSync(file);
      old.exec(`
        CREATE TABLE IF NOT EXISTS payment_requests (
          reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, groupId TEXT NOT NULL, memberId TEXT NOT NULL,
          recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL, createdAt INTEGER NOT NULL, voidedAt INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS payment_requests_split ON payment_requests (splitId);
      `);
      old.prepare("INSERT INTO payment_requests (reference, splitId, groupId, memberId, recipient, mint, amount, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run("legacy", "s", "g", "maya", samWallet, splitConfig.usdcMint, "45000000", 1);
      old.close();

      const db = new DatabaseSync(file);
      const storage = new SplitStorage(db);
      // Still found by its reference, so a payment on-chain can be matched to it, but void.
      expect(storage.request("legacy")).toMatchObject({ revision: 0, amount: usd(45) });
      expect(storage.request("legacy")?.voidedAt).not.toBeNull();
      // No correction before the first opening.
      const { requests: [maya] } = opened(samOnly, storage);
      expect(storage.openRequests("s").map((request) => [request.reference, request.revision])).toEqual([[maya!.reference, 1]]);
      storage.markPaid(maya!.reference, 5);
      expect(storage.get("s")?.status).toBe("settled");
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("5. counts a member only when named positively: \"split with maya, not jo\" can't seat jo", () => {
    const names = new Map([["1001", "sam"], ["1002", "maya"], ["1004", "jo"]]);
    const read = (text: string, memberIds: string[]) => {
      const window: ChatWindow = { groupId: "g", messages: [{ messageId: "1", memberId: "1001", memberName: "sam", text, at: 0 }] };
      const intent: ModelIntent = {
        kind: "start", messageIds: ["1"], total: "$100", count: null, label: null, payerId: null, memberIds, names: [], removeMemberIds: [],
        claims: [], tipPercent: null, tipAmount: null, closeSeats: false,
      };
      return toIntent({ intent }, window, undefined, names);
    };
    for (const text of ["i paid $100, split with maya, not jo.", "i paid $100, split with maya without jo", "i paid $100, split with maya except jo"]) {
      expect(read(text, ["1004"]), text).toEqual({ rejection: "member_not_named" });
      expect(read(text, ["1002", "1004"]), text).toEqual({ rejection: "member_not_named" });
      expect(read(text, ["1002"]), text).toHaveProperty("intent.memberIds", ["1002"]);
    }
    // The readback names everyone in the split, so a swap shows.
    const result = read("i paid $100, split with maya, not jo.", ["1002"]);
    if (!("intent" in result) || result.intent.kind !== "start") throw new Error("not a start");
    const split = startSplit(result.intent, { id: "s", groupId: "g" })!;
    expect(readbackText(split, names)).toBe("$100. sam paid. sam, maya. $50 each. sam, 👍 if that's right.");
  });
});

const roster = new Map([["1001", "sam"], ["1002", "maya"], ["1003", "dev"], ["1004", "jo"], ["1005", "rin"]]);
const blank: ModelIntent = {
  kind: "start", messageIds: [], total: null, count: null, label: null, payerId: null, memberIds: [], names: [], removeMemberIds: [],
  claims: [], tipPercent: null, tipAmount: null, closeSeats: false,
};
type Said = { from: string; text: string; replyTo?: string; secondsAgo?: number };
// Messages a minute apart unless said otherwise, the last one newest; ids are 1-based positions.
function chat(messages: Said[]): ChatWindow {
  return {
    groupId: "g",
    messages: messages.map((message, index) => ({
      messageId: String(index + 1), memberId: message.from, memberName: roster.get(message.from) ?? "", text: message.text,
      at: 1_000_000 - (message.secondsAgo ?? (messages.length - 1 - index) * 60) * 1000,
      ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    })),
  };
}
const readChat = (messages: Said[], intent: Partial<ModelIntent>, split?: Split) =>
  toIntent({ intent: { ...blank, messageIds: [String(messages.length)], ...intent } }, chat(messages), split, roster);

const thai: Split = {
  ...hundred("thai"), groupId: "g", payerId: "1001", memberIds: ["1001", "1002", "1003", "1004"], total: usd(184),
  items: [{ id: "1", line: 0, label: "bill", amount: usd(184) }],
};

describe("round-4 minor findings", () => {
  it("matches a field the newest message supplies against the newest message only", () => {
    const tip = (tipAmount: string) => readChat([{ from: "1003", text: "tip $30?" }, { from: "1001", text: "tip $10", replyTo: "1" }],
      { kind: "tip", messageIds: ["1", "2"], tipAmount }, thai);
    expect(tip("$30")).toEqual({ rejection: "amount_not_in_message" });
    expect(tip("$10")).toHaveProperty("intent.tip", { amount: usd(10) });
    const count = (n: string) => readChat([{ from: "1002", text: "dinner was $90, split 4" }, { from: "1001", text: "ok, split 3", replyTo: "1" }],
      { messageIds: ["1", "2"], total: "$90", count: n });
    expect(count("4")).toEqual({ rejection: "amount_not_in_message" });
    expect(count("3")).toHaveProperty("intent.count", 3);
  });

  it("rejects an amount marked both as money and as a percent: \"$184 %\"", () => {
    for (const [text, total] of [["i paid $184 %, split with maya", "$184"], ["i paid $20%, split with maya", "$20"],
      ["i paid 20% dollars, split with maya", "20"], ["i paid 184 % usd, split with maya", "184"]] as const) {
      expect(readChat([{ from: "1001", text }], { total, memberIds: ["1002"] }), text).toEqual({ rejection: "bad_amount" });
    }
    expect(readChat([{ from: "1001", text: "i paid $184, split with maya" }], { total: "$184", memberIds: ["1002"] }))
      .toHaveProperty("intent.total", usd(184));
  });

  it("caps a percent tip at 100% in setTip itself", () => {
    expect(() => setTip(hundred(), { bps: 10_100n })).toThrow(RangeError);
    expect(() => setTip(hundred(), { bps: -1n })).toThrow(RangeError);
    expect(setTip(hundred(), { bps: 10_000n }).total).toBe(usd(200));
  });
});

describe("decision 1: the amount anywhere in the message, the payer tied to the amount", () => {
  it("takes the one bill amount from any sentence of the newest message", () => {
    expect(readChat([{ from: "1004", text: "brunch came to $96. split four ways" }], { total: "$96", count: "four" }))
      .toMatchObject({ intent: { total: usd(96), count: 4, payerId: "1004" } });
    expect(readChat([{ from: "1003", text: "sam paid for groceries, $57.80. split 3 ways" }], { total: "$57.80", count: "3" }))
      .toMatchObject({ intent: { total: usd(57.8), count: 3, payerId: "1001" } });
    expect(readChat([{ from: "1005", text: "ok the bill was $212.40. i paid. split 6" }], { total: "$212.40", count: "6" }))
      .toMatchObject({ intent: { total: usd(212.4), count: 6, payerId: "1005" } });
    expect(readChat([{ from: "1001", text: "dinner was $184. drinks were $40. split 4" }], { total: "$184", count: "4" }))
      .toEqual({ rejection: "ambiguous_amount" });
  });

  it("takes the amount from the same author's message just before, with nobody between and within two minutes", () => {
    const split4 = (messages: Said[]) => readChat(messages, { messageIds: messages.map((_, index) => String(index + 1)), total: "$184", count: "4" });
    expect(split4([{ from: "1001", text: "dinner was $184" }, { from: "1001", text: "split 4" }]))
      .toMatchObject({ intent: { total: usd(184), count: 4, payerId: "1001", messageIds: ["1", "2"] } });
    expect(split4([{ from: "1001", text: "dinner was $184", secondsAgo: 120 }, { from: "1001", text: "split 4", secondsAgo: 0 }]))
      .toHaveProperty("intent.total", usd(184));
    expect(split4([{ from: "1001", text: "dinner was $184", secondsAgo: 121 }, { from: "1001", text: "split 4", secondsAgo: 0 }]))
      .toEqual({ rejection: "amount_not_in_message" });
    expect(split4([{ from: "1001", text: "dinner was $184" }, { from: "1002", text: "so good" }, { from: "1001", text: "split 4" }]))
      .toEqual({ rejection: "amount_not_in_message" });
    expect(split4([{ from: "1002", text: "dinner was $184" }, { from: "1001", text: "split 4" }])).toEqual({ rejection: "amount_not_in_message" });
    // The newest message's own amount wins; nothing carries over.
    expect(readChat([{ from: "1001", text: "dinner was $184" }, { from: "1001", text: "no wait, $194. split 4" }], { total: "$184", count: "4" }))
      .toEqual({ rejection: "amount_not_in_message" });
  });

  it("never makes maya the payer of the $60 dinner when she paid for parking", () => {
    const parking = (payerId: string | null) => readChat([{ from: "1001", text: "maya paid for parking. dinner was $60, split with jo" }],
      { total: "$60", payerId, memberIds: ["1004"] });
    expect(parking("1002")).toEqual({ rejection: "payer_not_stated" });
    expect(parking(null)).toMatchObject({ intent: { payerId: "1001", memberIds: ["1004"], total: usd(60) } });
    // Said across two messages, the author of the amount's message paid.
    expect(readChat([{ from: "1001", text: "maya paid for parking. dinner was $60" }, { from: "1001", text: "split with jo" }],
      { messageIds: ["1", "2"], total: "$60", payerId: "1002", memberIds: ["1004"] })).toEqual({ rejection: "payer_not_stated" });
    // A stated payer counts in the amount's sentence.
    expect(readChat([{ from: "1003", text: "maya paid $60 for dinner. split with jo" }], { total: "$60", memberIds: ["1004"] }))
      .toHaveProperty("intent.payerId", "1002");
  });

  it("keeps what the bill was for only when it is words of the amount's sentence", () => {
    const label = (text: string, said: string) => readChat([{ from: "1001", text }], { total: "$60", count: "4", label: said });
    expect(label("$60 at the thai place, split 4", "the thai place")).toHaveProperty("intent.label", "the thai place");
    expect(label("dinner was $60, split 4", "Dinner")).toHaveProperty("intent.label", "dinner");
    expect(label("maya paid for parking. dinner was $60, split 4", "parking")).toHaveProperty("intent.label", null);
    expect(label("$60 at the thai place, split 4", "thai place")).toHaveProperty("intent.label", "thai place");
    expect(label("dinner was $60, split 4", "dinner!")).toHaveProperty("intent.label", "dinner");
    // Not in the message, a number, or a word that says nothing: no label.
    for (const said of ["sushi", "$60", "60", "the bill", "dinner 60"]) {
      expect(label("dinner was $60 for the bill, split 4", said), said).toHaveProperty("intent.label", null);
    }
  });
});

describe("decision 2: units of one receipt line are interchangeable", () => {
  const receipt: Receipt = {
    merchant: "Sushi Go", subtotal: usd(39.51), tax: 0n, tip: 0n, fees: 0n, total: usd(39.51),
    items: [{ label: "Salmon roll", quantity: 1, amount: usd(9.5) }, { label: "Tuna roll", quantity: 1, amount: usd(10) },
      { label: "Miso soup", quantity: 2, amount: usd(10.01) }, { label: "Beer", quantity: 1, amount: usd(5) }, { label: "Beer", quantity: 1, amount: usd(5) }],
  };
  const sushi = { ...startSplit({ kind: "start", messageIds: ["1"], payerId: "1005", memberIds: ["1002", "1003"], names: [], count: null,
    total: null, tip: null, label: null }, { id: "sushi", groupId: "g", receipt })!, groupId: "g" };
  const had = (text: string, from: string, itemIds: string[], split: Split = sushi) =>
    readChat([{ from, text }], { kind: "claim", claims: itemIds.map((itemId) => ({ itemId, memberIds: [from] })) }, split);

  it("claims an unclaimed unit for \"a miso soup\", the remaining one for \"the other\", and asks only between lines", () => {
    // Miso soup is items 3 and 4, one line; the beers are two lines.
    expect(had("i had a miso soup", "1002", ["4"])).toHaveProperty("intent.claims", [{ itemId: "3", memberIds: ["1002"] }]);
    const one = claim(sushi, "3", ["1002"]);
    expect(had("i had the other miso soup", "1003", ["3"], one)).toHaveProperty("intent.claims", [{ itemId: "4", memberIds: ["1003"] }]);
    expect(had("i had a miso soup", "1005", ["3"], claim(one, "4", ["1003"]))).toEqual({ rejection: "ambiguous_item" });
    expect(had("i had the second miso soup", "1003", ["4"])).toHaveProperty("intent.claims", [{ itemId: "4", memberIds: ["1003"] }]);
    expect(had("i had a roll", "1003", ["1"])).toEqual({ rejection: "ambiguous_item" });
    expect(had("i had a beer", "1003", ["5"])).toEqual({ rejection: "ambiguous_item" });
    expect(had("i had the first beer", "1003", ["5"])).toHaveProperty("intent.claims", [{ itemId: "5", memberIds: ["1003"] }]);
  });

  it("shares a line's total, so claim order never decides who pays the odd cent: dev always pays $5.01 of $10.01", () => {
    const line: Receipt = { merchant: null, subtotal: usd(10.01), tax: 0n, tip: 0n, fees: 0n, total: usd(10.01),
      items: [{ label: "Miso soup", quantity: 2, amount: usd(10.01) }] };
    const base = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds: ["maya", "dev"], names: [], count: null,
      total: null, tip: null, label: null }, { id: "s", groupId: "g", receipt: line })!;
    const shares = (split: Split) => Object.fromEntries(allocate(split).shares.map((share) => [share.memberId, share.amount]));
    const mayaFirst = claim(claim(base, "1", ["maya"]), "2", ["dev"]);
    const devFirst = claim(claim(base, "1", ["dev"]), "2", ["maya"]);
    expect(shares(mayaFirst)).toEqual({ sam: 0n, maya: usd(5), dev: usd(5.01) });
    expect(shares(devFirst)).toEqual(shares(mayaFirst));
  });
});

describe("ready for the transfer step", () => {
  it("checks a share is current inside the caller's BEGIN IMMEDIATE, and records the payment there", () => {
    const db = new DatabaseSync(":memory:");
    const { storage, split, requests: [maya] } = opened(bothWallets, new SplitStorage(db));
    storage.postShareLine(maya!.reference, "line-maya");
    storage.confirmShare(like("maya", "line-maya"), 5);
    db.exec("BEGIN IMMEDIATE");
    expect(storage.isCurrentShare(maya!.reference, 1)).toBe(true);
    expect(storage.isCurrentShare(maya!.reference, 2)).toBe(false);
    storage.markPaid(maya!.reference, 6);
    db.exec("COMMIT");
    expect(storage.get(split.id)?.status).toBe("settled");
  });

  it("stops calling a share current once a change voids it", () => {
    const { storage, split, requests: [maya] } = opened(bothWallets);
    storage.apply(split.id, correction(1, { total: usd(60) }), 5);
    expect(storage.isCurrentShare(maya!.reference, 1)).toBe(false);
  });
});
