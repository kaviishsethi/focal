// What execution did, next to the guard's reservations: one step per reservation (its kind, the
// signature, whether it landed, and the non-secret IDs reconciling needs), and what each basket
// holds. Each basket keeps its own size and collateral, so closing one later reduces only its own.
// No transaction body, key or secret is ever stored.
import type { DatabaseSync } from "node:sqlite";

export type StepKind = "gas" | "phoenix_onboard" | "phoenix_open" | "jupiter_order" | "share";
/** pending: not yet known; landed / not_landed: proven; unknown: watched, no proof either way. */
export type Landing = "pending" | "landed" | "not_landed" | "unknown";

/** Non-secret IDs a step needs for reconciling. */
export interface StepDetail {
  lastValidBlockHeight?: string;
  orderPubkey?: string;
  positionPubkey?: string;
  /** A share's Solana Pay reference. */
  reference?: string;
  /** Privy's Swap action, when the gas swap went that way. */
  actionId?: string;
  /** Jupiter's fill: filled, failed or pending. */
  fill?: "filled" | "failed" | "pending";
  /** The position a leg's step opens once it lands, kept with the step so reconciling can record it too. */
  position?: {
    handle: string;
    venue: BasketPosition["venue"];
    market: string;
    side: BasketPosition["side"];
    childIndex: number | null;
    size: string;
    spentMicros: string;
  };
}

export interface ExecutionStep {
  reservationId: number;
  confirmationId: number;
  kind: StepKind;
  legIndex: number | null;
  signature: string | null;
  landing: Landing;
  detail: StepDetail;
  createdAt: number;
  updatedAt: number;
}

export interface BasketPosition {
  id: number;
  confirmationId: number;
  handle: string;
  venue: "phoenix" | "jupiter";
  /** A Phoenix symbol or a Jupiter market ID. */
  market: string;
  side: "long" | "short" | "yes" | "no";
  /** Phoenix's isolated subaccount. */
  childIndex: number | null;
  /** Base lots (Phoenix) or estimated micro-contracts (Jupiter), for this basket only. */
  size: bigint;
  /** The collateral or deposit this basket put in. */
  spentMicros: bigint;
  signature: string;
  state: "open" | "pending_fill" | "not_filled";
  openedAt: number;
}

type Row = Record<string, unknown>;

const step = (row: Row): ExecutionStep => ({
  reservationId: Number(row.reservation_id),
  confirmationId: Number(row.confirmation_id),
  kind: row.kind as StepKind,
  legIndex: row.leg_index === null ? null : Number(row.leg_index),
  signature: row.signature === null ? null : String(row.signature),
  landing: row.landing as Landing,
  detail: JSON.parse(String(row.detail)) as StepDetail,
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
});

const position = (row: Row): BasketPosition => ({
  id: Number(row.id),
  confirmationId: Number(row.confirmation_id),
  handle: String(row.handle),
  venue: row.venue as BasketPosition["venue"],
  market: String(row.market),
  side: row.side as BasketPosition["side"],
  childIndex: row.child_index === null ? null : Number(row.child_index),
  size: BigInt(String(row.size)),
  spentMicros: BigInt(row.spent_micros as bigint),
  signature: String(row.signature),
  state: row.state as BasketPosition["state"],
  openedAt: Number(row.opened_at),
});

export class ExecutionStorage {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS execution_steps (
        reservation_id INTEGER PRIMARY KEY,
        confirmation_id INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('gas', 'phoenix_onboard', 'phoenix_open', 'jupiter_order', 'share')),
        leg_index INTEGER,
        signature TEXT,
        landing TEXT NOT NULL CHECK (landing IN ('pending', 'landed', 'not_landed', 'unknown')),
        detail TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS execution_steps_confirmation ON execution_steps (confirmation_id);
      CREATE TABLE IF NOT EXISTS execution_positions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        confirmation_id INTEGER NOT NULL,
        handle TEXT NOT NULL,
        venue TEXT NOT NULL CHECK (venue IN ('phoenix', 'jupiter')),
        market TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('long', 'short', 'yes', 'no')),
        child_index INTEGER,
        size TEXT NOT NULL,
        spent_micros INTEGER NOT NULL,
        signature TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'pending_fill', 'not_filled')),
        opened_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS execution_positions_handle ON execution_positions (handle);
      CREATE UNIQUE INDEX IF NOT EXISTS execution_positions_signature ON execution_positions (signature);
    `);
  }

  /** Records a step for a reservation just made; run inside the reserve's transaction. */
  addStep(input: { reservationId: number; confirmationId: number; kind: StepKind; legIndex: number | null; detail?: StepDetail; at: number }): void {
    this.db.prepare(`
      INSERT INTO execution_steps (reservation_id, confirmation_id, kind, leg_index, landing, detail, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(input.reservationId, input.confirmationId, input.kind, input.legIndex, JSON.stringify(input.detail ?? {}), input.at, input.at);
  }

  updateStep(reservationId: number, change: { signature?: string; landing?: Landing; detail?: StepDetail }, at: number): void {
    const current = this.step(reservationId);
    if (!current) throw new Error(`No step for reservation ${reservationId}`);
    this.db.prepare("UPDATE execution_steps SET signature = ?, landing = ?, detail = ?, updated_at = ? WHERE reservation_id = ?").run(
      change.signature ?? current.signature, change.landing ?? current.landing, JSON.stringify({ ...current.detail, ...change.detail }), at, reservationId,
    );
  }

  step(reservationId: number): ExecutionStep | undefined {
    const row = this.db.prepare("SELECT * FROM execution_steps WHERE reservation_id = ?").get(reservationId);
    return row ? step(row) : undefined;
  }

  steps(confirmationId: number): ExecutionStep[] {
    return this.db.prepare("SELECT * FROM execution_steps WHERE confirmation_id = ? ORDER BY reservation_id").all(confirmationId).map(step);
  }

  /** Steps whose landing nobody has proven yet. */
  unproven(): ExecutionStep[] {
    return this.db.prepare("SELECT * FROM execution_steps WHERE landing IN ('pending', 'unknown') ORDER BY reservation_id").all().map(step);
  }

  /** Records the position a landed step opened, from the leg kept with the step. Once per signature. */
  openPosition(reservationId: number, signature: string, state: BasketPosition["state"], at: number): void {
    const found = this.step(reservationId);
    const leg = found?.detail.position;
    if (!found || !leg) return;
    this.db.prepare(`
      INSERT INTO execution_positions (confirmation_id, handle, venue, market, side, child_index, size, spent_micros, signature, state, opened_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (signature) DO UPDATE SET state = excluded.state
    `).run(found.confirmationId, leg.handle, leg.venue, leg.market, leg.side, leg.childIndex, leg.size, BigInt(leg.spentMicros), signature, state, at);
  }

  positions(handle: string): BasketPosition[] {
    const select = this.db.prepare("SELECT * FROM execution_positions WHERE handle = ? ORDER BY id");
    select.setReadBigInts(true);
    return select.all(handle).map(position);
  }
}

/**
 * Runs `work` in one BEGIN IMMEDIATE on the shared connection, so a check in one storage and a
 * reservation in another commit or roll back together, and no other connection writes in between.
 */
export function atomically<T>(db: DatabaseSync, work: () => T): T {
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
