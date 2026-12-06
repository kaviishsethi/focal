// Member wallets and the amount guard: the server's half of "the amount is the limit".
//
// Every money movement goes through it:
//   1. recordConfirmation stores the member's "call", "call 20", "fold" or 👍, once per chat event.
//   2. reserve takes part of that amount, atomically, before anything is signed. Each reservation
//      gets a random UUID when it's made, stored on its row: Privy's idempotency key and reference ID
//      for anything signed against it, so no two reservations can ever share a key.
//   3. claim moves a reservation from pending to signing, once, before anything reaches Privy.
//   4. settle records what happened to a signing reservation. A rejected basket reservation
//      gives the amount back. A rejected payment requires a fresh request.
//   5. resolve, for reconciling only, settles a reservation left signing or ambiguous: as sent on
//      proof it landed, as rejected on proof it never can. Without proof it stays as it is.
//
// The member's latest word wins: a confirmation with a newer one for the same basket can't be
// reserved against, so "call 20" then "call 5" leaves 5 as the cap.
// The limit belongs to the basket (handle, kind, ref), not to one message: reservations under every
// confirmation of the same basket count against the confirmation being spent, so a second "call"
// never doubles a basket. A payment takes one full reservation for its confirmed recipient.
// A basket confirmation may hold one zero reservation, once: Phoenix onboarding, which moves no USDC.
// The signer then refuses any transaction that moves more than 0 (sign.ts refusal).
// Money is integer micro-USD (USDC base units) as bigint.
//
// Transactions: each method runs inside the connection's open transaction if there is one, and in
// its own BEGIN IMMEDIATE otherwise. A caller that records something in another storage with a
// reservation (execution's step row) builds both storages on the same DatabaseSync connection and
// opens the outer transaction with BEGIN IMMEDIATE, so the two commit or roll back together.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { walletConfig } from "./config.ts";

// In node:sqlite since Node 22.16; @types/node 22.15 doesn't have it yet.
declare module "node:sqlite" {
  interface DatabaseSync {
    readonly isTransaction: boolean;
  }
}

export type SignerState = "none" | "active" | "mismatch";
export type ConfirmationKind = "basket" | "payment";
export type ReservationState = "pending" | "signing" | "sent" | "rejected" | "ambiguous";
export type Outcome = Exclude<ReservationState, "pending" | "signing">;
export type ReserveRefusal =
  | "unknown_confirmation"
  | "paused"
  | "signer_inactive"
  | "expired"
  | "superseded"
  | "over_amount"
  | "zero_taken";

export interface MemberWallet {
  handle: string;
  privyUserId: string;
  walletId: string;
  address: string;
  signer: SignerState;
  paused: boolean;
  /** What Bluff calls the member in the chat, from setup; lowercase. */
  displayName: string | null;
  updatedAt: number;
}

export interface Confirmation {
  id: number;
  handle: string;
  kind: ConfirmationKind;
  recipientAddress: string | null;
  ref: string;
  amountMicros: bigint;
  eventId: string;
  confirmedAt: number;
  expiresAt: number;
}

export interface Reservation {
  id: number;
  confirmationId: number;
  amountMicros: bigint;
  state: ReservationState;
  signature: string | null;
  /** A random UUID made with the reservation: Privy's idempotency key and reference ID for it. */
  idempotencyKey: string;
  reservedAt: number;
  settledAt: number | null;
}

export type ReserveResult = { ok: true; reservation: Reservation } | { ok: false; reason: ReserveRefusal };

type Row = Record<string, unknown>;

const member = (row: Row): MemberWallet => ({
  handle: String(row.handle),
  privyUserId: String(row.privy_user_id),
  walletId: String(row.wallet_id),
  address: String(row.address),
  signer: row.signer as SignerState,
  paused: Number(row.paused) === 1,
  displayName: row.display_name == null ? null : String(row.display_name),
  updatedAt: Number(row.updated_at),
});

const confirmation = (row: Row): Confirmation => ({
  id: Number(row.id),
  handle: String(row.handle),
  kind: row.kind as ConfirmationKind,
  recipientAddress: row.recipient_address == null ? null : String(row.recipient_address),
  ref: String(row.ref),
  amountMicros: BigInt(row.amount_micros as bigint),
  eventId: String(row.event_id),
  confirmedAt: Number(row.confirmed_at),
  expiresAt: Number(row.expires_at),
});

const reservation = (row: Row): Reservation => ({
  id: Number(row.id),
  confirmationId: Number(row.confirmation_id),
  amountMicros: BigInt(row.amount_micros as bigint),
  state: row.state as ReservationState,
  signature: row.signature === null ? null : String(row.signature),
  idempotencyKey: String(row.idempotency_key),
  reservedAt: Number(row.reserved_at),
  settledAt: row.settled_at === null ? null : Number(row.settled_at),
});

function confirmationsTable(name: string, ifNotExists: string): string {
  return `
    CREATE TABLE ${ifNotExists}${name} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      handle TEXT NOT NULL,
      kind TEXT NOT NULL,
      recipient_address TEXT,
      ref TEXT NOT NULL,
      amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
      confirmed_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      CHECK ((kind = 'basket' AND recipient_address IS NULL) OR (kind = 'payment' AND recipient_address IS NOT NULL))
    ) STRICT;`;
}

function reservationsTable(name: string, ifNotExists: string, confirmations = "money_confirmations"): string {
  return `
    CREATE TABLE ${ifNotExists}${name} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      confirmation_id INTEGER NOT NULL REFERENCES ${confirmations}(id),
      amount_micros INTEGER NOT NULL CHECK (amount_micros >= 0),
      state TEXT NOT NULL CHECK (state IN ('pending', 'signing', 'sent', 'rejected', 'ambiguous')),
      signature TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      reserved_at INTEGER NOT NULL,
      settled_at INTEGER
    ) STRICT;`;
}

export class WalletStorage {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    // node:sqlite's isTransaction (Node 22.16+) is how a method knows to join a caller's transaction.
    if (typeof db.isTransaction !== "boolean") throw new Error("WalletStorage needs Node 22.16 or later");
    this.db = db;
    this.transaction(() => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS member_wallets (
        handle TEXT PRIMARY KEY,
        privy_user_id TEXT NOT NULL,
        wallet_id TEXT NOT NULL,
        address TEXT NOT NULL,
        signer TEXT NOT NULL CHECK (signer IN ('none', 'active', 'mismatch')),
        paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
        updated_at INTEGER NOT NULL
      ) STRICT;
      ${confirmationsTable("money_confirmations", "IF NOT EXISTS ")}
      ${reservationsTable("money_reservations", "IF NOT EXISTS ")}
      `);
      const hasColumn = (table: string, column: string) =>
        db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) !== undefined;
      if (!hasColumn("member_wallets", "display_name")) db.exec("ALTER TABLE member_wallets ADD COLUMN display_name TEXT");
      if (!hasColumn("money_reservations", "idempotency_key")) this.upgradeReservations();
      if (!hasColumn("money_confirmations", "recipient_address")) this.upgradeConfirmations();
      db.exec(`
        CREATE INDEX IF NOT EXISTS money_confirmations_target ON money_confirmations (handle, kind, ref);
        CREATE INDEX IF NOT EXISTS money_reservations_confirmation ON money_reservations (confirmation_id);
      `);
    });
  }

  /** Replace the old kind CHECK with foreign keys enabled. Archive any retired share records. */
  private upgradeConfirmations(): void {
    const db = this.db;
    if (db.prepare("SELECT 1 FROM money_confirmations WHERE kind <> 'basket' LIMIT 1").get()) {
      db.exec(`
        CREATE TABLE legacy_money_confirmations AS SELECT * FROM money_confirmations WHERE kind <> 'basket';
        CREATE TABLE legacy_money_reservations AS SELECT r.* FROM money_reservations r
          JOIN legacy_money_confirmations c ON c.id = r.confirmation_id;
      `);
    }
    db.exec(`
      ${confirmationsTable("money_confirmations_upgrade", "")}
      ${reservationsTable("money_reservations_upgrade", "", "money_confirmations_upgrade")}
      INSERT INTO money_confirmations_upgrade (id, event_id, handle, kind, ref, amount_micros, confirmed_at, expires_at)
        SELECT id, event_id, handle, kind, ref, amount_micros, confirmed_at, expires_at
        FROM money_confirmations WHERE kind = 'basket';
      INSERT INTO money_reservations_upgrade
        SELECT r.* FROM money_reservations r JOIN money_confirmations_upgrade c ON c.id = r.confirmation_id;
    `);
    const sequences = db.prepare("SELECT name, seq FROM sqlite_sequence WHERE name IN ('money_confirmations', 'money_reservations')")
      .all();
    const preserve = db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)");
    const clear = db.prepare("DELETE FROM sqlite_sequence WHERE name = ?");
    for (const { name, seq } of sequences) {
      const upgraded = `${name}_upgrade`;
      clear.run(upgraded);
      preserve.run(upgraded, seq!);
    }
    db.exec(`
      DROP TABLE money_reservations;
      DROP TABLE money_confirmations;
      ALTER TABLE money_confirmations_upgrade RENAME TO money_confirmations;
      ALTER TABLE money_reservations_upgrade RENAME TO money_reservations;
    `);
  }

  /**
   * Rebuilds a reservations table from before zero reservations and stored idempotency keys: same
   * rows and IDs, the amount check relaxed to allow 0, and a fresh UUID key for each row.
   */
  private upgradeReservations(): void {
    this.db.exec(reservationsTable("money_reservations_upgrade", ""));
    const select = this.db.prepare("SELECT * FROM money_reservations ORDER BY id");
    select.setReadBigInts(true);
    const rows = select.all();
    const insert = this.db.prepare(`
      INSERT INTO money_reservations_upgrade
        (id, confirmation_id, amount_micros, state, signature, idempotency_key, reserved_at, settled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of rows) {
      const { id, confirmation_id, amount_micros, state, signature, reserved_at, settled_at } = row;
      insert.run(id!, confirmation_id!, amount_micros!, state!, signature ?? null, randomUUID(), reserved_at!, settled_at ?? null);
    }
    this.db.exec("DROP TABLE money_reservations");
    this.db.exec("ALTER TABLE money_reservations_upgrade RENAME TO money_reservations");
  }

  member(handle: string): MemberWallet | undefined {
    const row = this.db.prepare("SELECT * FROM member_wallets WHERE handle = ?").get(handle);
    return row ? member(row) : undefined;
  }

  /** Records the member's Privy wallet. A different wallet starts with no signer. */
  saveMember(wallet: { handle: string; privyUserId: string; walletId: string; address: string }, at: number): MemberWallet {
    this.db.prepare(`
      INSERT INTO member_wallets (handle, privy_user_id, wallet_id, address, signer, paused, updated_at)
      VALUES (?, ?, ?, ?, 'none', 0, ?)
      ON CONFLICT (handle) DO UPDATE SET
        signer = CASE WHEN wallet_id = excluded.wallet_id THEN signer ELSE 'none' END,
        privy_user_id = excluded.privy_user_id, wallet_id = excluded.wallet_id,
        address = excluded.address, updated_at = excluded.updated_at
    `).run(wallet.handle, wallet.privyUserId, wallet.walletId, wallet.address, at);
    return this.member(wallet.handle)!;
  }

  /**
   * The Privy user's verified phone is now `handle`. Every other row of that user (an old number,
   * which may be reassigned to someone else) loses Bluff's signer, and `retired`, which joins this
   * transaction, drops what pointed at those handles. Returns the retired handles.
   */
  retireOtherHandles(privyUserId: string, handle: string, at: number, retired: (handles: string[]) => void): string[] {
    return this.transaction(() => {
      const old = this.db.prepare("SELECT handle FROM member_wallets WHERE privy_user_id = ? AND handle <> ?")
        .all(privyUserId, handle).map((row) => String(row.handle));
      if (old.length === 0) return old;
      const none = this.db.prepare("UPDATE member_wallets SET signer = 'none', updated_at = ? WHERE handle = ?");
      for (const stale of old) none.run(at, stale);
      retired(old);
      return old;
    });
  }

  setSigner(handle: string, signer: SignerState, at: number): void {
    this.db.prepare("UPDATE member_wallets SET signer = ?, updated_at = ? WHERE handle = ?").run(signer, at, handle);
  }

  /** Records a name that passed displayName() in api.ts. */
  setDisplayName(handle: string, name: string, at: number): void {
    this.db.prepare("UPDATE member_wallets SET display_name = ?, updated_at = ? WHERE handle = ?").run(name, at, handle);
  }

  setPaused(handle: string, paused: boolean, at: number): void {
    this.db.prepare("UPDATE member_wallets SET paused = ?, updated_at = ? WHERE handle = ?").run(paused ? 1 : 0, at, handle);
  }

  /**
   * Stores one confirming chat event. A redelivered event returns the row it already made; an event
   * ID that comes back with a different member, target or amount is refused.
   */
  recordConfirmation(input: {
    handle: string;
    kind: ConfirmationKind;
    recipientAddress?: string | null;
    ref: string;
    amountMicros: bigint;
    eventId: string;
    at: number;
  }): Confirmation {
    if (input.amountMicros <= 0n) throw new Error("A confirmation needs a positive amount");
    if (!input.ref || !input.eventId) throw new Error("A confirmation needs a ref and an event ID");
    const recipient = input.recipientAddress ?? null;
    if (input.kind === "payment" ? !recipient : recipient !== null) throw new Error("Invalid confirmation recipient");
    const select = this.db.prepare("SELECT * FROM money_confirmations WHERE event_id = ?");
    select.setReadBigInts(true);
    return this.transaction(() => {
      this.db.prepare(`
        INSERT INTO money_confirmations (event_id, handle, kind, recipient_address, ref, amount_micros, confirmed_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING
      `).run(input.eventId, input.handle, input.kind, recipient, input.ref, input.amountMicros, input.at,
        input.at + walletConfig.confirmationWindowMs);
      const stored = confirmation(select.get(input.eventId)!);
      if (stored.handle !== input.handle || stored.kind !== input.kind || stored.recipientAddress !== recipient
        || stored.ref !== input.ref || stored.amountMicros !== input.amountMicros) {
        throw new Error("This event ID already holds a different confirmation");
      }
      return stored;
    });
  }

  /**
   * Takes `amountMicros` of a confirmation before anything is signed, or says why not. A basket
   * confirmation may take 0 once, for a step that moves no USDC; a close confirmation (ref
   * "close:…") takes one 0 per leg it closes, and the guard lets a 0 sign only a close step.
   */
  reserve(confirmationId: number, amountMicros: bigint, at: number): ReserveResult {
    if (amountMicros < 0n) throw new Error("A reservation can't be negative");
    return this.transaction((): ReserveResult => {
      const select = this.db.prepare(`
        SELECT c.*, m.signer, m.paused FROM money_confirmations c
        LEFT JOIN member_wallets m ON m.handle = c.handle WHERE c.id = ?
      `);
      select.setReadBigInts(true);
      const row = select.get(confirmationId);
      if (!row) return { ok: false, reason: "unknown_confirmation" };
      const confirmed = confirmation(row);
      if (Number(row.paused) === 1) return { ok: false, reason: "paused" };
      if (row.signer !== "active") return { ok: false, reason: "signer_inactive" };
      if (at >= confirmed.expiresAt) return { ok: false, reason: "expired" };
      const newer = this.db.prepare(`
        SELECT 1 FROM money_confirmations WHERE handle = ? AND kind = ? AND ref = ?
        AND (confirmed_at > ? OR (confirmed_at = ? AND id > ?)) LIMIT 1
      `).get(confirmed.handle, confirmed.kind, confirmed.ref, confirmed.confirmedAt, confirmed.confirmedAt, confirmed.id);
      if (newer) return { ok: false, reason: "superseded" };
      if (confirmed.kind === "payment" && amountMicros !== confirmed.amountMicros) return { ok: false, reason: "over_amount" };
      const held = this.db.prepare(`
        SELECT COALESCE(SUM(r.amount_micros), 0) AS held FROM money_reservations r
        JOIN money_confirmations c ON c.id = r.confirmation_id
        WHERE c.handle = ? AND c.kind = ? AND c.ref = ? AND (c.kind = 'payment' OR r.state != 'rejected')
      `);
      held.setReadBigInts(true);
      const heldMicros = BigInt(held.get(confirmed.handle, confirmed.kind, confirmed.ref)!.held as bigint);
      if (heldMicros + amountMicros > confirmed.amountMicros) {
        return { ok: false, reason: "over_amount" };
      } else if (amountMicros === 0n && !confirmed.ref.startsWith("close:") && this.db.prepare(
        "SELECT 1 FROM money_reservations WHERE confirmation_id = ? AND amount_micros = 0 LIMIT 1",
      ).get(confirmationId)) {
        return { ok: false, reason: "zero_taken" };
      }

      const { lastInsertRowid } = this.db.prepare(`
        INSERT INTO money_reservations (confirmation_id, amount_micros, state, idempotency_key, reserved_at)
        VALUES (?, ?, 'pending', ?, ?)
      `).run(confirmationId, amountMicros, randomUUID(), at);
      return { ok: true, reservation: this.reservation(Number(lastInsertRowid))! };
    });
  }

  /**
   * Moves a pending reservation to signing, once. Only the caller that gets true may go on to sign;
   * a second caller on the same reservation gets false and must not reach Privy.
   */
  claim(reservationId: number): boolean {
    const { changes } = this.db.prepare(`
      UPDATE money_reservations SET state = 'signing' WHERE id = ? AND state = 'pending'
    `).run(reservationId);
    return changes === 1;
  }

  /** A never-claimed payment can be abandoned after its prepared blockhash expires. */
  cancelPendingPayment(reservationId: number, at: number): boolean {
    const { changes } = this.db.prepare(`
      UPDATE money_reservations SET state = 'rejected', settled_at = ?
      WHERE id = ? AND state = 'pending' AND confirmation_id IN (SELECT id FROM money_confirmations WHERE kind = 'payment')
    `).run(at, reservationId);
    return changes === 1;
  }

  /** Records a signing reservation's outcome. Settled reservations never move again (but for resolve, on proof). */
  settle(reservationId: number, outcome: Outcome, at: number, signature?: string): Reservation {
    const { changes } = this.db.prepare(`
      UPDATE money_reservations SET state = ?, signature = ?, settled_at = ? WHERE id = ? AND state = 'signing'
    `).run(outcome, signature ?? null, at, reservationId);
    if (changes === 0) throw new Error(`Reservation ${reservationId} is not signing`);
    return this.reservation(reservationId)!;
  }

  /**
   * Reconciling only: settles a reservation left signing or ambiguous, on proof. "sent" when it
   * landed, "rejected" when it can never land. False when it had already moved on.
   */
  resolve(reservationId: number, outcome: "sent" | "rejected", at: number, signature?: string): boolean {
    const { changes } = this.db.prepare(`
      UPDATE money_reservations SET state = ?, signature = COALESCE(?, signature), settled_at = ?
      WHERE id = ? AND state IN ('signing', 'ambiguous')
    `).run(outcome, signature ?? null, at, reservationId);
    return changes === 1;
  }

  /** Reservations that never settled cleanly: left signing by a stop, or ambiguous. */
  unresolved(): Reservation[] {
    const select = this.db.prepare("SELECT * FROM money_reservations WHERE state IN ('signing', 'ambiguous') ORDER BY id");
    select.setReadBigInts(true);
    return select.all().map(reservation);
  }

  reservation(id: number): Reservation | undefined {
    const select = this.db.prepare("SELECT * FROM money_reservations WHERE id = ?");
    select.setReadBigInts(true);
    const row = select.get(id);
    return row ? reservation(row) : undefined;
  }

  /** The reservation with the confirmation it spends and that member's wallet, for the signer. */
  spending(reservationId: number): { reservation: Reservation; confirmation: Confirmation; member?: MemberWallet } | undefined {
    const spent = this.reservation(reservationId);
    if (!spent) return;
    const select = this.db.prepare("SELECT * FROM money_confirmations WHERE id = ?");
    select.setReadBigInts(true);
    const confirmed = confirmation(select.get(spent.confirmationId)!);
    return { reservation: spent, confirmation: confirmed, member: this.member(confirmed.handle) };
  }

  /** Runs inside the caller's open transaction, or in its own BEGIN IMMEDIATE when there isn't one. */
  private transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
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
