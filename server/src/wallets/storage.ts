// Member wallets and the amount guard: the server's half of "the amount is the limit".
//
// Every money movement goes through it:
//   1. recordConfirmation stores the member's "call", "call 20", "pay" or 👍, once per chat event.
//   2. reserve takes part of that amount, atomically, before anything is signed.
//   3. settle records what happened. Only "rejected" (definitely not sent) gives the amount back.
//
// The limit belongs to the basket or share (handle, kind, ref), not to one message: reservations
// under every confirmation of the same basket count against the confirmation being spent, so a
// second "call" never doubles a basket and a second "pay" never pays a share twice.
// Money is integer micro-USD (USDC base units) as bigint.
import type { DatabaseSync } from "node:sqlite";
import { walletConfig } from "./config.ts";

export type SignerState = "none" | "active" | "mismatch";
export type ConfirmationKind = "basket" | "share";
export type ReservationState = "pending" | "sent" | "rejected" | "ambiguous";
export type Outcome = Exclude<ReservationState, "pending">;
export type ReserveRefusal =
  | "unknown_confirmation"
  | "paused"
  | "signer_inactive"
  | "expired"
  | "share_not_exact"
  | "share_taken"
  | "over_amount";

export interface MemberWallet {
  handle: string;
  privyUserId: string;
  walletId: string;
  address: string;
  signer: SignerState;
  paused: boolean;
  updatedAt: number;
}

export interface Confirmation {
  id: number;
  handle: string;
  kind: ConfirmationKind;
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
  updatedAt: Number(row.updated_at),
});

const confirmation = (row: Row): Confirmation => ({
  id: Number(row.id),
  handle: String(row.handle),
  kind: row.kind as ConfirmationKind,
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
  reservedAt: Number(row.reserved_at),
  settledAt: row.settled_at === null ? null : Number(row.settled_at),
});

export class WalletStorage {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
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
      CREATE TABLE IF NOT EXISTS money_confirmations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        handle TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('basket', 'share')),
        ref TEXT NOT NULL,
        amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
        confirmed_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS money_confirmations_target ON money_confirmations (handle, kind, ref);
      CREATE TABLE IF NOT EXISTS money_reservations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        confirmation_id INTEGER NOT NULL REFERENCES money_confirmations(id),
        amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
        state TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'rejected', 'ambiguous')),
        signature TEXT,
        reserved_at INTEGER NOT NULL,
        settled_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS money_reservations_confirmation ON money_reservations (confirmation_id);
    `);
  }

  member(handle: string): MemberWallet | undefined {
    const row = this.db.prepare("SELECT * FROM member_wallets WHERE handle = ?").get(handle);
    return row ? member(row) : undefined;
  }

  /** Records the member's Privy wallet. A different wallet starts with no signer. */
  saveMember(wallet: { handle: string; privyUserId: string; walletId: string; address: string }, at: number): MemberWallet {
    this.db.prepare(`
      INSERT INTO member_wallets VALUES (?, ?, ?, ?, 'none', 0, ?)
      ON CONFLICT (handle) DO UPDATE SET
        signer = CASE WHEN wallet_id = excluded.wallet_id THEN signer ELSE 'none' END,
        privy_user_id = excluded.privy_user_id, wallet_id = excluded.wallet_id,
        address = excluded.address, updated_at = excluded.updated_at
    `).run(wallet.handle, wallet.privyUserId, wallet.walletId, wallet.address, at);
    return this.member(wallet.handle)!;
  }

  setSigner(handle: string, signer: SignerState, at: number): void {
    this.db.prepare("UPDATE member_wallets SET signer = ?, updated_at = ? WHERE handle = ?").run(signer, at, handle);
  }

  setPaused(handle: string, paused: boolean, at: number): void {
    this.db.prepare("UPDATE member_wallets SET paused = ?, updated_at = ? WHERE handle = ?").run(paused ? 1 : 0, at, handle);
  }

  /** Stores one confirming chat event. A redelivered event returns the row it already made. */
  recordConfirmation(input: {
    handle: string;
    kind: ConfirmationKind;
    ref: string;
    amountMicros: bigint;
    eventId: string;
    at: number;
  }): Confirmation {
    if (input.amountMicros <= 0n) throw new Error("A confirmation needs a positive amount");
    if (!input.ref || !input.eventId) throw new Error("A confirmation needs a ref and an event ID");
    const select = this.db.prepare("SELECT * FROM money_confirmations WHERE event_id = ?");
    select.setReadBigInts(true);
    return this.transaction(() => {
      this.db.prepare(`
        INSERT INTO money_confirmations (event_id, handle, kind, ref, amount_micros, confirmed_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING
      `).run(input.eventId, input.handle, input.kind, input.ref, input.amountMicros, input.at,
        input.at + walletConfig.confirmationWindowMs);
      return confirmation(select.get(input.eventId)!);
    });
  }

  /** Takes `amountMicros` of a confirmation before anything is signed, or says why not. */
  reserve(confirmationId: number, amountMicros: bigint, at: number): ReserveResult {
    if (amountMicros <= 0n) throw new Error("A reservation needs a positive amount");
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

      const held = this.db.prepare(`
        SELECT COALESCE(SUM(r.amount_micros), 0) AS held FROM money_reservations r
        JOIN money_confirmations c ON c.id = r.confirmation_id
        WHERE c.handle = ? AND c.kind = ? AND c.ref = ? AND r.state != 'rejected'
      `);
      held.setReadBigInts(true);
      const heldMicros = BigInt(held.get(confirmed.handle, confirmed.kind, confirmed.ref)!.held as bigint);
      if (confirmed.kind === "share") {
        if (amountMicros !== confirmed.amountMicros) return { ok: false, reason: "share_not_exact" };
        if (heldMicros > 0n) return { ok: false, reason: "share_taken" };
      } else if (heldMicros + amountMicros > confirmed.amountMicros) {
        return { ok: false, reason: "over_amount" };
      }

      const { lastInsertRowid } = this.db.prepare(`
        INSERT INTO money_reservations (confirmation_id, amount_micros, state, reserved_at) VALUES (?, ?, 'pending', ?)
      `).run(confirmationId, amountMicros, at);
      return { ok: true, reservation: this.reservation(Number(lastInsertRowid))! };
    });
  }

  /** Records a pending reservation's outcome. Settled reservations never move again. */
  settle(reservationId: number, outcome: Outcome, signature?: string): Reservation {
    const { changes } = this.db.prepare(`
      UPDATE money_reservations SET state = ?, signature = ?, settled_at = ? WHERE id = ? AND state = 'pending'
    `).run(outcome, signature ?? null, Date.now(), reservationId);
    if (changes === 0) throw new Error(`Reservation ${reservationId} is not pending`);
    return this.reservation(reservationId)!;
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

  private transaction<T>(work: () => T): T {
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
