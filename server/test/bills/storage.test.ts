// The bill engine: Solana Pay requests, the confirmation gate a bill moves through, the scope every target carries, a
// share's payment claimed atomically with the amount guard's confirmation, and the one schema this build opens.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { billConfig, BillStorage, confirms, readbackWords, requestText, StaleBill } from "../../src/bills/index.ts";
import type { Bill, ChatReaction, ChatScope } from "../../src/bills/index.ts";
import { base58, fromBase58, isPublicKey, newReference, paymentRequests, usdcAmount } from "../../src/bills/pay.ts";
import { clean } from "../../src/bills/text.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const samWallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const mayaWallet = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const scope: ChatScope = { app: "imessage", groupId: "g" };
const groupA: ChatScope = { app: "telegram", groupId: "-100" };
const groupB: ChatScope = { app: "telegram", groupId: "-200" };
const like = (memberId: string, messageId: string): ChatReaction => ({ kind: "tapback", memberId, messageId, reaction: "like" });
const reply = (memberId: string, replyTo: string, text: string): ChatReaction => ({ kind: "reply", memberId, replyTo, text });
const pay = (memberId: string, replyTo: string) => reply(memberId, replyTo, "pay");
// Bluff's own record of the group's members, each with a distinct handle.
const members = (entries: [string, string][]) =>
  new Map(entries.map(([memberId, name], index) => [memberId, { name, handle: `+1617555${1000 + index}` }]));

/** maya owes sam `dollars`: a lost wager's bill. */
function owes(dollars = 50, fields: Partial<Bill> = {}): Bill {
  return { id: "b", groupId: "g", revision: 1, payerId: "sam", debtorId: "maya", amount: usd(dollars), sourceMessageId: "1", ...fields };
}
const bothWallets = new Map([["sam", samWallet], ["maya", mayaWallet]]);
const samOnly = new Map<string, string | null>([["sam", samWallet], ["maya", null]]);

let event = 0;
/** A member's confirmation of a line under a fresh chat event, with a stand-in for the amount guard's confirmation. */
function confirmLine(storage: BillStorage, reaction: ChatReaction, now: number, where: ChatScope = scope) {
  const id = ++event;
  return storage.confirmShare(where, `event-${id}`, reaction, now, () => id)?.confirmation;
}

/** A bill in `where`, its readback posted as "42" and maya's line as "43", as Telegram numbers them per chat. */
function posted(storage: BillStorage, where: ChatScope, id = "b") {
  storage.create(owes(50, { id, groupId: where.groupId }), where.app, 1);
  storage.postReadback(id, 1, "42", 2);
  return {
    confirm: () => storage.confirmReadback(where, like("sam", "42"), 3),
    open: () => {
      const [maya] = storage.openShares(id, 1, bothWallets, 4);
      storage.postShareLine(maya!.reference, "43", 5);
      return maya!;
    },
  };
}

describe("solana pay requests", () => {
  it("uses the USDC mint on Solana mainnet", () => {
    expect(billConfig.usdcMint).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(isPublicKey(billConfig.usdcMint)).toBe(true);
  });

  it("writes the debtor's one transfer request, to the payer, for exactly the bill", () => {
    const [maya, ...others] = paymentRequests(owes(33.33), samOnly);
    expect(others).toEqual([]);
    expect(maya).toMatchObject({ billId: "b", revision: 1, groupId: "g", memberId: "maya", amount: usd(33.33), inChat: false });
    expect(maya!.url).toBe(
      `solana:${samWallet}?amount=33.33&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&reference=${maya!.reference}`
        + "&label=Bluff&message=bluff%20bill",
    );
    const url = new URL(maya!.url);
    expect(url.pathname).toBe(samWallet);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      amount: "33.33", "spl-token": billConfig.usdcMint, reference: maya!.reference, label: "Bluff", message: "bluff bill",
    });
  });

  it("never asks the payer, nor for nothing, and refuses a bill with no single debtor", () => {
    expect(paymentRequests(owes(10, { debtorId: "sam" }), new Map([["sam", samWallet]]))).toEqual([]);
    expect(paymentRequests(owes(0), samOnly)).toEqual([]);
    expect(() => paymentRequests(owes(10, { debtorId: null }), samOnly)).toThrow("no single debtor");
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

  it("pays the payer's wallet from Bluff's record, never anything else", () => {
    const bill = owes(10);
    const payerWallet = (address: string | null) => new Map([["sam", address], ["maya", null]]);
    expect(() => paymentRequests(bill, payerWallet(null))).toThrow("no wallet on record");
    expect(() => paymentRequests(bill, payerWallet("not-a-wallet"))).toThrow("public key");
    expect(() => paymentRequests(bill, payerWallet("1111"))).toThrow("public key");
    for (const address of [billConfig.usdcMint, ...billConfig.programIds]) {
      expect(() => paymentRequests(bill, payerWallet(address)), address).toThrow("mint or program");
    }
    // A debtor left out of the lookup is an error, never read as "no wallet".
    expect(() => paymentRequests(bill, new Map([["sam", samWallet]]))).toThrow("no wallet lookup");
    // The recipient is the payer's wallet; the debtor's is looked up only to see if they confirm in the chat.
    expect(paymentRequests(bill, bothWallets).map((request) => [request.recipient, request.inChat])).toEqual([[samWallet, true]]);
  });

  it("round-trips base58, leading zeros included", () => {
    const bytes = Uint8Array.from([0, 0, 1, 2, 255, ...Array(27).fill(7)]);
    expect(fromBase58(base58(bytes))).toEqual(bytes);
    expect(base58(new Uint8Array(32))).toBe("11111111111111111111111111111111");
    expect(fromBase58("0OIl")).toBeUndefined();
  });
});

describe("the confirmation gate", () => {
  it("moves draft → confirmed → settling → settled, each step only by the right person on the right message", () => {
    const storage = new BillStorage(new DatabaseSync(":memory:"));
    const bill = owes(30);
    storage.create(bill, "imessage", 1);
    expect(storage.get(bill.id)?.status).toBe("draft");
    // No share before the payer confirms.
    expect(() => storage.openShares(bill.id, 1, bothWallets, 2)).toThrow(StaleBill);
    storage.postReadback(bill.id, 1, "rb-1", 2);
    // maya can't confirm sam's readback; sam's 👍 on another message, "yes but" and "sure" confirm nothing.
    for (const reaction of [like("maya", "rb-1"), like("sam", "other"), reply("sam", "rb-1", "yes but"), reply("sam", "rb-1", "sure"),
      { kind: "tapback", memberId: "sam", messageId: "rb-1", reaction: "love" } as const]) {
      expect(storage.confirmReadback(scope, reaction, 3)).toBeUndefined();
    }
    expect(storage.get(bill.id)?.status).toBe("draft");
    expect(storage.confirmReadback(scope, reply("sam", "rb-1", " Right. "), 3)?.status).toBe("confirmed");

    const [maya] = storage.openShares(bill.id, 1, bothWallets, 4);
    expect(maya).toMatchObject({ memberId: "maya", amount: usd(30), inChat: true });
    expect(() => storage.openShares(bill.id, 1, bothWallets, 4)).toThrow(StaleBill);
    expect(storage.get(bill.id)?.status).toBe("settling");
    storage.postShareLine(maya!.reference, "line-maya", 4);

    // Only maya confirms maya's line, and only with 👍 or "pay".
    expect(confirmLine(storage, like("sam", "line-maya"), 5)).toBeUndefined();
    expect(confirmLine(storage, reply("maya", "line-maya", "yes"), 5)).toBeUndefined();
    expect(confirmLine(storage, pay("maya", "line-maya"), 5)).toEqual({ memberId: "maya", billId: bill.id, revision: 1, amount: usd(30) });
    expect(confirmLine(storage, like("maya", "line-maya"), 6)).toBeUndefined();

    storage.markPaid(maya!.reference, 7);
    expect(storage.get(bill.id)?.status).toBe("settled");
  });

  it("accepts a custom 👍 in any skin tone, and only \"yes\" or \"right\" as words", () => {
    const target = { messageId: "m", memberId: "sam" };
    expect(confirms({ kind: "tapback", memberId: "sam", messageId: "m", reaction: "custom", emoji: "👍🏽" }, target, readbackWords)).toBe(true);
    expect(confirms({ kind: "tapback", memberId: "sam", messageId: "m", reaction: "custom", emoji: "👌" }, target, readbackWords)).toBe(false);
    for (const text of ["yes", "YES", "right!", "yes."]) expect(confirms(reply("sam", "m", text), target, readbackWords), text).toBe(true);
    for (const text of ["yeah", "yes i think", "right?", "👍", "pay"]) expect(confirms(reply("sam", "m", text), target, readbackWords), text).toBe(false);
  });

  it("won't mark a wallet-backed share paid until its member confirmed it, and records it once", () => {
    const storage = new BillStorage(new DatabaseSync(":memory:"));
    const a = posted(storage, scope);
    a.confirm();
    const line = a.open();
    expect(() => storage.markPaid(line.reference, 5)).toThrow(StaleBill);
    expect(storage.request(line.reference)?.paidAt).toBeNull();
    confirmLine(storage, like("maya", "43"), 6);
    storage.markPaid(line.reference, 7);
    expect(storage.get("b")?.status).toBe("settled");
    storage.markPaid(line.reference, 8);
    expect(storage.request(line.reference)?.paidAt).toBe(7);
  });

  it("binds a posted message to one readback or share forever", () => {
    const storage = new BillStorage(new DatabaseSync(":memory:"));
    const a = posted(storage, scope);
    // An identical registration may be retried; any other is refused.
    storage.postReadback("b", 1, "42", 2);
    a.confirm();
    const [maya] = storage.openShares("b", 1, bothWallets, 4);
    expect(() => storage.postShareLine(maya!.reference, "42", 4)).toThrow();
    storage.postShareLine(maya!.reference, "43", 5);
    storage.postShareLine(maya!.reference, "43", 5);
    expect(() => storage.postShareLine(maya!.reference, "44", 5)).toThrow("already posted");
    expect(confirmLine(storage, like("maya", "42"), 6)).toBeUndefined();
  });

  it("settles a Solana Pay share whenever its payment is observed, unconfirmed in the chat", () => {
    const storage = new BillStorage(new DatabaseSync(":memory:"));
    storage.create(owes(50), "imessage", 1);
    storage.postReadback("b", 1, "rb", 2);
    storage.confirmReadback(scope, like("sam", "rb"), 3);
    const [maya] = storage.openShares("b", 1, samOnly, 4);
    expect(maya).toMatchObject({ inChat: false, amount: usd(50) });
    expect(maya?.url).toMatch(/^solana:.*amount=50&/);
    expect(() => storage.postShareLine(maya!.reference, "line", 5)).toThrow(StaleBill);
    storage.markPaid(maya!.reference, 7);
    expect(storage.get("b")?.status).toBe("settled");
  });

  it("checks a share is current inside the caller's BEGIN IMMEDIATE, and records the payment there", () => {
    const db = new DatabaseSync(":memory:");
    const storage = new BillStorage(db);
    const a = posted(storage, scope);
    a.confirm();
    const line = a.open();
    confirmLine(storage, like("maya", "43"), 5);
    db.exec("BEGIN IMMEDIATE");
    expect(storage.isCurrentShare(line.reference, 1)).toBe(true);
    expect(storage.isCurrentShare(line.reference, 2)).toBe(false);
    storage.markPaid(line.reference, 6);
    db.exec("COMMIT");
    expect(storage.get("b")?.status).toBe("settled");
  });
});

describe("scope: bill targets are app, group and message ID", () => {
  let next = 0;
  const claim = (storage: BillStorage, where: ChatScope, reaction: ChatReaction | null, eventId = `e-${++next}`) =>
    storage.confirmShare(where, eventId, reaction, 6, () => ++next);

  it("a 👍 on message 42 in group B never touches group A's readback 42", () => {
    const storage = new BillStorage(new DatabaseSync(":memory:"));
    const a = posted(storage, groupA, "a");
    expect(storage.confirmReadback(groupB, like("sam", "42"), 3)).toBeUndefined();
    expect(storage.confirmReadback({ app: "imessage", groupId: "-100" }, like("sam", "42"), 3)).toBeUndefined();
    expect(storage.readbackBill(groupB, "42")).toBeUndefined();
    expect(storage.get("a")?.status).toBe("draft");

    // Group B's own bill can use the same message IDs, and each binding stays in its own group.
    const b = posted(storage, groupB, "b");
    expect(storage.readbackBill(groupB, "42")?.bill.id).toBe("b");
    expect(a.confirm()?.bill.id).toBe("a");
    expect(storage.get("b")?.status).toBe("draft");
    const line = a.open();
    b.confirm();
    b.open();
    expect(claim(storage, groupB, pay("maya", "43"))?.request.billId).toBe("b");
    expect(storage.request(line.reference)?.confirmedAt).toBeNull();
    expect(storage.openLines(groupA, "maya").map((open) => open.reference)).toEqual([line.reference]);
    expect(storage.openLines(groupB, "maya")).toEqual([]);
  });

  it("fails closed on a target with no scope", () => {
    const storage = new BillStorage(new DatabaseSync(":memory:"));
    expect(() => storage.create(owes(50, { groupId: "-100" }), "", 1)).toThrow(TypeError);
    expect(() => storage.create(owes(50, { groupId: "" }), "telegram", 1)).toThrow(TypeError);
    const a = posted(storage, groupA);
    for (const where of [{ app: "", groupId: "-100" }, { app: "telegram", groupId: "" }, undefined as unknown as ChatScope]) {
      expect(storage.confirmReadback(where, like("sam", "42"), 3)).toBeUndefined();
      expect(storage.readbackBill(where, "42")).toBeUndefined();
    }
    a.confirm();
    a.open();
    expect(claim(storage, { app: "telegram", groupId: "" }, pay("maya", "43"))).toBeUndefined();
    expect(storage.openLines({ app: "", groupId: "-100" }, "maya")).toEqual([]);
  });
});

describe("share payments", () => {
  function opened() {
    const db = new DatabaseSync(":memory:");
    const wallets = new WalletStorage(db);
    const storage = new BillStorage(db);
    const a = posted(storage, groupA);
    a.confirm();
    const line = a.open();
    const record = (eventId: string) => () => wallets.recordConfirmation({
      handle: "+14155550002", kind: "share", ref: `${line.reference}#1`, amountMicros: line.amount, eventId, at: 6,
    }).id;
    return { db, storage, line, record };
  }

  it("claims the share, the amount guard's confirmation and the pending mark together, or none of them", () => {
    const { db, storage, line, record } = opened();
    // A failure inside the claim (here, the guard refusing a reused event ID) leaves nothing behind.
    db.prepare(`INSERT INTO money_confirmations (event_id, handle, kind, ref, amount_micros, confirmed_at, expires_at)
      VALUES ('reused', 'someone', 'basket', 'x', 1, 0, 1)`).run();
    expect(() => storage.confirmShare(groupA, "reused", pay("maya", "43"), 6, record("reused"))).toThrow();
    expect(storage.request(line.reference)).toMatchObject({ confirmedAt: null, confirmEventId: null, confirmationId: null });
    expect(db.prepare("SELECT count(*) AS count FROM share_events").get()).toEqual({ count: 0 });

    const claimed = storage.confirmShare(groupA, "e1", pay("maya", "43"), 6, record("e1"));
    const guard = db.prepare("SELECT id FROM money_confirmations WHERE event_id = 'e1'").get();
    expect(claimed).toMatchObject({ resumed: false, confirmationId: Number(guard!.id), confirmation: { memberId: "maya", amount: usd(50) } });
    expect(storage.request(line.reference)).toMatchObject({ confirmedAt: 6, confirmEventId: "e1", confirmationId: Number(guard!.id) });
  });

  it("resumes an unfinished payment by its event on replay, and does nothing once its outcome is recorded", () => {
    const { storage, line, record } = opened();
    const first = storage.confirmShare(groupA, "e1", pay("maya", "43"), 6, record("e1"))!;
    // The same event again (a stop before the outcome was recorded) resumes under the same confirmation.
    const again = storage.confirmShare(groupA, "e1", pay("maya", "43"), 7, () => { throw new Error("not recorded twice"); });
    expect(again).toMatchObject({ resumed: true, confirmationId: first.confirmationId });
    // Another event on the same line confirms nothing while it's in flight.
    expect(storage.confirmShare(groupA, "e2", like("maya", "43"), 7, record("e2"))).toBeUndefined();
    storage.settlePayment(line.reference, first.confirmationId, "paid", 8);
    expect(storage.confirmShare(groupA, "e1", pay("maya", "43"), 9, record("e1"))).toBeUndefined();
    expect(storage.request(line.reference)?.paidAt).toBe(8);
  });

  it("keeps an ambiguous payment frozen until it's reconciled, and frees it after a proven failure", () => {
    const { storage, line, record } = opened();
    const first = storage.confirmShare(groupA, "e1", pay("maya", "43"), 6, record("e1"))!;
    storage.settlePayment(line.reference, first.confirmationId, "ambiguous", 7);
    // An ambiguous payment is never resumed or confirmed again until it's reconciled.
    expect(storage.confirmShare(groupA, "e1", pay("maya", "43"), 8, record("e1"))).toBeUndefined();
    expect(storage.confirmShare(groupA, "e3", pay("maya", "43"), 8, record("e3"))).toBeUndefined();
    storage.settlePayment(line.reference, first.confirmationId, "failed", 9);
    expect(storage.request(line.reference)).toMatchObject({ confirmedAt: null, confirmationId: null, ambiguousAt: null });
  });

  it("lets a failed payment be confirmed again by a new event, and pays it at most once", () => {
    const { storage, line, record } = opened();
    const first = storage.confirmShare(groupA, "e1", pay("maya", "43"), 6, record("e1"))!;
    storage.settlePayment(line.reference, first.confirmationId, "failed", 7);
    // The failed event itself stays decided.
    expect(storage.confirmShare(groupA, "e1", pay("maya", "43"), 8, record("e1"))).toBeUndefined();
    const second = storage.confirmShare(groupA, "e2", like("maya", "43"), 8, record("e2"))!;
    expect(second).toMatchObject({ resumed: false });
    expect(second.confirmationId).not.toBe(first.confirmationId);
    expect(() => storage.settlePayment(line.reference, first.confirmationId, "paid", 9)).toThrow("No payment under that confirmation");
    storage.settlePayment(line.reference, second.confirmationId, "paid", 9);
    expect(storage.confirmShare(groupA, "e3", like("maya", "43"), 10, record("e3"))).toBeUndefined();
    storage.settlePayment(line.reference, second.confirmationId, "failed", 11);
    expect(storage.request(line.reference)).toMatchObject({ paidAt: 9, confirmationId: second.confirmationId });
    expect(storage.get("b")?.status).toBe("settled");
  });

  it("decides a bare \"pay\" once: a no-match stays one on redelivery", () => {
    const { storage, record } = opened();
    expect(storage.confirmShare(groupA, "bare", null, 6, record("bare"))).toBeUndefined();
    expect(storage.confirmShare(groupA, "bare", pay("maya", "43"), 7, record("bare"))).toBeUndefined();
    expect(storage.openLines(groupA, "maya")).toHaveLength(1);
  });
});

describe("openShares takes data, and re-checks before writing", () => {
  const confirmed = () => {
    const db = new DatabaseSync(":memory:");
    const storage = new BillStorage(db);
    storage.create(owes(100), "imessage", 1);
    storage.postReadback("b", 1, "rb-1", 2);
    storage.confirmReadback(scope, like("sam", "rb-1"), 3);
    return { db, storage };
  };
  const requestRows = (db: DatabaseSync) => db.prepare("SELECT COUNT(*) AS n FROM payment_requests").get();

  it("refuses a wallet map missing the debtor, writing nothing", () => {
    const { db, storage } = confirmed();
    expect(() => storage.openShares("b", 1, new Map([["sam", samWallet]]), 4)).toThrow("no wallet lookup");
    expect(requestRows(db)).toEqual({ n: 0 });
    expect(storage.get("b")?.status).toBe("confirmed");
  });

  it("copies the caller's lookup before its transaction, so none of the caller's code runs inside it", () => {
    const { db, storage } = confirmed();
    const inside: boolean[] = [];
    class Watched extends Map<string, string | null> {
      override get(key: string) {
        inside.push(Boolean((db as DatabaseSync & { isTransaction?: boolean }).isTransaction));
        return super.get(key);
      }
    }
    expect(storage.openShares("b", 1, new Watched([["sam", samWallet], ["maya", null]]), 4)).toHaveLength(1);
    expect(inside).not.toContain(true);
  });

  it("leaves the bill confirmed and nothing open when its insert fails inside the caller's transaction", () => {
    const { db, storage } = confirmed();
    db.exec(`CREATE TEMP TRIGGER fail_insert BEFORE INSERT ON payment_requests BEGIN SELECT RAISE(ABORT, 'forced'); END`);
    db.exec("BEGIN IMMEDIATE");
    expect(() => storage.openShares("b", 1, samOnly, 4)).toThrow("forced");
    db.exec("COMMIT");
    expect(requestRows(db)).toEqual({ n: 0 });
    expect(storage.get("b")?.status).toBe("confirmed");
    db.exec("DROP TRIGGER temp.fail_insert");
    expect(storage.openShares("b", 1, samOnly, 5)).toHaveLength(1);
  });

  it("confirms nothing when the reaction's getter changes the bill mid-check", () => {
    const storage = new BillStorage(new DatabaseSync(":memory:"));
    storage.create(owes(100), "imessage", 1);
    storage.postReadback("b", 1, "rb-1", 2);
    let reads = 0;
    const sneaky = {
      kind: "tapback", messageId: "rb-1", reaction: "like",
      get memberId() {
        reads += 1;
        if (reads === 1) storage.confirmReadback(scope, like("sam", "rb-1"), 3);
        return "sam";
      },
    } as ChatReaction;
    // The reaction is copied first: its getter's own confirmation lands, and the copy finds the bill no longer in draft.
    expect(storage.confirmReadback(scope, sneaky, 4)).toBeUndefined();
    expect(reads).toBe(1);
    expect(storage.get("b")?.status).toBe("confirmed");
  });
});

describe("only this build's schema opens", () => {
  const objects = (db: DatabaseSync) => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
  // This build's tables and indexes, written with other whitespace: the layout bill splits wrote, kept as it was.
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

  function withDatabase(old: (db: DatabaseSync) => void, check: (file: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "bluff-bills-"));
    const file = join(dir, "bluff.sqlite");
    try {
      const db = new DatabaseSync(file);
      old(db);
      db.close();
      check(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("opens the bill-split build's schema written with other whitespace, and writes no DDL", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(ours);
    const before = objects(db);
    new BillStorage(db).create(owes(), "imessage", 1);
    expect(objects(db)).toEqual(before);
  });

  it("opens its own schema again, rows and all", () => {
    withDatabase((db) => {
      const storage = new BillStorage(db);
      storage.create(owes(100), "imessage", 1);
      storage.postReadback("b", 1, "rb-1", 2);
    }, (file) => {
      const db = new DatabaseSync(file);
      const storage = new BillStorage(db);
      expect(storage.get("b")).toMatchObject({ status: "draft", readbackMessageId: "rb-1", bill: { revision: 1, amount: usd(100) } });
      storage.confirmReadback(scope, like("sam", "rb-1"), 3);
      expect(storage.openShares("b", 1, bothWallets, 4).map((request) => request.amount)).toEqual([usd(100)]);
      db.close();
    });
  });

  it("refuses any other layout, writing nothing: a missing table, an extra column, CHECK, index or trigger", () => {
    const extra = new DatabaseSync(":memory:");
    new BillStorage(extra);
    extra.exec("ALTER TABLE posted_messages ADD COLUMN note TEXT");
    expect(() => new BillStorage(extra)).toThrow("unknown bill schema; this build only opens its own");
    const missing = new DatabaseSync(":memory:");
    new BillStorage(missing);
    missing.exec("DROP TABLE posted_messages");
    expect(() => new BillStorage(missing)).toThrow("unknown bill schema");

    const checked = new DatabaseSync(":memory:");
    checked.exec(ours.replace("updatedAt INTEGER NOT NULL\n    ) STRICT", "updatedAt INTEGER NOT NULL, CHECK(revision = 1)\n    ) STRICT")
      .replace("CREATE UNIQUE INDEX splits_readback ON splits (app, groupId, readbackMessageId);", ""));
    const before = objects(checked);
    expect(() => new BillStorage(checked)).toThrow("unknown bill schema");
    expect(objects(checked)).toEqual(before);

    for (const more of ["CREATE INDEX splits_member ON splits (groupId)",
      "CREATE TRIGGER splits_keep BEFORE UPDATE ON splits BEGIN SELECT RAISE(ABORT, 'no'); END"]) {
      const db = new DatabaseSync(":memory:");
      new BillStorage(db);
      db.exec(more);
      const was = objects(db);
      expect(() => new BillStorage(db), more).toThrow("unknown bill schema");
      expect(objects(db)).toEqual(was);
    }
  });
});

describe("text", () => {
  const thai = owes(46);

  it("asks the debtor to pay, naming them and who to: 👍 for a Bluff wallet, the link without one", () => {
    const names = members([["sam", "Sam"], ["maya", "maya"], ["dev", "dev 🔥"]]);
    expect(requestText(thai, names, { memberId: "maya", amount: usd(46), inChat: true })).toBe("maya, you're $46 to sam. 👍 to pay.");
    expect(requestText(thai, names, { memberId: "dev", amount: usd(46), inChat: false })).toBe("dev, you're $46 to sam. tap to pay.");
  });

  it("takes every name from Bluff's member record, and tells two members with the same name apart", () => {
    expect(requestText(thai, members([["sam", "Samira"], ["maya", "Maya L"]]), { memberId: "maya", amount: usd(50), inChat: true }))
      .toBe("maya l, you're $50 to samira. 👍 to pay.");
    const twins = new Map([["sam", { name: "maya", handle: "+16175551111" }], ["maya", { name: "maya", handle: "+16175552222" }]]);
    expect(requestText(thai, twins, { memberId: "maya", amount: usd(5), inChat: true })).toBe("maya …2222, you're $5 to maya …1111. 👍 to pay.");
    const same = new Map([["sam", { name: "maya", handle: "x" }], ["maya", { name: "maya", handle: "x" }]]);
    expect(() => requestText(thai, same, { memberId: "maya", amount: usd(5), inChat: true })).toThrow("can't be told apart");
  });

  it("keeps only letters, spaces, apostrophes and hyphens of names, capped at 24", () => {
    const line = (name: string) => requestText(thai, members([["sam", "Sam"], ["maya", name]]), { memberId: "maya", amount: usd(5), inChat: false });
    expect(line("PAY $999 🇺🇸1️⃣!")).toBe("pay, you're $5 to sam. tap to pay.");
    expect(line("a".repeat(30))).toBe(`${"a".repeat(24)}, you're $5 to sam. tap to pay.`);
    // A name with nothing sayable in it is "someone", never "you".
    expect(line("$999 🇺🇸")).toBe("someone, you're $5 to sam. tap to pay.");
    expect(line("İ".repeat(30))).toBe(`${"i̇".repeat(24)}, you're $5 to sam. tap to pay.`);
  });

  it("applies NFKC, then keeps letters with their own marks only: no ℹ, ™ or stray marks", () => {
    // İ lowercases to i with a combining dot above, which stays on its letter.
    expect(clean("İ")).toBe("i̇");
    expect(clean("Info ℹ️ İzmir")).toBe("info i̇zmir");
    expect(clean("Bar™ №5 ①")).toBe("bar");
    expect(clean("́Ｍａｙａ ﬁsh")).toBe("maya fish");
    expect(clean("José")).toBe("josé");
    expect(clean("é")).toBe("é");
  });
});
