import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BotStorage } from "../../src/bot/storage.ts";
import {
  BANK_QUIP_COOLDOWN_MS, DEFAULT_NUDGE_COOLDOWN_MS, DEFAULT_SETTLEMENT_TTL_MS, createTabStore,
  type CreateSettlementInput, type TabScope, type TabStore,
} from "../../src/ledger/index.ts";

let db: DatabaseSync;
let store: TabStore;
const scope: TabScope = { app: "imessage", groupId: "group" };
const otherScope: TabScope = { app: "telegram", groupId: "group" };

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA user_version = 37");
  store = createTabStore(db);
});
afterEach(() => db.close());

function bill(eventId = "bill", totalCents = 5000n, status: "open" | "pending" = "open", now = 100) {
  const result = store.createExpense({
    scope, eventId, payerHandle: "sam", label: "dinner", spec: { kind: "iou", totalCents, debtorHandle: "maya" }, status, now,
  });
  if (!result.ok) throw new Error(result.message);
  store.attachExpenseReply(result.expense.id, "reply-" + eventId);
  return result;
}

const payment = (overrides?: Partial<CreateSettlementInput>) => store.createSettlement({
  scope, requestEventId: "payment", payerHandle: "maya", payeeHandle: "sam", amountCents: 2000n,
  rail: "external", now: 101, ...overrides,
});

it("installs additive STRICT tables and persists large integer cents without losing precision", () => {
  createTabStore(db);
  expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(37);
  expect(db.prepare("SELECT strict FROM pragma_table_list WHERE name LIKE 'tab_%'").all()).toHaveLength(5);
  expect(db.prepare("SELECT strict FROM pragma_table_list WHERE name LIKE 'tab_%' AND strict = 1").all()).toHaveLength(5);
  const total = 9_223_372_036_854_775_807n;
  bill("bill", total);
  const snapshot = store.getSnapshot(scope);
  expect(snapshot.expenses[0]?.totalCents).toBe(total);
  expect(snapshot.balances[0]?.amountCents).toBe(total);
  expect(store.getSnapshot(otherScope).expenses).toEqual([]);
});

it("restarts bot storage on a shared database with a tab", () => {
  using shared = new DatabaseSync(":memory:");
  new BotStorage(shared);
  const tabs = createTabStore(shared);
  expect(tabs.createExpense({
    scope, eventId: "bill", payerHandle: "sam", label: "dinner", status: "open", now: 100,
    spec: { kind: "iou", totalCents: 4000n, debtorHandle: "maya" },
  }).ok).toBe(true);
  expect(() => new BotStorage(shared)).not.toThrow();
  expect(createTabStore(shared).getPairBalance(scope, "maya", "sam")?.amountCents).toBe(4000n);
});

it("adds settlement purpose to existing SQLite rows and enforces the direct-send amount guard", () => {
  bill();
  const old = payment();
  if (!old.ok) throw new Error(old.message);
  db.exec(`
    DROP INDEX tab_settlements_reservation;
    ALTER TABLE tab_settlements DROP COLUMN reservation_id;
    ALTER TABLE tab_settlements DROP COLUMN purpose;
  `);
  store = createTabStore(db);
  expect(store.getSettlement(old.settlement.id)?.purpose).toBe("tab");
  expect(() => db.prepare("UPDATE tab_settlements SET purpose = 'bad' WHERE id = ?").run(old.settlement.id)).toThrow(/CHECK/);
  const send = { requestEventId: "send", purpose: "send", payerHandle: "dev", rail: "demo" } as const;
  expect(payment({ ...send, amountCents: 0n })).toMatchObject({ ok: false, code: "invalid_amount" });
  expect(payment({ ...send, amountCents: 1_000_001n })).toMatchObject({ ok: false, code: "invalid_amount" });
  expect(payment({ ...send, payeeHandle: "dev" })).toMatchObject({ ok: false, code: "self_pay" });
  expect(payment({ ...send, amountCents: 1_000_000n })).toMatchObject({
    ok: true, settlement: { purpose: "send", amountCents: 1_000_000n }, remainingCents: 0n,
  });
});

it("deduplicates events inside each chat scope without rewriting original amounts or replies", () => {
  const original = bill();
  expect(bill("bill", 100n)).toMatchObject({ duplicate: true, expense: { id: original.expense.id, totalCents: 5000n } });
  store.attachExpenseReply(original.expense.id, "new-reply");
  expect(store.findExpenseByReply(scope, "reply-bill")?.id).toBe(original.expense.id);
  expect(store.findExpenseByReply(otherScope, "reply-bill")).toBeUndefined();
  const created = payment();
  expect(created).toMatchObject({ ok: true, duplicate: false });
  expect(payment({ amountCents: 5001n })).toMatchObject({ ok: true, duplicate: true, settlement: { amountCents: 2000n } });
});

it("rejects self-settlement and overpayment, including after another payment was confirmed", () => {
  bill();
  expect(payment({ payerHandle: "sam" })).toMatchObject({ ok: false, code: "self_pay" });
  expect(payment({ amountCents: 5001n })).toMatchObject({ ok: false, code: "overpayment" });
  const claim = payment({ amountCents: 4000n });
  if (!claim.ok) throw new Error(claim.message);
  expect(payment({ requestEventId: "cash-received", amountCents: 2000n, immediate: true }))
    .toMatchObject({ ok: true, remainingCents: 3000n, settlement: { status: "settled", confirmEventId: "cash-received" } });
  expect(store.confirmExternalSettlement(scope, "sam", { settlementId: claim.settlement.id, confirmEventId: "confirm", now: 103 }))
    .toMatchObject({ ok: false, code: "overpayment" });
});

it("permits only the payee to confirm a live external claim and only the payer to confirm demo", () => {
  bill();
  const claim = payment();
  if (!claim.ok) throw new Error(claim.message);
  store.attachSettlementReply(claim.settlement.id, "payment-reply");
  const confirm = { replyToMessageId: "payment-reply", confirmEventId: "confirm", now: claim.settlement.expiresAt };
  expect(store.confirmExternalSettlement(scope, "maya", confirm)).toMatchObject({ ok: false, code: "forbidden" });
  expect(store.confirmExternalSettlement(otherScope, "sam", confirm)).toMatchObject({ ok: false, code: "not_found" });
  expect(store.confirmExternalSettlement(scope, "sam", confirm)).toMatchObject({ ok: true, remainingCents: 3000n });
  expect(store.confirmExternalSettlement(scope, "sam", confirm)).toMatchObject({ ok: true, duplicate: true, remainingCents: 3000n });
  const demo = payment({ requestEventId: "demo", rail: "demo" });
  if (!demo.ok) throw new Error(demo.message);
  const demoConfirm = { settlementId: demo.settlement.id, confirmEventId: "demo-confirm", now: 103 };
  expect(store.confirmDemoSettlement(scope, "sam", demoConfirm)).toMatchObject({ ok: false, code: "forbidden" });
  expect(store.confirmDemoSettlement(scope, "maya", demoConfirm)).toMatchObject({ ok: true, remainingCents: 1000n });
});

it("expires external claims after their time limit without booking them", () => {
  bill();
  const claim = payment({ ttlMs: 10 });
  if (!claim.ok) throw new Error(claim.message);
  expect(store.getPairBalance(scope, "maya", "sam", 111)?.pendingCents).toBe(2000n);
  expect(store.getPairBalance(scope, "maya", "sam", 112)?.pendingCents).toBe(0n);
  expect(store.confirmExternalSettlement(scope, "sam", { settlementId: claim.settlement.id, confirmEventId: "confirm", now: 112 }))
    .toMatchObject({ ok: false, code: "expired" });
  expect(store.getSettlement(claim.settlement.id)?.status).toBe("expired");
  expect(store.getPairBalance(scope, "maya", "sam", 112)?.amountCents).toBe(5000n);
});

it("requires the payer to confirm or undo and an expense participant to dispute", () => {
  bill("bill", 5000n, "pending");
  expect(store.getSnapshot(scope).balances).toEqual([]);
  expect(store.confirmPendingExpense(scope, "maya", "reply-bill", 101)).toMatchObject({ ok: false, reason: "forbidden" });
  expect(store.confirmPendingExpense(scope, "sam", "reply-bill", 101)).toMatchObject({ ok: true, expense: { status: "open" } });
  expect(store.undoExpense(scope, "maya", "reply-bill", 101)).toMatchObject({ ok: false, reason: "forbidden" });
  expect(store.undoExpense(scope, "sam", "reply-bill", 101 + DEFAULT_SETTLEMENT_TTL_MS))
    .toMatchObject({ ok: false, reason: "too_late" });
  expect(store.disputeExpense(scope, "dev", "reply-bill", 101)).toMatchObject({ ok: false, reason: "forbidden" });
  expect(store.disputeExpense(scope, "maya", "reply-bill", 101)).toMatchObject({ ok: true, expense: { status: "disputed" } });
  expect(store.getSnapshot(scope).balances).toEqual([]);
  expect(store.undoExpense(scope, "sam", "reply-bill", 100 + DEFAULT_SETTLEMENT_TTL_MS))
    .toMatchObject({ ok: true, expense: { status: "void" } });
});

it("keeps a bill immutable after a partial settlement against the pair", () => {
  bill();
  expect(payment({ immediate: true })).toMatchObject({ ok: true, remainingCents: 3000n });
  expect(store.undoExpense(scope, "sam", "reply-bill", 102)).toMatchObject({ ok: false, reason: "already_settling" });
  expect(store.disputeExpense(scope, "maya", "reply-bill", 102)).toMatchObject({ ok: false, reason: "already_settling" });
  expect(store.getSnapshot(scope, 102).balances[0]?.amountCents).toBe(3000n);
});

it("enforces scoped nudge and bank quip cooldowns", () => {
  expect(store.claimNudgeCooldown(scope, "maya", 100)).toBe(true);
  expect(store.claimNudgeCooldown(scope, "maya", 100 + DEFAULT_NUDGE_COOLDOWN_MS - 1)).toBe(false);
  expect(store.claimNudgeCooldown(otherScope, "maya", 101)).toBe(true);
  expect(store.claimNudgeCooldown(scope, "maya", 100 + DEFAULT_NUDGE_COOLDOWN_MS)).toBe(true);
  expect(bill("first").firstInGroup).toBe(true);
  expect(bill("second").payerStreak).toBe(2);
  expect(bill("third").bankQuipAllowed).toBe(true);
  store.markBankQuipSent(scope, "sam", 100);
  expect(bill("fourth", 5000n, "open", 101).bankQuipAllowed).toBe(false);
  expect(bill("fifth", 5000n, "open", 100 + BANK_QUIP_COOLDOWN_MS).bankQuipAllowed).toBe(true);
});
