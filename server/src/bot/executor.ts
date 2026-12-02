// Where a confirmed call or share payment is carried out. The execution package replaces the paper
// executor with real orders and transfers behind this interface.
import type { DatabaseSync } from "node:sqlite";

export type ExecutorOutcome = (
  | { kind: "done" }
  | { kind: "insufficient_funds" }
  | { kind: "below_minimum"; minimumMicros: bigint }
  | { kind: "failed" }
  /** May have moved money. Never retried. */
  | { kind: "ambiguous" }
) & {
  /**
   * What Bluff says about it, one message each, in place of the outcome's usual line (after the 👀
   * for "done"): the gas swap, or which legs of a partial basket went in.
   */
  lines?: readonly string[];
};

export interface BasketCall {
  groupId: string;
  offerId: string;
  handle: string;
  amountMicros: bigint;
  /** The member's recorded confirmation (WalletStorage.recordConfirmation) that covers this amount. */
  confirmationId: number;
  /**
   * True when the process stopped after this call was confirmed and before its outcome was recorded,
   * so this confirmation may already have been acted on. A live executor must reconcile first: look up
   * what it already did under `confirmationId` (its reservation, any signature) and report that, and
   * only act if nothing was started.
   */
  resumed: boolean;
}

export interface SharePayment {
  groupId: string;
  reference: string;
  revision: number;
  handle: string;
  amountMicros: bigint;
  confirmationId: number;
  /** As BasketCall's: a payment a stop interrupted, to be reconciled under `confirmationId` before acting. */
  resumed: boolean;
}

export interface Executor {
  /** Shown on every card and every reply about an executed call, the way recorded prices are labelled. */
  readonly label?: string;
  callBasket(call: BasketCall): Promise<ExecutorOutcome>;
  payShare(payment: SharePayment): Promise<ExecutorOutcome>;
}

export const paperLabel = "paper mode. no real money moves.";

/** Records each confirmed call or payment and says it went through. No money moves. */
export class PaperExecutor implements Executor {
  readonly label = paperLabel;
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS paper_executions (
        confirmation_id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('basket', 'share')),
        group_id TEXT NOT NULL, ref TEXT NOT NULL, handle TEXT NOT NULL, amount_micros INTEGER NOT NULL,
        at INTEGER NOT NULL
      ) STRICT;
    `);
  }

  // Records are keyed by confirmation, so a resumed call simply finishes.
  async callBasket({ groupId, offerId, handle, amountMicros, confirmationId }: BasketCall): Promise<ExecutorOutcome> {
    this.record(confirmationId, "basket", groupId, offerId, handle, amountMicros);
    return { kind: "done" };
  }

  async payShare({ groupId, reference, revision, handle, amountMicros, confirmationId }: SharePayment): Promise<ExecutorOutcome> {
    this.record(confirmationId, "share", groupId, `${reference}#${revision}`, handle, amountMicros);
    return { kind: "done" };
  }

  private record(confirmationId: number, kind: string, groupId: string, ref: string, handle: string, amount: bigint): void {
    this.db.prepare(`
      INSERT INTO paper_executions (confirmation_id, kind, group_id, ref, handle, amount_micros, at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(confirmationId, kind, groupId, ref, handle, amount, Date.now());
  }
}
