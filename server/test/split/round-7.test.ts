// Chat round 3's findings on the split engine, each written to fail on 53ab234: targets scoped by app, group and
// message ID; a share's payment claimed atomically with the amount guard's confirmation, frozen while in flight, and
// confirmable again only after a proven failure; each chat event decided once.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { startSplit } from "../../src/split/split.ts";
import { SplitStorage } from "../../src/split/storage.ts";
import type { ChatReaction, ChatScope, Split, SplitIntent } from "../../src/split/types.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const samWallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const mayaWallet = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const groupA: ChatScope = { app: "telegram", groupId: "-100" };
const groupB: ChatScope = { app: "telegram", groupId: "-200" };
const like = (memberId: string, messageId: string): ChatReaction => ({ kind: "tapback", memberId, messageId, reaction: "like" });
const pay = (memberId: string, replyTo: string): ChatReaction => ({ kind: "reply", memberId, replyTo, text: "pay" });
const correction = (revision: number, total: number): Extract<SplitIntent, { kind: "correction" }> =>
  ({ kind: "correction", messageIds: ["9"], revision, add: [], remove: [], total: usd(total), close: false });

function hundred(id: string, groupId: string): Split {
  return startSplit({ kind: "start", messageIds: ["1"], sourceMessageId: "1", payerId: "sam", memberIds: ["maya"], names: [],
    count: null, total: usd(100), tip: null }, { id, groupId })!;
}

/** A $100 split in `where`, its readback posted as "42" and maya's line as "43", as Telegram numbers them per chat. */
function posted(storage: SplitStorage, where: ChatScope, id = "s") {
  storage.create(hundred(id, where.groupId), where.app, 1);
  storage.postReadback(id, 1, "42", 2);
  return {
    confirm: () => storage.confirmReadback(where, like("sam", "42"), 3),
    open: () => {
      const [maya] = storage.openShares(id, 1, new Map([["sam", samWallet], ["maya", mayaWallet]]), 4);
      storage.postShareLine(maya!.reference, "43", 5);
      return maya!;
    },
  };
}

let next = 0;
const claim = (storage: SplitStorage, where: ChatScope, reaction: ChatReaction | null, eventId = `e-${++next}`) =>
  storage.confirmShare(where, eventId, reaction, 6, () => ++next);

describe("scope: split targets are app, group and message ID", () => {
  it("a 👍 on message 42 in group B never touches group A's readback 42", () => {
    const storage = new SplitStorage(new DatabaseSync(":memory:"));
    const a = posted(storage, groupA, "a");
    expect(storage.confirmReadback(groupB, like("sam", "42"), 3)).toBeUndefined();
    expect(storage.confirmReadback({ app: "imessage", groupId: "-100" }, like("sam", "42"), 3)).toBeUndefined();
    expect(storage.readbackSplit(groupB, "42")).toBeUndefined();
    expect(storage.get("a")?.status).toBe("draft");

    // Group B's own split can use the same message IDs, and each binding stays in its own group.
    const b = posted(storage, groupB, "b");
    expect(storage.readbackSplit(groupB, "42")?.split.id).toBe("b");
    expect(a.confirm()?.split.id).toBe("a");
    expect(storage.get("b")?.status).toBe("draft");
    const line = a.open();
    b.confirm();
    b.open();
    expect(claim(storage, groupB, pay("maya", "43"))?.request.splitId).toBe("b");
    expect(storage.request(line.reference)?.confirmedAt).toBeNull();
    expect(storage.openLines(groupA, "maya").map((open) => open.reference)).toEqual([line.reference]);
    expect(storage.openLines(groupB, "maya")).toEqual([]);
    expect(storage.openSplit(groupA, 0)?.split.id).toBe("a");
  });

  it("fails closed on a target with no scope", () => {
    const storage = new SplitStorage(new DatabaseSync(":memory:"));
    expect(() => storage.create(hundred("s", "-100"), "", 1)).toThrow(TypeError);
    expect(() => storage.create(hundred("s", ""), "telegram", 1)).toThrow(TypeError);
    const a = posted(storage, groupA);
    for (const where of [{ app: "", groupId: "-100" }, { app: "telegram", groupId: "" }, undefined as unknown as ChatScope]) {
      expect(storage.confirmReadback(where, like("sam", "42"), 3)).toBeUndefined();
      expect(storage.readbackSplit(where, "42")).toBeUndefined();
      expect(storage.openSplit(where, 0)).toBeUndefined();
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
    const storage = new SplitStorage(db);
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

  it("refuses a correction while a payment is in flight or ambiguous, and lets one through after a proven failure", () => {
    const { storage, line, record } = opened();
    const first = storage.confirmShare(groupA, "e1", pay("maya", "43"), 6, record("e1"))!;
    expect(storage.apply("s", correction(1, 120), 7)).toEqual({ rejection: "split_closed" });
    storage.settlePayment(line.reference, first.confirmationId, "ambiguous", 7);
    expect(storage.apply("s", correction(1, 120), 8)).toEqual({ rejection: "split_closed" });
    // An ambiguous payment is never resumed or confirmed again until it's reconciled.
    expect(storage.confirmShare(groupA, "e1", pay("maya", "43"), 8, record("e1"))).toBeUndefined();
    expect(storage.confirmShare(groupA, "e3", pay("maya", "43"), 8, record("e3"))).toBeUndefined();
    storage.settlePayment(line.reference, first.confirmationId, "failed", 9);
    expect(storage.request(line.reference)).toMatchObject({ confirmedAt: null, confirmationId: null, ambiguousAt: null });
    expect(storage.apply("s", correction(1, 120), 10)).toMatchObject({ changed: true, split: { revision: 2 } });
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
    expect(storage.get("s")?.status).toBe("settled");
  });

  it("decides a bare \"pay\" once: a no-match stays one on redelivery", () => {
    const { storage, record } = opened();
    expect(storage.confirmShare(groupA, "bare", null, 6, record("bare"))).toBeUndefined();
    expect(storage.confirmShare(groupA, "bare", pay("maya", "43"), 7, record("bare"))).toBeUndefined();
    expect(storage.openLines(groupA, "maya")).toHaveLength(1);
  });
});
