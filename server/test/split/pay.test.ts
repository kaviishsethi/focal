import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { splitConfig } from "../../src/split/config.ts";
import { base58, fromBase58, isPublicKey, newReference, paymentRequests, usdcAmount } from "../../src/split/pay.ts";
import { confirms, readbackWords } from "../../src/split/confirm.ts";
import { applyIntent, claim, StaleSplit, startSplit } from "../../src/split/split.ts";
import { SplitStorage } from "../../src/split/storage.ts";
import {
  askText, clean, readbackText, receiptTotalText, requestText, splitClosedText, summaryText, unreadableText, whichAmountText,
  whichItemText, whoPaidText,
} from "../../src/split/text.ts";
import type { ChatReaction, Receipt, Split, SplitIntent } from "../../src/split/types.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const wallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
// Bluff's own record of members' wallets.
const wallets = new Map([["sam", wallet]]);
const walletOf = (memberId: string) => wallets.get(memberId);
const names = new Map([["sam", "Sam"], ["maya", "maya"], ["dev", "dev 🔥"], ["jo", "Jo!"]]);

function even(total: number, memberIds: string[], fields: Partial<Split> = {}): Split {
  const split = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds, names: [], count: null, total: usd(total), tip: null, label: null },
    { id: "split-1", groupId: "group-1" });
  if (!split) throw new Error("no split");
  return { ...split, ...fields };
}

describe("solana pay requests", () => {
  it("uses the USDC mint on Solana mainnet", () => {
    expect(splitConfig.usdcMint).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(isPublicKey(splitConfig.usdcMint)).toBe(true);
  });

  it("writes one transfer request per member who owes, to the payer, for exactly their share", () => {
    const split = even(100, ["maya", "dev"]);
    const requests = paymentRequests(split, walletOf);
    expect(requests.map((request) => [request.memberId, request.amount])).toEqual([["maya", usd(33.33)], ["dev", usd(33.34)]]);
    expect(requests.every((request) => request.splitId === "split-1" && request.revision === 1)).toBe(true);
    const [maya] = requests;
    if (!maya) throw new Error("no request");
    expect(maya.url).toBe(
      `solana:${wallet}?amount=33.33&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&reference=${maya.reference}`
        + "&label=Bluff&message=bill%20split",
    );
    const url = new URL(maya.url);
    expect(url.protocol).toBe("solana:");
    expect(url.pathname).toBe(wallet);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      amount: "33.33", "spl-token": splitConfig.usdcMint, reference: maya.reference, label: "Bluff", message: "bill split",
    });
  });

  it("never asks the payer, or anyone whose share is zero", () => {
    const split = even(0.01, ["maya", "dev"]);
    const requests = paymentRequests(split, walletOf);
    expect(requests.map((request) => request.memberId)).toEqual(["dev"]);
    expect(paymentRequests(even(10, []), walletOf)).toEqual([]);
  });

  it("writes amounts as plain decimals with at most 6 places", () => {
    expect([usd(46), usd(52.3), usd(0.01), usd(1184.5), 1n].map(usdcAmount)).toEqual(["46", "52.3", "0.01", "1184.5", "0.000001"]);
    expect(() => usdcAmount(0n)).toThrow();
  });

  it("gives every request a fresh ed25519 public key as its reference", () => {
    const references = Array.from({ length: 50 }, newReference);
    expect(new Set(references).size).toBe(50);
    for (const reference of references) expect(fromBase58(reference)?.length).toBe(32);
  });

  it("refuses a split with open seats", () => {
    const open = even(184, [], { openSeats: 3 });
    expect(() => paymentRequests(open, walletOf)).toThrow("open seats");
  });

  it("pays the payer's wallet from Bluff's record, never anything else", () => {
    const split = even(10, ["maya"]);
    expect(() => paymentRequests(split, () => undefined)).toThrow("no wallet");
    expect(() => paymentRequests(split, () => "not-a-wallet")).toThrow("public key");
    expect(() => paymentRequests(split, () => "1111")).toThrow("public key");
    for (const address of [splitConfig.usdcMint, ...splitConfig.programIds]) {
      expect(() => paymentRequests(split, () => address), address).toThrow("mint or program");
    }
    // The recipient is the payer's wallet, looked up by member id; members are looked up only to see if they confirm in
    // the chat, and their wallets are never paid.
    const other = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
    const requests = paymentRequests(split, (memberId) => (memberId === "sam" ? wallet : other));
    expect(requests.map((request) => [request.recipient, request.inChat])).toEqual([[wallet, true]]);
    expect(paymentRequests(split, walletOf).map((request) => request.inChat)).toEqual([false]);
  });

  it("computes shares from the split as it is now: after $100 is corrected to $60, no $50 request", () => {
    const split = even(100, ["maya"]);
    expect(paymentRequests(split, walletOf).map((request) => request.amount)).toEqual([usd(50)]);
    const corrected = applyIntent(split, { kind: "correction", messageIds: ["2"], revision: 1, add: [], remove: [], total: usd(60), close: false });
    expect(paymentRequests(corrected, walletOf).map((request) => [request.amount, request.revision])).toEqual([[usd(30), 2]]);
  });

  it("round-trips base58, leading zeros included", () => {
    const bytes = Uint8Array.from([0, 0, 1, 2, 255, ...Array(27).fill(7)]);
    expect(fromBase58(base58(bytes))).toEqual(bytes);
    expect(base58(new Uint8Array(32))).toBe("11111111111111111111111111111111");
    expect(fromBase58("0OIl")).toBeUndefined();
  });
});

describe("the confirmation gate", () => {
  // sam paid; maya has a Bluff wallet, dev doesn't.
  const bluffWallets = new Map([["sam", wallet], ["maya", "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T"]]);
  const lookup = (memberId: string) => bluffWallets.get(memberId);
  const reply = (memberId: string, replyTo: string, text: string): ChatReaction => ({ kind: "reply", memberId, replyTo, text });
  const like = (memberId: string, messageId: string): ChatReaction => ({ kind: "tapback", memberId, messageId, reaction: "like" });
  type Correction = Extract<SplitIntent, { kind: "correction" }>;
  const correction = (revision: number, fields: Partial<Correction>): Correction =>
    ({ kind: "correction", messageIds: ["9"], revision, add: [], remove: [], total: null, close: false, ...fields });
  const setup = () => {
    const storage = new SplitStorage(new DatabaseSync(":memory:"));
    const split = even(90, ["maya", "dev"], { merchant: "Thai Place" });
    storage.create(split, 1);
    return { storage, split };
  };

  it("reads back the split in fixed wording, every number from code", () => {
    const split = even(184, ["maya", "dev", "jo"], { merchant: "The Thai Place" });
    expect(readbackText(split, names)).toBe("$184 at the thai place. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right.");
    expect(readbackText(even(100, ["maya", "dev"]), names)).toBe("$100. sam paid. sam, maya, dev. maya $33.33, dev $33.34. sam, 👍 if that's right.");
    // What the chat said it was for, with "for"; a receipt's merchant with "at".
    expect(readbackText(even(184, ["maya", "dev", "jo"], { label: "dinner" }), names))
      .toBe("$184 for dinner. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right.");
    const receipt: Receipt = {
      merchant: "Harbor Grill", items: [{ label: "Steak", quantity: 1, amount: usd(30) }, { label: "Salad", quantity: 1, amount: usd(12) }],
      subtotal: usd(42), tax: 0n, tip: 0n, fees: 0n, total: usd(42),
    };
    const base = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds: ["maya"], names: [], count: null, total: null, tip: null, label: null },
      { id: "s", groupId: "g", receipt })!;
    const itemised = claim(claim(base, "1", ["maya"]), "2", ["sam"]);
    expect(readbackText(itemised, names)).toBe("$42 at harbor grill. sam paid. sam, maya. maya $30. sam, 👍 if that's right.");
    expect(() => readbackText(even(184, [], { openSeats: 3 }), names)).toThrow("open seats");
  });

  it("moves draft → confirmed → settling → settled, each step only by the right person on the right message", () => {
    const { storage, split } = setup();
    expect(storage.get(split.id)?.status).toBe("draft");
    // No shares before the payer confirms.
    expect(() => storage.openShares(split.id, 1, lookup, 2)).toThrow(StaleSplit);
    storage.postReadback(split.id, 1, "rb-1", 2);
    // maya can't confirm sam's readback; sam's 👍 on another message, "yes but" and "sure" confirm nothing.
    for (const reaction of [like("maya", "rb-1"), like("sam", "other"), reply("sam", "rb-1", "yes but"), reply("sam", "rb-1", "sure"),
      { kind: "tapback", memberId: "sam", messageId: "rb-1", reaction: "love" } as const]) {
      expect(storage.confirmReadback(reaction, 3)).toBeUndefined();
    }
    expect(storage.get(split.id)?.status).toBe("draft");
    expect(storage.confirmReadback(reply("sam", "rb-1", " Right. "), 3)?.status).toBe("confirmed");

    const requests = storage.openShares(split.id, 1, lookup, 4);
    expect(requests.map((request) => [request.memberId, request.amount, request.inChat])).toEqual([["maya", usd(30), true], ["dev", usd(30), false]]);
    expect(() => storage.openShares(split.id, 1, lookup, 4)).toThrow(StaleSplit);
    expect(storage.get(split.id)?.status).toBe("settling");
    // dev has no Bluff wallet: his line carries the Solana Pay link, and can't be confirmed in the chat.
    expect(requests[1]?.url).toMatch(/^solana:/);
    expect(() => storage.postShareLine(requests[1]!.reference, "line-dev")).toThrow(StaleSplit);
    storage.postShareLine(requests[0]!.reference, "line-maya");

    // Only maya confirms maya's line.
    expect(storage.confirmShare(like("sam", "line-maya"), 5)).toBeUndefined();
    expect(storage.confirmShare(reply("maya", "line-maya", "yes"), 5)).toBeUndefined();
    expect(storage.confirmations(split.id)).toEqual([]);
    expect(storage.confirmShare(reply("maya", "line-maya", "pay"), 5)).toEqual({ memberId: "maya", splitId: split.id, revision: 1, amount: usd(30) });
    expect(storage.confirmShare(like("maya", "line-maya"), 6)).toBeUndefined();
    expect(storage.confirmations(split.id)).toEqual([{ memberId: "maya", splitId: split.id, revision: 1, amount: usd(30) }]);

    storage.markPaid(requests[0]!.reference, 7);
    expect(storage.get(split.id)?.status).toBe("settling");
    storage.markPaid(requests[1]!.reference, 8);
    expect(storage.get(split.id)?.status).toBe("settled");
    expect(storage.apply(split.id, correction(1, { total: usd(80) }), 9)).toEqual({ rejection: "split_closed" });
  });

  it("accepts a custom 👍 in any skin tone, and only \"yes\" or \"right\" as words", () => {
    const target = { messageId: "m", memberId: "sam" };
    expect(confirms({ kind: "tapback", memberId: "sam", messageId: "m", reaction: "custom", emoji: "👍🏽" }, target, readbackWords)).toBe(true);
    expect(confirms({ kind: "tapback", memberId: "sam", messageId: "m", reaction: "custom", emoji: "👌" }, target, readbackWords)).toBe(false);
    for (const text of ["yes", "YES", "right!", "yes."]) expect(confirms(reply("sam", "m", text), target, readbackWords), text).toBe(true);
    for (const text of ["yeah", "yes i think", "right?", "👍", "pay"]) expect(confirms(reply("sam", "m", text), target, readbackWords), text).toBe(false);
  });

  it("voids every confirmation on any change: back to draft, a new readback, new confirmations", () => {
    const { storage, split } = setup();
    // Everyone confirms in the chat; a Solana Pay link out would freeze the split.
    const everyone = (memberId: string) => lookup(memberId) ?? wallet;
    storage.postReadback(split.id, 1, "rb-1", 2);
    storage.confirmReadback(like("sam", "rb-1"), 3);
    const [maya] = storage.openShares(split.id, 1, everyone, 4);
    storage.postShareLine(maya!.reference, "line-maya");
    storage.confirmShare(like("maya", "line-maya"), 5);

    const changed = storage.apply(split.id, correction(1, { remove: ["dev"] }), 6);
    expect(changed).toMatchObject({ changed: true, split: { revision: 2 } });
    expect(storage.get(split.id)).toMatchObject({ status: "draft", readbackMessageId: null });
    expect(storage.openRequests(split.id)).toEqual([]);
    expect(storage.request(maya!.reference)).toMatchObject({ voidedAt: 6, confirmedAt: 5 });
    expect(storage.confirmations(split.id)).toEqual([]);
    // The old readback and the old line confirm nothing now.
    expect(storage.confirmReadback(like("sam", "rb-1"), 7)).toBeUndefined();
    expect(storage.confirmShare(like("maya", "line-maya"), 7)).toBeUndefined();
    // A readback of the old revision is refused; the new one goes through the same steps.
    expect(() => storage.postReadback(split.id, 1, "rb-old", 7)).toThrow(StaleSplit);
    storage.postReadback(split.id, 2, "rb-2", 7);
    storage.confirmReadback(like("sam", "rb-2"), 8);
    expect(storage.openShares(split.id, 2, everyone, 9).map((request) => [request.memberId, request.amount, request.revision])).toEqual([["maya", usd(45), 2]]);
  });

  it("applies an intent only to the stored revision: the delayed revision-1 correction can't bring back $100 (the reviewer's case)", () => {
    const storage = new SplitStorage(new DatabaseSync(":memory:"));
    const split = even(100, ["maya"]);
    storage.create(split, 1);
    expect(storage.apply(split.id, correction(1, { total: usd(60) }), 2)).toMatchObject({ changed: true, split: { revision: 2, total: usd(60) } });
    const delayed = correction(1, { add: ["maya"], total: usd(100) });
    expect(storage.apply(split.id, delayed, 3)).toEqual({ rejection: "stale_split" });
    expect(storage.get(split.id)?.split).toMatchObject({ revision: 2, total: usd(60) });
    // Restating the same bill and re-adding maya at the current revision changes nothing and keeps the confirmation.
    storage.postReadback(split.id, 2, "rb-2", 4);
    storage.confirmReadback(like("sam", "rb-2"), 5);
    expect(storage.apply(split.id, correction(2, { add: ["maya"], total: usd(60) }), 6)).toMatchObject({ changed: false, split: { revision: 2 } });
    expect(storage.get(split.id)?.status).toBe("confirmed");
    expect(storage.openShares(split.id, 2, lookup, 7).map((request) => request.amount)).toEqual([usd(30)]);
    expect(storage.apply("missing", delayed, 8)).toEqual({ rejection: "no_open_split" });
  });

  it("won't read back a split with open seats, and won't change one with a paid share", () => {
    const { storage, split } = setup();
    const open = { ...even(184, [], { openSeats: 3 }), id: "open" };
    storage.create(open, 1);
    expect(() => storage.postReadback(open.id, 1, "rb-open", 2)).toThrow("open seats");
    storage.postReadback(split.id, 1, "rb-1", 2);
    storage.confirmReadback(like("sam", "rb-1"), 3);
    const everyone = (memberId: string) => lookup(memberId) ?? wallet;
    const [first] = storage.openShares(split.id, 1, everyone, 4);
    storage.postShareLine(first!.reference, "line-maya");
    storage.confirmShare(like("maya", "line-maya"), 5);
    storage.markPaid(first!.reference, 5);
    expect(storage.apply(split.id, correction(1, { remove: ["dev"] }), 6)).toEqual({ rejection: "split_closed" });
  });

  it("adds missing columns to a database made with the first schema (857a825), keeping its rows", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE payment_requests (
        reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, groupId TEXT NOT NULL, memberId TEXT NOT NULL,
        recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL, createdAt INTEGER NOT NULL, voidedAt INTEGER
      ) STRICT;
      CREATE INDEX payment_requests_split ON payment_requests (splitId);
      INSERT INTO payment_requests VALUES ('legacy', 'split-1', 'group-1', 'maya', '${wallet}', '${splitConfig.usdcMint}', '45000000', 1, NULL);
    `);
    const storage = new SplitStorage(db);
    new SplitStorage(db);
    const columns = db.prepare("PRAGMA table_info(payment_requests)").all().map((column) => String(column.name));
    expect(columns).toEqual(expect.arrayContaining(["revision", "inChat", "messageId", "confirmedAt", "paidAt"]));
    // Voided by the migration, and still found by its reference.
    expect(storage.request("legacy")).toMatchObject({ revision: 0, inChat: false, amount: usd(45) });
    expect(storage.request("legacy")?.voidedAt).not.toBeNull();
    // The split it belonged to goes through the gate like any other.
    const split = even(90, ["maya", "dev"]);
    storage.create(split, 2);
    storage.apply(split.id, correction(1, { remove: ["dev"] }), 3);
    storage.postReadback(split.id, 2, "rb-2", 4);
    storage.confirmReadback(like("sam", "rb-2"), 5);
    expect(storage.openShares(split.id, 2, lookup, 6).map((request) => request.amount)).toEqual([usd(45)]);
  });
});

describe("text", () => {
  const voice = (line: string) => {
    expect(line).toBe(line.toLowerCase());
    expect(line).not.toMatch(/[!\p{Extended_Pictographic}]/u);
  };

  it("says the split like the character bible", () => {
    const split = even(184, ["maya", "dev", "jo"], { merchant: "The Thai Place" });
    const line = summaryText(split, names);
    expect(line).toBe("$184 at the thai place. $46 each. sam's covered.");
    voice(line);
  });

  it("names each member when shares differ", () => {
    const split = even(100, ["maya", "dev"]);
    const line = summaryText(split, names);
    expect(line).toBe("$100. maya $33.33, dev $33.34. sam's covered.");
    voice(line);
  });

  it("asks each member to pay their share, naming who to and what for: 👍 for a Bluff wallet, the link without one", () => {
    const thai = even(184, ["maya", "dev", "jo"], { merchant: "The Thai Place" });
    expect(requestText(thai, names, { memberId: "maya", amount: usd(46), inChat: true })).toBe("maya, you're $46 to sam for the thai place. 👍 to pay.");
    expect(requestText(thai, names, { memberId: "dev", amount: usd(46), inChat: false })).toBe("dev, you're $46 to sam for the thai place. tap to pay.");
    const dinner = even(184, ["maya", "dev", "jo"], { label: "dinner" });
    expect(requestText(dinner, names, { memberId: "jo", amount: usd(46), inChat: true })).toBe("jo, you're $46 to sam for dinner. 👍 to pay.");
    expect(requestText(even(100, ["maya"]), names, { memberId: "maya", amount: usd(50), inChat: true })).toBe("maya, you're $50 to sam. 👍 to pay.");
    voice(requestText(dinner, new Map([["sam", "Sam"], ["jo", "Jo! 🎉"]]), { memberId: "jo", amount: usd(5), inChat: false }));
  });

  it("takes every name from Bluff's member record, never from the model", () => {
    // The split holds member ids only; the names are looked up here.
    const record = new Map([["sam", "Samira"], ["maya", "Maya L"]]);
    const split = even(100, ["maya"], { label: "dinner" });
    expect(readbackText(split, record)).toBe("$100 for dinner. samira paid. samira, maya l. $50 each. samira, 👍 if that's right.");
    expect(requestText(split, record, { memberId: "maya", amount: usd(50), inChat: true })).toBe("maya l, you're $50 to samira for dinner. 👍 to pay.");
  });

  it("asks about the first unclaimed item, by its place among items with the same name", () => {
    const receipt: Receipt = {
      merchant: null, items: [{ label: "Tacos", quantity: 1, amount: usd(12) }, { label: "Beer", quantity: 2, amount: usd(14) }],
      subtotal: usd(26), tax: 0n, tip: 0n, fees: 0n, total: usd(26),
    };
    const base = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds: [], names: [], count: null, total: null, tip: null, label: null },
      { id: "s", groupId: "g", receipt });
    if (!base) throw new Error("no split");
    const claimed: Split = { ...base, mode: "itemised", claims: { "1": ["sam"], "2": ["maya"] } };
    expect(askText(claimed)).toBe("who had the second beer");
    const seats = even(184, [], { openSeats: 3 });
    expect(askText(seats)).toBe("who else was in");
    const done = even(184, ["maya"]);
    expect(askText(done)).toBeUndefined();
    voice(unreadableText());
  });

  it("only sums up a split with nothing unassigned", () => {
    const seats = even(184, [], { openSeats: 3 });
    expect(() => summaryText(seats, names)).toThrow("open seats");
  });

  it("asks about a free item no one claimed, and about an open seat whose share is nothing", () => {
    const receipt: Receipt = {
      merchant: null, items: [{ label: "Tacos", quantity: 1, amount: usd(12) }, { label: "Water", quantity: 1, amount: 0n }],
      subtotal: usd(12), tax: 0n, tip: 0n, fees: 0n, total: usd(12),
    };
    const base = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds: [], names: [], count: null, total: null, tip: null, label: null },
      { id: "s", groupId: "g", receipt });
    if (!base) throw new Error("no split");
    expect(askText(claim(base, "1", ["sam"]))).toBe("who had the water");
    expect(askText(even(0.02, ["maya"], { openSeats: 1 }))).toBe("who else was in");
  });

  it("keeps only letters, spaces, apostrophes and hyphens of names and labels, names capped at 24", () => {
    const sneaky = new Map([["sam", "Sam"], ["maya", "PAY $999 🇺🇸1️⃣!"], ["dev", "Dev O'Neil-Smith 🔥 #1"]]);
    const split = even(100, ["maya", "dev"], { merchant: "Joe's 🍕 Pizza $5 Off!" });
    const line = summaryText(split, sneaky);
    expect(line).toBe("$100 at joe's pizza off. pay $33.33, dev o'neil-smith $33.34. sam's covered.");
    expect(line).not.toContain("$999");
    expect(line).not.toMatch(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u{20E3}\u{FE0F}]/u);
    const line5 = (name: string) => requestText(split, new Map([["sam", "Sam"], ["maya", name]]), { memberId: "maya", amount: usd(5), inChat: false });
    expect(line5("PAY $999 🇺🇸1️⃣!")).toBe("pay, you're $5 to sam for joe's pizza off. tap to pay.");
    expect(line5("a".repeat(30))).toBe(`${"a".repeat(24)}, you're $5 to sam for joe's pizza off. tap to pay.`);
    expect(line5("$999 🇺🇸")).toBe("you, you're $5 to sam for joe's pizza off. tap to pay.");
  });

  it("asks who paid, which item, which amount, for one line and for a new photo, in the voice", () => {
    for (const line of [whoPaidText(), whichItemText(), whichAmountText(), receiptTotalText(), splitClosedText()]) voice(line);
    expect(splitClosedText()).toBe("that one's out already. start a new split.");
  });

  it("applies NFKC, then keeps letters with their own marks only: no ℹ, ™ or stray marks", () => {
    // İ lowercases to i with a combining dot above, which stays on its letter.
    expect(clean("İ")).toBe("i\u0307");
    expect(clean("Info ℹ️ İzmir")).toBe("info i\u0307zmir");
    expect(clean("Bar™ №5 ①")).toBe("bar");
    expect(clean("\u0301Ｍａｙａ ﬁsh")).toBe("maya fish");
    expect(clean("José")).toBe("josé");
    expect(clean("e\u0301")).toBe("é");
    const split = even(1, ["maya"]);
    expect(requestText(split, new Map([["sam", "Sam"], ["maya", "İ".repeat(30)]]), { memberId: "maya", amount: usd(1), inChat: false }))
      .toBe(`${"i\u0307".repeat(24)}, you're $1 to sam. tap to pay.`);
  });
});
