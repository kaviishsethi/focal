import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { Cluster } from "../receipts/memo.ts";
import { computePairBalances, computeShares, isUsdcHold } from "./math.ts";
import {
  BANK_QUIP_COOLDOWN_MS,
  DEFAULT_NUDGE_COOLDOWN_MS,
  DEFAULT_SETTLEMENT_TTL_MS,
  TAB_TYPO_GUARD_CENTS,
  type CreateExpenseInput,
  type CreateExpenseResult,
  type CreateSettlementInput,
  type ExpenseStatus,
  type PaymentActor,
  type PaymentError,
  type SettlementResult,
  type TabExpense,
  type TabScope,
  type TabSettlement,
} from "./types.ts";

type Row = Record<string, SQLOutputValue>;
type Result<T> = ({ ok: true } & T) | (PaymentError & { reason: string });
const sqliteMaxInteger = 9_223_372_036_854_775_807n;

function failure(code: string, message: string): PaymentError & { reason: string } {
  return { ok: false, code, reason: code, message };
}

const requiredText = (value: SQLOutputValue | undefined) => String(value);
const optionalText = (value: SQLOutputValue | undefined) => value == null ? null : String(value);
const optionalNumber = (value: SQLOutputValue | undefined) => value == null ? null : Number(value);
const cents = (value: SQLOutputValue | undefined) => BigInt(value as bigint);
const matchesScope = (item: TabScope, scope: TabScope) => item.app === scope.app && item.groupId === scope.groupId;
const directionKey = (from: string, to: string) => JSON.stringify([from, to]);

function settlementFrom(row: Row): TabSettlement {
  return {
    id: requiredText(row.id),
    app: row.app as TabSettlement["app"],
    groupId: requiredText(row.group_id),
    requestEventId: requiredText(row.request_event_id),
    replyMessageId: optionalText(row.reply_message_id),
    confirmEventId: optionalText(row.confirm_event_id),
    payerHandle: requiredText(row.payer_handle),
    payeeHandle: requiredText(row.payee_handle),
    amountCents: cents(row.amount_cents),
    rail: row.rail as TabSettlement["rail"],
    purpose: row.purpose as TabSettlement["purpose"],
    status: row.status as TabSettlement["status"],
    note: optionalText(row.note),
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    settledAt: optionalNumber(row.settled_at),
    payerPrivyId: optionalText(row.payer_privy_id),
    payeePrivyId: optionalText(row.payee_privy_id),
    payerAddress: optionalText(row.payer_address),
    payeeAddress: optionalText(row.payee_address),
    commitment: optionalText(row.commitment),
    messageHash: optionalText(row.message_hash),
    lastValidBlockHeight: optionalNumber(row.last_valid_block_height),
    signature: optionalText(row.signature),
  };
}

interface DelegatedUsdcPreparation {
  payer: PaymentActor;
  payee: PaymentActor;
  cluster: Cluster;
  commitment: string;
  messageHash: string;
  lastValidBlockHeight: number;
  needsRecipientAta: boolean;
  sponsored: boolean;
}

export interface StoredUsdc {
  settlement: TabSettlement;
  cluster: Cluster | null;
  needsRecipientAta: boolean;
  sponsored: boolean;
  wireTxBase64: string | null;
  reservationId: number | null;
}

interface Confirmation {
  settlementId?: string;
  replyToMessageId?: string;
  confirmEventId: string;
  now: number;
}

export function createTabStore(db: DatabaseSync) {
  function write<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  write(() => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS tab_expenses (
      id TEXT PRIMARY KEY, app TEXT NOT NULL CHECK (app IN ('imessage', 'telegram', 'demo')),
      group_id TEXT NOT NULL, event_id TEXT NOT NULL, reply_message_id TEXT, payer_handle TEXT NOT NULL,
      label TEXT NOT NULL, total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      status TEXT NOT NULL CHECK (status IN ('pending', 'open', 'disputed', 'void')),
      created_at INTEGER NOT NULL, remainder_cents INTEGER NOT NULL CHECK (remainder_cents >= 0),
      UNIQUE (app, group_id, event_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tab_shares (
      expense_id TEXT NOT NULL REFERENCES tab_expenses(id), member_handle TEXT NOT NULL,
      share_cents INTEGER NOT NULL CHECK (share_cents >= 0), PRIMARY KEY (expense_id, member_handle)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tab_settlements (
      id TEXT PRIMARY KEY, app TEXT NOT NULL CHECK (app IN ('imessage', 'telegram', 'demo')),
      group_id TEXT NOT NULL, request_event_id TEXT NOT NULL, reply_message_id TEXT, confirm_event_id TEXT,
      payer_handle TEXT NOT NULL, payee_handle TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      rail TEXT NOT NULL CHECK (rail IN ('usdc', 'external', 'demo')),
      purpose TEXT NOT NULL DEFAULT 'tab' CHECK (purpose IN ('tab', 'send')),
      status TEXT NOT NULL CHECK (status IN ('requested', 'prepared', 'submitted', 'settled', 'expired', 'failed')),
      note TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, settled_at INTEGER,
      payer_privy_id TEXT, payee_privy_id TEXT, payer_address TEXT, payee_address TEXT,
      cluster TEXT, commitment TEXT, message_hash TEXT, last_valid_block_height INTEGER, signature TEXT UNIQUE,
      unsigned_tx TEXT, estimated_fee_lamports INTEGER, needs_recipient_ata INTEGER, wire_tx TEXT, reservation_id INTEGER,
      sponsored INTEGER NOT NULL DEFAULT 0 CHECK (sponsored IN (0, 1)),
      CHECK (payer_handle <> payee_handle), UNIQUE (app, group_id, request_event_id), UNIQUE (app, group_id, confirm_event_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tab_nudges (
      app TEXT NOT NULL, group_id TEXT NOT NULL, debtor_handle TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (app, group_id, debtor_handle)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tab_bank_quips (
      app TEXT NOT NULL, group_id TEXT NOT NULL, payer_handle TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (app, group_id, payer_handle)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS tab_expenses_reply ON tab_expenses (app, group_id, reply_message_id);
    CREATE UNIQUE INDEX IF NOT EXISTS tab_settlements_reply ON tab_settlements (app, group_id, reply_message_id);
    CREATE INDEX IF NOT EXISTS tab_settlements_usdc_status ON tab_settlements (status) WHERE rail = 'usdc';
    `);
    const hasColumn = (name: string) =>
      db.prepare("SELECT 1 FROM pragma_table_info('tab_settlements') WHERE name = ?").get(name) !== undefined;
    if (!hasColumn("purpose")) {
      db.exec("ALTER TABLE tab_settlements ADD COLUMN purpose TEXT NOT NULL DEFAULT 'tab' CHECK (purpose IN ('tab', 'send'))");
    }
    if (!hasColumn("reservation_id")) db.exec("ALTER TABLE tab_settlements ADD COLUMN reservation_id INTEGER");
    if (!hasColumn("sponsored")) db.exec("ALTER TABLE tab_settlements ADD COLUMN sponsored INTEGER NOT NULL DEFAULT 0 CHECK (sponsored IN (0, 1))");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS tab_settlements_reservation ON tab_settlements (reservation_id)");
  });

  function read(sql: string) {
    const query = db.prepare(sql);
    query.setReadBigInts(true);
    return query;
  }

  const sharesByExpense = read("SELECT * FROM tab_shares WHERE expense_id = ? ORDER BY rowid");

  function expenseFrom(row: Row): TabExpense {
    const id = requiredText(row.id);
    return {
      id,
      app: row.app as TabExpense["app"],
      groupId: requiredText(row.group_id),
      eventId: requiredText(row.event_id),
      replyMessageId: optionalText(row.reply_message_id),
      payerHandle: requiredText(row.payer_handle),
      label: requiredText(row.label),
      totalCents: cents(row.total_cents),
      status: row.status as ExpenseStatus,
      createdAt: Number(row.created_at),
      shares: sharesByExpense.all(id).map((item) => ({
        expenseId: id,
        memberHandle: requiredText(item.member_handle),
        shareCents: cents(item.share_cents),
      })),
    };
  }

  const expenseRows = read("SELECT * FROM tab_expenses WHERE app = ? AND group_id = ? ORDER BY created_at, rowid");
  const settlementRows = read("SELECT * FROM tab_settlements WHERE app = ? AND group_id = ? ORDER BY created_at, rowid");
  const settlementById = read("SELECT * FROM tab_settlements WHERE id = ?");
  const expenseById = read("SELECT * FROM tab_expenses WHERE id = ?");
  const expenseByReply = read("SELECT * FROM tab_expenses WHERE app = ? AND group_id = ? AND reply_message_id = ?");
  const settlementByReply = read("SELECT * FROM tab_settlements WHERE app = ? AND group_id = ? AND reply_message_id = ?");
  const groupSettlements = (scope: TabScope) => settlementRows.all(scope.app, scope.groupId).map(settlementFrom);

  function getExpense(id: string): TabExpense | undefined {
    const row = expenseById.get(id);
    return row && expenseFrom(row);
  }

  function getSettlement(id: string): TabSettlement | undefined {
    const row = settlementById.get(id);
    return row && settlementFrom(row);
  }

  function findExpenseByReply(scope: TabScope, replyMessageId: string): TabExpense | undefined {
    const row = expenseByReply.get(scope.app, scope.groupId, replyMessageId);
    return row && expenseFrom(row);
  }

  function findSettlementByReply(scope: TabScope, replyMessageId: string): TabSettlement | undefined {
    const row = settlementByReply.get(scope.app, scope.groupId, replyMessageId);
    return row && settlementFrom(row);
  }

  function getSnapshot(scope: TabScope, now = Date.now()) {
    const expenses = expenseRows.all(scope.app, scope.groupId).map(expenseFrom);
    const settlements = groupSettlements(scope);
    return { expenses, settlements, balances: computePairBalances(expenses, settlements, now) };
  }

  function getPairBalance(scope: TabScope, from: string, to: string, now?: number) {
    return getSnapshot(scope, now).balances.find(({ fromHandle, toHandle }) => fromHandle === from && toHandle === to);
  }

  function getMemberBalances(scope: TabScope, member: string, now?: number) {
    return getSnapshot(scope, now).balances.filter(({ fromHandle, toHandle }) => fromHandle === member || toHandle === member);
  }

  function payableBalance(scope: TabScope, from: string, to: string, now: number, excludeId?: string) {
    const { balances, settlements } = getSnapshot(scope, now);
    const amount = balances.find((entry) => entry.fromHandle === from && entry.toHandle === to)?.amountCents ?? 0n;
    const available = settlements.filter((s) => s.id !== excludeId && isUsdcHold(s) && s.payerHandle === from && s.payeeHandle === to)
      .reduce((remaining, hold) => remaining - hold.amountCents, amount);
    return { amount, available };
  }

  function usdcBalanceError(settlement: TabSettlement, now: number) {
    if (settlement.purpose === "send") return null;
    const { id, payerHandle, payeeHandle, amountCents, status } = settlement;
    const { amount, available } = payableBalance(settlement, payerHandle, payeeHandle, now, id);
    if (amountCents <= available) return null;
    return amountCents > amount || status !== "requested"
      ? failure("balance_changed", "the payable balance changed. request a fresh payment.")
      : failure("overpayment", "that is more than the payable balance.");
  }

  function expireUnfundedPreparations(scope: TabScope, now: number) {
    const settlements = groupSettlements(scope);
    const prepared = settlements.filter((s) => isUsdcHold(s) && s.status === "prepared");
    if (prepared.length === 0) return;

    const expenses = expenseRows.all(scope.app, scope.groupId).map(expenseFrom);
    const balances = computePairBalances(expenses, settlements, now);
    const available = new Map(balances.map((b) => [directionKey(b.fromHandle, b.toHandle), b.amountCents]));
    // Submitted transactions may still land. Reserve for those before keeping any unsigned preparation.
    for (const s of settlements) {
      if (!isUsdcHold(s) || s.status !== "submitted") continue;
      const key = directionKey(s.payerHandle, s.payeeHandle);
      available.set(key, (available.get(key) ?? 0n) - s.amountCents);
    }
    const expire = db.prepare("UPDATE tab_settlements SET status = 'expired', unsigned_tx = NULL WHERE id = ?");
    for (const s of prepared) {
      const key = directionKey(s.payerHandle, s.payeeHandle);
      const amount = available.get(key) ?? 0n;
      if (s.amountCents > amount) expire.run(s.id);
      else available.set(key, amount - s.amountCents);
    }
  }

  function createExpense(input: CreateExpenseInput): Result<CreateExpenseResult> {
    return write(() => {
      const { scope, eventId, payerHandle, label, spec, status, now } = input;
      const prior = expenseRows.all(scope.app, scope.groupId);
      const existing = prior.find((row) => row.event_id === eventId);
      if (existing) {
        return {
          ok: true, expense: expenseFrom(existing), duplicate: true, remainderCents: cents(existing.remainder_cents),
          firstInGroup: false, payerStreak: 0, bankQuipAllowed: false,
        };
      }
      if (spec.totalCents > sqliteMaxInteger) return failure("invalid_total", "that total is too large.");
      const split = computeShares(payerHandle, spec);
      if (!split.ok) return failure(split.reason, `can't split that bill (${split.reason}).`);

      const id = randomUUID();
      db.prepare(`
        INSERT INTO tab_expenses (id, app, group_id, event_id, payer_handle, label, total_cents, status, created_at, remainder_cents)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, scope.app, scope.groupId, eventId, payerHandle, label, spec.totalCents, status, now, split.remainderCents);
      const addShare = db.prepare("INSERT INTO tab_shares (expense_id, member_handle, share_cents) VALUES (?, ?, ?)");
      for (const { memberHandle, shareCents } of split.shares) addShare.run(id, memberHandle, shareCents);
      const expense = getExpense(id)!;
      if (expense.shares.reduce((sum, share) => sum + share.shareCents, 0n) !== expense.totalCents) {
        throw new Error("Expense shares must add up to its total");
      }
      if (status === "open") expireUnfundedPreparations(scope, now);

      const open = prior.filter((row) => row.status === "open");
      let payerStreak = status === "open" ? 1 : 0;
      if (status === "open") {
        for (const row of open.reverse()) {
          if (row.payer_handle !== payerHandle) break;
          payerStreak++;
        }
      }
      const quip = db.prepare("SELECT at FROM tab_bank_quips WHERE app = ? AND group_id = ? AND payer_handle = ?")
        .get(scope.app, scope.groupId, payerHandle);
      return {
        ok: true, expense, duplicate: false, remainderCents: split.remainderCents,
        firstInGroup: open.length === 0, payerStreak,
        bankQuipAllowed: payerStreak >= 3 && (!quip || now - Number(quip.at) >= BANK_QUIP_COOLDOWN_MS),
      };
    });
  }

  function attachExpenseReply(id: string, messageId: string): void {
    write(() => db.prepare("UPDATE tab_expenses SET reply_message_id = ? WHERE id = ? AND reply_message_id IS NULL").run(messageId, id));
  }

  function attachSettlementReply(id: string, messageId: string): void {
    write(() => db.prepare("UPDATE tab_settlements SET reply_message_id = ? WHERE id = ? AND reply_message_id IS NULL").run(messageId, id));
  }

  function updateExpense(
    scope: TabScope, actor: string, replyId: string, now: number, next: "open" | "void" | "disputed",
  ): Result<{ expense: TabExpense }> {
    return write(() => {
      const expense = findExpenseByReply(scope, replyId);
      if (!expense) return failure("not_found", "that bill isn't here.");
      const isPayer = expense.payerHandle === actor;
      const isParticipant = expense.shares.some((share) => share.memberHandle === actor);
      if (next === "disputed" ? isPayer || !isParticipant : !isPayer) return failure("forbidden", "that bill isn't yours to change.");
      if (next === "open" && expense.status !== "pending") return failure("not_pending", "that bill isn't pending.");
      if (expense.status === next) return { ok: true, expense };
      if (expense.status === "void") {
        return failure("closed", "that bill is closed.");
      }
      if (next === "void" && now - expense.createdAt > DEFAULT_SETTLEMENT_TTL_MS) {
        return failure("too_late", "the 24-hour undo window has closed.");
      }
      if (next !== "open") {
        const debtors = new Set(expense.shares.filter((share) => share.shareCents > 0n && share.memberHandle !== expense.payerHandle)
          .map((share) => share.memberHandle));
        const locked = groupSettlements(scope).some((s) => {
          if (s.purpose === "send") return false;
          const touches = (s.payerHandle === expense.payerHandle && debtors.has(s.payeeHandle))
            || (s.payeeHandle === expense.payerHandle && debtors.has(s.payerHandle));
          return touches && Math.max(s.createdAt, s.settledAt ?? s.createdAt) >= expense.createdAt
            && (s.status === "settled" || isUsdcHold(s));
        });
        if (locked) return failure("already_settling", "a payment is already in progress or booked against this bill.");
      }
      db.prepare("UPDATE tab_expenses SET status = ? WHERE id = ?").run(next, expense.id);
      if (expense.status === "open" || next === "open") expireUnfundedPreparations(scope, now);
      return { ok: true, expense: { ...expense, status: next } };
    });
  }

  function settlementResult(settlement: TabSettlement, now: number, duplicate = false): Result<SettlementResult> {
    const { payerHandle, payeeHandle } = settlement;
    const remainingCents = getPairBalance(settlement, payerHandle, payeeHandle, now)?.amountCents ?? 0n;
    return { ok: true, settlement, remainingCents, duplicate };
  }

  function createSettlement(input: CreateSettlementInput): Result<SettlementResult> {
    return write(() => {
      const { scope, requestEventId, payerHandle, payeeHandle, amountCents, rail, purpose = "tab", now } = input;
      const existing = read("SELECT * FROM tab_settlements WHERE app = ? AND group_id = ? AND request_event_id = ?")
        .get(scope.app, scope.groupId, requestEventId);
      if (existing) return settlementResult(settlementFrom(existing), now, true);
      if (payerHandle === payeeHandle) return failure("self_pay", "you can't settle with yourself.");
      if (amountCents <= 0n || amountCents > (purpose === "send" ? TAB_TYPO_GUARD_CENTS : sqliteMaxInteger)) {
        return failure("invalid_amount", "enter a valid payment amount.");
      }
      if (input.immediate && rail !== "external") return failure("invalid_rail", "this payment needs confirmation.");
      if (purpose === "tab" && amountCents > payableBalance(scope, payerHandle, payeeHandle, now).available) {
        return failure("overpayment", "that is more than the payable balance.");
      }
      const ttlMs = input.ttlMs ?? DEFAULT_SETTLEMENT_TTL_MS;
      if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(now + ttlMs)) {
        return failure("invalid_expiry", "that payment window is invalid.");
      }
      const id = randomUUID();
      const confirmation = input.immediate ? input.confirmEventId ?? requestEventId : null;
      if (confirmation && confirmationUsed(scope, confirmation)) return failure("confirmation_used", "that confirmation was already used.");
      db.prepare(`
        INSERT INTO tab_settlements (id, app, group_id, request_event_id, confirm_event_id, payer_handle, payee_handle,
          amount_cents, rail, purpose, status, note, created_at, expires_at, settled_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, scope.app, scope.groupId, requestEventId, confirmation, payerHandle, payeeHandle, amountCents, rail, purpose,
        input.immediate ? "settled" : "requested", input.note ?? null, now, now + ttlMs, input.immediate ? now : null);
      return settlementResult(getSettlement(id)!, now);
    });
  }

  function confirmationUsed(scope: TabScope, eventId: string): boolean {
    return db.prepare("SELECT 1 FROM tab_settlements WHERE app = ? AND group_id = ? AND confirm_event_id = ?")
      .get(scope.app, scope.groupId, eventId) !== undefined;
  }

  function confirmSettlement(scope: TabScope, actor: string, input: Confirmation, rail: "external" | "demo"): Result<SettlementResult> {
    return write(() => {
      const { settlementId, replyToMessageId, confirmEventId, now } = input;
      const settlement = settlementId ? getSettlement(settlementId)
        : replyToMessageId ? findSettlementByReply(scope, replyToMessageId) : undefined;
      if (!settlement || !matchesScope(settlement, scope) || settlement.rail !== rail) {
        return failure("not_found", "that payment isn't here.");
      }
      const { payerHandle, payeeHandle } = settlement;
      if (actor !== (rail === "demo" ? payerHandle : payeeHandle)) {
        return failure("forbidden", "this payment needs the other member's confirmation.");
      }
      if (settlement.status === "settled") return settlementResult(settlement, now, true);
      if (now > settlement.expiresAt && settlement.status === "requested") {
        db.prepare("UPDATE tab_settlements SET status = 'expired' WHERE id = ?").run(settlement.id);
        return failure("expired", "that payment request expired.");
      }
      if (settlement.status !== "requested") return failure("not_requested", "that payment is closed.");
      if (confirmationUsed(scope, confirmEventId)) return failure("confirmation_used", "that confirmation was already used.");
      if (settlement.purpose === "tab" && settlement.amountCents > payableBalance(scope, payerHandle, payeeHandle, now).available) {
        return failure("overpayment", "that is more than the payable balance.");
      }
      db.prepare("UPDATE tab_settlements SET status = 'settled', confirm_event_id = ?, settled_at = ? WHERE id = ?")
        .run(confirmEventId, now, settlement.id);
      return settlementResult(getSettlement(settlement.id)!, now);
    });
  }

  function findPendingByReply(scope: TabScope, replyId: string) {
    const expense = findExpenseByReply(scope, replyId);
    if (expense?.status === "pending") return { kind: "expense" as const, expense };
    const settlement = findSettlementByReply(scope, replyId);
    if (settlement?.status === "requested") return { kind: "settlement" as const, settlement };
    return null;
  }

  function claimNudgeCooldown(scope: TabScope, debtor: string, now: number, cooldownMs = DEFAULT_NUDGE_COOLDOWN_MS): boolean {
    return write(() => db.prepare(`
      INSERT INTO tab_nudges (app, group_id, debtor_handle, at) VALUES (?, ?, ?, ?)
      ON CONFLICT (app, group_id, debtor_handle) DO UPDATE SET at = excluded.at WHERE tab_nudges.at <= ?
    `).run(scope.app, scope.groupId, debtor, now, now - cooldownMs).changes === 1);
  }

  function markBankQuipSent(scope: TabScope, payer: string, now: number): void {
    write(() => db.prepare(`
      INSERT INTO tab_bank_quips (app, group_id, payer_handle, at) VALUES (?, ?, ?, ?)
      ON CONFLICT (app, group_id, payer_handle) DO UPDATE SET at = MAX(tab_bank_quips.at, excluded.at)
    `).run(scope.app, scope.groupId, payer, now));
  }

  function loadUsdc(id: string): StoredUsdc | undefined {
    const row = settlementById.get(id);
    if (!row || row.rail !== "usdc") return undefined;
    return {
      settlement: settlementFrom(row),
      cluster: row.cluster as Cluster | null,
      needsRecipientAta: row.needs_recipient_ata === 1n,
      sponsored: row.sponsored === 1n,
      wireTxBase64: optionalText(row.wire_tx),
      reservationId: optionalNumber(row.reservation_id),
    };
  }

  /** Commit the wallet reservation and settlement hold together, before sending to Privy. */
  function beginDelegatedUsdc(
    id: string, confirmEventId: string, prep: DelegatedUsdcPreparation, now: number,
    reserve: () => Result<{ reservationId: number }>,
  ): Result<{ reservationId: number }> {
    return write(() => {
      const settlement = loadUsdc(id)?.settlement;
      if (!settlement) return failure("not_found", "that USDC payment isn't here.");
      if (settlement.status !== "requested") return failure("not_pending", "that payment is already in progress or closed.");
      if (now > settlement.expiresAt || usdcBalanceError(settlement, now)) {
        db.prepare("UPDATE tab_settlements SET status = 'expired' WHERE id = ?").run(id);
        return now > settlement.expiresAt ? failure("expired", "that payment request expired.")
          : failure("balance_changed", "the payable balance changed. request a fresh payment.");
      }
      if (confirmationUsed(settlement, confirmEventId)) return failure("not_pending", "that confirmation was already used.");
      const held = reserve();
      if (!held.ok) return held;
      db.prepare(`
        UPDATE tab_settlements SET status = 'submitted', confirm_event_id = ?, payer_privy_id = ?, payee_privy_id = ?,
          payer_address = ?, payee_address = ?, cluster = ?, commitment = ?, message_hash = ?, last_valid_block_height = ?,
          needs_recipient_ata = ?, sponsored = ?, reservation_id = ? WHERE id = ?
      `).run(confirmEventId, prep.payer.privyUserId, prep.payee.privyUserId, prep.payer.address, prep.payee.address,
        prep.cluster, prep.commitment, prep.messageHash, prep.lastValidBlockHeight,
        prep.needsRecipientAta ? 1 : 0, prep.sponsored ? 1 : 0, held.reservationId, id);
      return held;
    });
  }

  function saveDelegatedSignature(id: string, reservationId: number, signature: string): StoredUsdc | undefined {
    return write(() => {
      db.prepare(`
        UPDATE tab_settlements SET signature = ? WHERE id = ? AND reservation_id = ? AND status = 'submitted' AND signature IS NULL
      `).run(signature, id, reservationId);
      return loadUsdc(id);
    });
  }

  function finishUsdc(
    id: string, expectedStatus: "requested" | "prepared" | "submitted", expectedHash: string | null,
    status: "settled" | "failed" | "expired", now: number,
    resolve?: (record: StoredUsdc) => boolean,
  ): StoredUsdc | undefined {
    return write(() => {
      const record = loadUsdc(id);
      if (!record || record.settlement.status !== expectedStatus || record.settlement.messageHash !== expectedHash
        || (resolve && !resolve(record))) return undefined;
      db.prepare(`
        UPDATE tab_settlements SET status = ?, settled_at = ?, wire_tx = NULL, unsigned_tx = NULL WHERE id = ?
      `).run(status, status === "settled" ? now : null, id);
      return loadUsdc(id);
    });
  }

  function usdcInFlight(now: number): string[] {
    return db.prepare(`
      SELECT id FROM tab_settlements WHERE rail = 'usdc'
        AND (status IN ('prepared', 'submitted') OR (status = 'requested' AND expires_at < ?))
      ORDER BY created_at, rowid
    `).all(now).map((row) => requiredText(row.id));
  }

  return {
    createExpense, attachExpenseReply, getExpense, findExpenseByReply, getSnapshot, getPairBalance, getMemberBalances,
    confirmPendingExpense: (scope: TabScope, actor: string, replyId: string, now: number) => updateExpense(scope, actor, replyId, now, "open"),
    undoExpense: (scope: TabScope, actor: string, replyId: string, now: number) => updateExpense(scope, actor, replyId, now, "void"),
    disputeExpense: (scope: TabScope, actor: string, replyId: string, now: number) => updateExpense(scope, actor, replyId, now, "disputed"),
    createSettlement, attachSettlementReply, getSettlement, findSettlementByReply, findPendingByReply,
    confirmExternalSettlement: (scope: TabScope, actor: string, input: Confirmation) => confirmSettlement(scope, actor, input, "external"),
    confirmDemoSettlement: (scope: TabScope, actor: string, input: Confirmation & { settlementId: string }) => confirmSettlement(scope, actor, input, "demo"),
    claimNudgeCooldown, markBankQuipSent,
    loadUsdc, usdcBalanceError, finishUsdc, usdcInFlight,
    beginDelegatedUsdc, saveDelegatedSignature,
  };
}

export type TabStore = ReturnType<typeof createTabStore>;
