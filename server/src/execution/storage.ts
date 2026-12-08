// What execution did, next to the guard's reservations: one run per confirmation (who's running it,
// its plan, and how it ended), one step per reservation (its kind, the signature, whether it landed,
// and the non-secret IDs reconciling needs), and what each basket holds. Each basket keeps its own
// size and collateral, so closing one later reduces only its own. A closed position keeps its row,
// and execution_closes says when it closed and what came back. Each close signature has its attempt
// (execution_close_attempts), written with its reservation before signing and carrying the close it
// records once it lands, so reconciling after a stop can record it without signing again.
// No transaction body, key or secret is ever stored.
//
// A spot holding is a position at venue "jupiter_spot", side "buy", its market the token's mint and its
// size the token's base units. A database made before spot existed has its CHECK constraints rebuilt
// to allow these, once, rows kept as they are (migrateChecks).
import type { DatabaseSync } from "node:sqlite";

export type StepKind = "gas" | "phoenix_onboard" | "phoenix_open" | "jupiter_order" | "jupiter_spot_buy";
/** pending: not yet known; landed / not_landed: proven; unknown: watched, no proof either way. */
export type Landing = "pending" | "landed" | "not_landed" | "unknown";

/** Non-secret IDs a step needs for reconciling. */
export interface StepDetail {
  /**
   * The blockhash the signed message carries and its last valid height, from the same response
   * (our own getLatestBlockhash, or Jupiter's txMeta checked against the message). Set before
   * signing, and only for a step whose blockhash nobody else can replace.
   */
  blockhash?: string;
  lastValidBlockHeight?: string;
  orderPubkey?: string;
  positionPubkey?: string;
  /** "privy_swap" when the gas swap went through Privy's Swap action; then its action ID. */
  via?: "privy_swap";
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
  venue: "phoenix" | "jupiter" | "jupiter_spot";
  /** A Phoenix symbol, a Jupiter market ID, or a spot token's mint. */
  market: string;
  side: "long" | "short" | "yes" | "no" | "buy";
  /** Phoenix's isolated subaccount. */
  childIndex: number | null;
  /** Base lots (Phoenix), estimated micro-contracts (Jupiter) or the token's base units Jupiter quoted (spot), for this basket only. */
  size: bigint;
  /** The collateral or deposit this basket put in. */
  spentMicros: bigint;
  signature: string;
  state: "open" | "pending_fill" | "not_filled";
  openedAt: number;
}

/** A position a close confirmation took off, with what it came to. */
export interface ClosedPosition {
  /** The execution_positions row it closed. */
  positionId: number;
  /** The member's close confirmation (not the one that opened it). */
  confirmationId: number;
  handle: string;
  venue: BasketPosition["venue"];
  market: string;
  side: BasketPosition["side"];
  spentMicros: bigint;
  /** What came back: the collateral at the exit, the sale, the claim, or 0 for a losing side. */
  proceedsMicros: bigint;
  /** proceedsMicros - spentMicros. */
  realizedPnlMicros: bigint;
  /** The mark (perp), price per contract (event) or price per whole token (spot) it closed at. */
  exitPriceMicros: bigint;
  /** The close's signature, or "" when nothing needed signing (a losing side). */
  signature: string;
  closedAt: number;
}

/** The step a close attempt signs. */
export type CloseStep = "phoenix_close" | "jupiter_sell" | "jupiter_claim" | "jupiter_spot_sell";

/** Non-secret IDs a close attempt needs for reconciling. */
export interface CloseAttemptDetail {
  step: CloseStep;
  /** The signed message's blockhash and its last valid height, set before signing. */
  blockhash?: string;
  lastValidBlockHeight?: string;
  /** A sale's order account, whose fill Jupiter reports. */
  orderPubkey?: string;
  /** A landed sale's fill. */
  fill?: "filled" | "failed" | "pending";
}

/** One close signature for one position: the close it records once proven landed (and, for a sale, filled). */
export interface CloseAttempt {
  reservationId: number;
  openConfirmationId: number;
  closeConfirmationId: number;
  positionId: number;
  handle: string;
  venue: BasketPosition["venue"];
  market: string;
  side: BasketPosition["side"];
  spentMicros: bigint;
  proceedsMicros: bigint;
  realizedPnlMicros: bigint;
  exitPriceMicros: bigint;
  signature: string | null;
  landing: Landing;
  detail: CloseAttemptDetail;
  createdAt: number;
  updatedAt: number;
}

/** One confirmation's run: claimed by one process at a time, with its plan and, once over, its outcome. */
export interface Run {
  confirmationId: number;
  owner: string;
  state: "running" | "finished";
  /** The plan as JSON (bigints tagged), so a resumed run can say which legs went in. */
  plan: unknown;
  outcome: unknown;
}

export type RunClaim = "new" | "resume" | "running_here" | { finished: unknown };

/** JSON that keeps bigints. */
export const encode = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? { $bigint: String(v) } : v));
export const decode = (text: string): unknown => JSON.parse(text, (_, v) =>
  (v !== null && typeof v === "object" && typeof (v as { $bigint?: unknown }).$bigint === "string" ? BigInt((v as { $bigint: string }).$bigint) : v));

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

const closed = (row: Row): ClosedPosition => ({
  positionId: Number(row.position_id),
  confirmationId: Number(row.confirmation_id),
  handle: String(row.handle),
  venue: row.venue as ClosedPosition["venue"],
  market: String(row.market),
  side: row.side as ClosedPosition["side"],
  spentMicros: BigInt(row.spent_micros as bigint),
  proceedsMicros: BigInt(row.proceeds_micros as bigint),
  realizedPnlMicros: BigInt(row.realized_pnl_micros as bigint),
  exitPriceMicros: BigInt(row.exit_price_micros as bigint),
  signature: String(row.signature),
  closedAt: Number(row.closed_at),
});

const attempt = (row: Row): CloseAttempt => ({
  reservationId: Number(row.reservation_id),
  openConfirmationId: Number(row.open_confirmation_id),
  closeConfirmationId: Number(row.close_confirmation_id),
  positionId: Number(row.position_id),
  handle: String(row.handle),
  venue: row.venue as CloseAttempt["venue"],
  market: String(row.market),
  side: row.side as CloseAttempt["side"],
  spentMicros: BigInt(row.spent_micros as bigint),
  proceedsMicros: BigInt(row.proceeds_micros as bigint),
  realizedPnlMicros: BigInt(row.realized_pnl_micros as bigint),
  exitPriceMicros: BigInt(row.exit_price_micros as bigint),
  signature: row.signature === null ? null : String(row.signature),
  landing: row.landing as Landing,
  detail: JSON.parse(String(row.detail)) as CloseAttemptDetail,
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
    migrateChecks(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS execution_steps (
        reservation_id INTEGER PRIMARY KEY,
        confirmation_id INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('gas', 'phoenix_onboard', 'phoenix_open', 'jupiter_order', 'jupiter_spot_buy')),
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
        venue TEXT NOT NULL CHECK (venue IN ('phoenix', 'jupiter', 'jupiter_spot')),
        market TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('long', 'short', 'yes', 'no', 'buy')),
        child_index INTEGER,
        size TEXT NOT NULL,
        spent_micros INTEGER NOT NULL,
        signature TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'pending_fill', 'not_filled')),
        opened_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS execution_positions_handle ON execution_positions (handle);
      CREATE UNIQUE INDEX IF NOT EXISTS execution_positions_signature ON execution_positions (signature);
      CREATE TABLE IF NOT EXISTS execution_runs (
        confirmation_id INTEGER PRIMARY KEY,
        owner TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('running', 'finished')),
        plan TEXT,
        outcome TEXT,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS execution_closes (
        position_id INTEGER PRIMARY KEY,
        confirmation_id INTEGER NOT NULL,
        handle TEXT NOT NULL,
        venue TEXT NOT NULL,
        market TEXT NOT NULL,
        side TEXT NOT NULL,
        spent_micros INTEGER NOT NULL,
        proceeds_micros INTEGER NOT NULL,
        realized_pnl_micros INTEGER NOT NULL,
        exit_price_micros INTEGER NOT NULL,
        signature TEXT NOT NULL,
        closed_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS execution_closes_handle ON execution_closes (handle);
      CREATE TABLE IF NOT EXISTS execution_close_attempts (
        reservation_id INTEGER PRIMARY KEY,
        open_confirmation_id INTEGER NOT NULL,
        close_confirmation_id INTEGER NOT NULL,
        position_id INTEGER NOT NULL,
        handle TEXT NOT NULL,
        venue TEXT NOT NULL CHECK (venue IN ('phoenix', 'jupiter', 'jupiter_spot')),
        market TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('long', 'short', 'yes', 'no', 'buy')),
        spent_micros INTEGER NOT NULL,
        proceeds_micros INTEGER NOT NULL,
        realized_pnl_micros INTEGER NOT NULL,
        exit_price_micros INTEGER NOT NULL,
        signature TEXT,
        landing TEXT NOT NULL CHECK (landing IN ('pending', 'landed', 'not_landed', 'unknown')),
        detail TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS execution_close_attempts_confirmation ON execution_close_attempts (close_confirmation_id);
      CREATE INDEX IF NOT EXISTS execution_close_attempts_landing ON execution_close_attempts (landing);
    `);
  }

  /**
   * Claims a confirmation's run for `owner` (this process), atomically. "new": nobody ran it.
   * "resume": a stopped process left it running, and it's this one's now. "running_here": this
   * process is already running it. Finished: its outcome, to report again.
   */
  claimRun(confirmationId: number, owner: string, at: number): RunClaim {
    return atomically(this.db, (): RunClaim => {
      const row = this.db.prepare("SELECT owner, state, outcome FROM execution_runs WHERE confirmation_id = ?").get(confirmationId);
      if (!row) {
        this.db.prepare("INSERT INTO execution_runs (confirmation_id, owner, state, started_at, updated_at) VALUES (?, ?, 'running', ?, ?)")
          .run(confirmationId, owner, at, at);
        // Steps with no run row come from before runs were recorded: carry on from them, never over them.
        return this.steps(confirmationId).length ? "resume" : "new";
      }
      if (row.state === "finished") return { finished: row.outcome === null ? null : decode(String(row.outcome)) };
      if (row.owner === owner) return "running_here";
      this.db.prepare("UPDATE execution_runs SET owner = ?, updated_at = ? WHERE confirmation_id = ?").run(owner, at, confirmationId);
      return "resume";
    });
  }

  savePlan(confirmationId: number, plan: unknown, at: number): void {
    this.db.prepare("UPDATE execution_runs SET plan = ?, updated_at = ? WHERE confirmation_id = ?").run(encode(plan), at, confirmationId);
  }

  finishRun(confirmationId: number, outcome: unknown, at: number): void {
    this.db.prepare("UPDATE execution_runs SET state = 'finished', outcome = ?, updated_at = ? WHERE confirmation_id = ?")
      .run(encode(outcome), at, confirmationId);
  }

  run(confirmationId: number): Run | undefined {
    const row = this.db.prepare("SELECT * FROM execution_runs WHERE confirmation_id = ?").get(confirmationId);
    if (!row) return undefined;
    return {
      confirmationId, owner: String(row.owner), state: row.state as Run["state"],
      plan: row.plan === null ? null : decode(String(row.plan)), outcome: row.outcome === null ? null : decode(String(row.outcome)),
    };
  }

  /** Children a member's Phoenix open is still unresolved on: never chosen again until it is. */
  unresolvedChildren(handle: string): Set<number> {
    const rows = this.db.prepare("SELECT * FROM execution_steps WHERE kind = 'phoenix_open' AND landing IN ('pending', 'unknown')").all().map(step);
    return new Set(rows.flatMap((s) => (s.detail.position?.handle === handle && s.detail.position.childIndex !== null ? [s.detail.position.childIndex] : [])));
  }

  /** Landed steps whose position row is missing (a stop between the two, before they were one write). */
  landedWithoutPosition(): ExecutionStep[] {
    return this.db.prepare(`
      SELECT s.* FROM execution_steps s LEFT JOIN execution_positions p ON p.signature = s.signature
      WHERE s.landing = 'landed' AND s.kind IN ('phoenix_open', 'jupiter_order', 'jupiter_spot_buy') AND s.signature IS NOT NULL AND p.id IS NULL
      ORDER BY s.reservation_id
    `).all().map(step);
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

  /** Records the position a landed step opened, from the leg kept with the step. Once per signature; a later state replaces it. */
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

  /** Every member's filled positions that no close has taken off, for tracking. */
  openPositions(): BasketPosition[] {
    const select = this.db.prepare(`
      SELECT * FROM execution_positions WHERE state = 'open' AND id NOT IN (SELECT position_id FROM execution_closes) ORDER BY id
    `);
    select.setReadBigInts(true);
    return select.all().map(position);
  }

  /** One member's filled positions that are still open. */
  openPositionsFor(handle: string): BasketPosition[] {
    const select = this.db.prepare(`
      SELECT * FROM execution_positions WHERE handle = ? AND state = 'open' AND id NOT IN (SELECT position_id FROM execution_closes) ORDER BY id
    `);
    select.setReadBigInts(true);
    return select.all(handle).map(position);
  }

  /** Records a position's close, once: a second close of the same position is ignored. */
  recordClose(input: ClosedPosition): void {
    this.db.prepare(`
      INSERT INTO execution_closes (position_id, confirmation_id, handle, venue, market, side, spent_micros, proceeds_micros,
        realized_pnl_micros, exit_price_micros, signature, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (position_id) DO NOTHING
    `).run(input.positionId, input.confirmationId, input.handle, input.venue, input.market, input.side, input.spentMicros,
      input.proceedsMicros, input.realizedPnlMicros, input.exitPriceMicros, input.signature, input.closedAt);
  }

  /** Records a close attempt for a reservation just made; run inside the reserve's transaction. */
  addCloseAttempt(input: {
    reservationId: number; openConfirmationId: number; closeConfirmationId: number; position: BasketPosition;
    proceedsMicros: bigint; exitPriceMicros: bigint; detail: CloseAttemptDetail; at: number;
  }): void {
    const { position: held } = input;
    this.db.prepare(`
      INSERT INTO execution_close_attempts (reservation_id, open_confirmation_id, close_confirmation_id, position_id, handle, venue, market,
        side, spent_micros, proceeds_micros, realized_pnl_micros, exit_price_micros, landing, detail, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(input.reservationId, input.openConfirmationId, input.closeConfirmationId, held.id, held.handle, held.venue, held.market,
      held.side, held.spentMicros, input.proceedsMicros, input.proceedsMicros - held.spentMicros, input.exitPriceMicros,
      JSON.stringify(input.detail), input.at, input.at);
  }

  updateCloseAttempt(reservationId: number, change: { signature?: string; landing?: Landing; detail?: Partial<CloseAttemptDetail> }, at: number): void {
    const current = this.closeAttempt(reservationId);
    if (!current) throw new Error(`No close attempt for reservation ${reservationId}`);
    this.db.prepare("UPDATE execution_close_attempts SET signature = ?, landing = ?, detail = ?, updated_at = ? WHERE reservation_id = ?").run(
      change.signature ?? current.signature, change.landing ?? current.landing, JSON.stringify({ ...current.detail, ...change.detail }), at, reservationId,
    );
  }

  /** Records the close an attempt carries, under its signature; run inside the caller's transaction. */
  closeFromAttempt(reservationId: number, at: number): void {
    const found = this.closeAttempt(reservationId);
    if (!found?.signature) throw new Error(`No signed close attempt for reservation ${reservationId}`);
    this.recordClose({
      positionId: found.positionId, confirmationId: found.closeConfirmationId, handle: found.handle, venue: found.venue, market: found.market,
      side: found.side, spentMicros: found.spentMicros, proceedsMicros: found.proceedsMicros, realizedPnlMicros: found.realizedPnlMicros,
      exitPriceMicros: found.exitPriceMicros, signature: found.signature, closedAt: at,
    });
  }

  closeAttempt(reservationId: number): CloseAttempt | undefined {
    const select = this.db.prepare("SELECT * FROM execution_close_attempts WHERE reservation_id = ?");
    select.setReadBigInts(true);
    const row = select.get(reservationId);
    return row ? attempt(row) : undefined;
  }

  closeAttempts(closeConfirmationId: number): CloseAttempt[] {
    const select = this.db.prepare("SELECT * FROM execution_close_attempts WHERE close_confirmation_id = ? ORDER BY reservation_id");
    select.setReadBigInts(true);
    return select.all(closeConfirmationId).map(attempt);
  }

  /** Attempts nobody has proven yet, and landed sales whose fill isn't known and whose close isn't recorded. */
  unprovenCloseAttempts(): CloseAttempt[] {
    const select = this.db.prepare(`
      SELECT * FROM execution_close_attempts WHERE landing IN ('pending', 'unknown')
        OR (landing = 'landed' AND position_id NOT IN (SELECT position_id FROM execution_closes)
          AND json_extract(detail, '$.step') = 'jupiter_sell' AND json_extract(detail, '$.fill') IS NOT 'failed')
      ORDER BY reservation_id
    `);
    select.setReadBigInts(true);
    return select.all().map(attempt);
  }

  isClosed(positionId: number): boolean {
    return this.db.prepare("SELECT 1 FROM execution_closes WHERE position_id = ?").get(positionId) !== undefined;
  }

  /** Closes in the order they happened, every member's or one member's. */
  closedPositions(handle?: string): ClosedPosition[] {
    const select = handle === undefined
      ? this.db.prepare("SELECT * FROM execution_closes ORDER BY closed_at, position_id")
      : this.db.prepare("SELECT * FROM execution_closes WHERE handle = ? ORDER BY closed_at, position_id");
    select.setReadBigInts(true);
    return (handle === undefined ? select.all() : select.all(handle)).map(closed);
  }
}

/** Each pre-spot CHECK and what replaces it. A table whose SQL still has the old one is rebuilt. */
const spotChecks: Record<string, [string, string][]> = {
  execution_steps: [
    [
      "CHECK (kind IN ('gas', 'phoenix_onboard', 'phoenix_open', 'jupiter_order'))",
      "CHECK (kind IN ('gas', 'phoenix_onboard', 'phoenix_open', 'jupiter_order', 'jupiter_spot_buy'))",
    ],
    [
      "CHECK (kind IN ('gas', 'phoenix_onboard', 'phoenix_open', 'jupiter_order', 'share'))",
      "CHECK (kind IN ('gas', 'phoenix_onboard', 'phoenix_open', 'jupiter_order', 'jupiter_spot_buy'))",
    ],
  ],
  execution_positions: [
    ["CHECK (venue IN ('phoenix', 'jupiter'))", "CHECK (venue IN ('phoenix', 'jupiter', 'jupiter_spot'))"],
    ["CHECK (side IN ('long', 'short', 'yes', 'no'))", "CHECK (side IN ('long', 'short', 'yes', 'no', 'buy'))"],
  ],
  execution_close_attempts: [
    ["CHECK (venue IN ('phoenix', 'jupiter'))", "CHECK (venue IN ('phoenix', 'jupiter', 'jupiter_spot'))"],
    ["CHECK (side IN ('long', 'short', 'yes', 'no'))", "CHECK (side IN ('long', 'short', 'yes', 'no', 'buy'))"],
  ],
};

/**
 * Rebuilds a table made before spot positions existed with the CHECKs that allow them: the same columns in the same
 * order, every row copied, in one savepoint (so it nests inside a caller's transaction). Its indexes are dropped with
 * the old table and made again by the constructor's CREATE INDEX IF NOT EXISTS.
 */
function migrateChecks(db: DatabaseSync): void {
  for (const [table, checks] of Object.entries(spotChecks)) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    const sql = row === undefined ? undefined : String(row.sql);
    if (sql === undefined || !checks.some(([old]) => sql.includes(old))) continue;
    const rebuilt = checks.reduce((text, [old, replacement]) => text.replace(old, replacement), sql)
      // SQLite quotes a table's name in its stored SQL once the table has been renamed.
      .replace(new RegExp(`^CREATE TABLE "?${table}"?(?=[\\s(])`), `CREATE TABLE ${table}_spot`);
    db.exec("SAVEPOINT spot_checks");
    try {
      db.exec(rebuilt);
      db.exec(`INSERT INTO ${table}_spot SELECT * FROM ${table}`);
      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${table}_spot RENAME TO ${table}`);
      db.exec("RELEASE spot_checks");
    } catch (error) {
      db.exec("ROLLBACK TO spot_checks");
      db.exec("RELEASE spot_checks");
      throw error;
    }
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
