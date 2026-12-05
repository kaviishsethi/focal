// Belief receipts as Bluff keeps them: the belief's fields, its canonical payload and commitment,
// the memo, and whether it's on-chain yet. "local": committed here only; "stamped": confirmed
// on-chain; "failed": a stamp was tried and didn't confirm (a signature, when there is one, stays
// so it can be checked again). No key is ever stored. A v2 receipt's salt is kept beside its payload
// (never inside it), so Bluff can re-derive the payload's group and member hashes and nobody reading
// the payload can.
import type { DatabaseSync } from "node:sqlite";
import type { Belief } from "../basket/types.ts";
import type { BeliefReceiptPayload } from "./hash.ts";

export type ReceiptStatus = "stamped" | "local" | "failed";

export interface BeliefReceipt {
  beliefId: string;
  groupId: string;
  memberId: string;
  quote: string;
  kind: "price" | "event";
  subject: string | null;
  direction: string | null;
  claim: string | null;
  stance: string | null;
  horizon: string;
  confidence: string;
  beliefAt: number;
  payload: BeliefReceiptPayload;
  payloadJson: string;
  /** The salt behind a v2 payload's hashes; null for a v1 receipt. Never public. */
  salt: string | null;
  commitmentHash: string;
  memoText: string;
  status: ReceiptStatus;
  signature: string | null;
  signerAddress: string | null;
  explorerUrl: string | null;
  createdAt: number;
  stampedAt: number | null;
}

const text = (value: unknown) => (value === null || value === undefined ? null : String(value));

const toReceipt = (row: Record<string, unknown>): BeliefReceipt => ({
  beliefId: String(row.belief_id),
  groupId: String(row.group_id),
  memberId: String(row.member_id),
  quote: String(row.quote),
  kind: row.kind as BeliefReceipt["kind"],
  subject: text(row.subject),
  direction: text(row.direction),
  claim: text(row.claim),
  stance: text(row.stance),
  horizon: String(row.horizon),
  confidence: String(row.confidence),
  beliefAt: Number(row.belief_at),
  payload: JSON.parse(String(row.payload_json)) as BeliefReceiptPayload,
  payloadJson: String(row.payload_json),
  salt: text(row.salt),
  commitmentHash: String(row.commitment_hash),
  memoText: String(row.memo_text),
  status: row.status as ReceiptStatus,
  signature: text(row.signature),
  signerAddress: text(row.signer_address),
  explorerUrl: text(row.explorer_url),
  createdAt: Number(row.created_at),
  stampedAt: row.stamped_at === null ? null : Number(row.stamped_at),
});

const MIN_HASH_PREFIX = 12;

export class ReceiptStorage {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS belief_receipts (
        belief_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        quote TEXT NOT NULL,
        kind TEXT NOT NULL,
        subject TEXT,
        direction TEXT,
        claim TEXT,
        stance TEXT,
        horizon TEXT NOT NULL,
        confidence TEXT NOT NULL,
        belief_at INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        commitment_hash TEXT NOT NULL,
        memo_text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('stamped', 'local', 'failed')),
        signature TEXT,
        signer_address TEXT,
        explorer_url TEXT,
        created_at INTEGER NOT NULL,
        stamped_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS belief_receipts_group ON belief_receipts (group_id, created_at);
      CREATE INDEX IF NOT EXISTS belief_receipts_group_member ON belief_receipts (group_id, member_id, created_at);
      CREATE INDEX IF NOT EXISTS belief_receipts_commitment ON belief_receipts (commitment_hash);
    `);
    // Receipts from before v2 have no salt: the column arrives empty for them.
    const columns = db.prepare("PRAGMA table_info(belief_receipts)").all().map((column) => String(column.name));
    if (!columns.includes("salt")) db.exec("ALTER TABLE belief_receipts ADD COLUMN salt TEXT");
  }

  /**
   * Records a belief's local commitment, once: a belief already recorded keeps its row (and any
   * stamp) and that row is returned.
   */
  record(input: {
    belief: Belief; payload: BeliefReceiptPayload; salt: string | null; commitmentHash: string; memoText: string; at: number;
  }): BeliefReceipt {
    const { belief, payload } = input;
    this.db.prepare(`
      INSERT INTO belief_receipts (
        belief_id, group_id, member_id, quote, kind, subject, direction, claim, stance, horizon, confidence,
        belief_at, payload_json, salt, commitment_hash, memo_text, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', ?)
      ON CONFLICT (belief_id) DO NOTHING
    `).run(
      belief.id, belief.groupId, belief.memberId, belief.quote, belief.kind,
      payload.subject, payload.direction, payload.claim, payload.stance, belief.horizon, belief.confidence,
      belief.at, JSON.stringify(payload), input.salt, input.commitmentHash, input.memoText, input.at,
    );
    return this.get(belief.id)!;
  }

  /** By belief ID, else by a commitment hash prefix of at least 12 hex characters that matches one receipt. */
  get(idOrHash: string): BeliefReceipt | undefined {
    const row = this.db.prepare("SELECT * FROM belief_receipts WHERE belief_id = ?").get(idOrHash);
    if (row) return toReceipt(row);
    const prefix = idOrHash.toLowerCase();
    if (prefix.length < MIN_HASH_PREFIX || prefix.length > 64 || !/^[0-9a-f]+$/.test(prefix)) return undefined;
    // A range on the index: every hex hash starting with `prefix` sorts before `prefix` + "g".
    const rows = this.db.prepare(
      "SELECT * FROM belief_receipts WHERE commitment_hash >= ? AND commitment_hash < ? LIMIT 2",
    ).all(prefix, `${prefix}g`);
    return rows.length === 1 ? toReceipt(rows[0]!) : undefined;
  }

  byGroup(groupId: string, limit = 50): BeliefReceipt[] {
    return this.db.prepare("SELECT * FROM belief_receipts WHERE group_id = ? ORDER BY created_at DESC, belief_id LIMIT ?")
      .all(groupId, limit).map(toReceipt);
  }

  authorsInGroup(groupId: string): string[] {
    return this.db.prepare("SELECT DISTINCT member_id FROM belief_receipts WHERE group_id = ?")
      .all(groupId).map(({ member_id }) => String(member_id));
  }

  byGroupAuthor(groupId: string, memberId: string, limit = 50): BeliefReceipt[] {
    return this.db.prepare(
      "SELECT * FROM belief_receipts WHERE group_id = ? AND member_id = ? ORDER BY created_at DESC, belief_id LIMIT ?",
    ).all(groupId, memberId, limit).map(toReceipt);
  }

  byMember(memberId: string, limit = 50): BeliefReceipt[] {
    return this.db.prepare("SELECT * FROM belief_receipts WHERE member_id = ? ORDER BY created_at DESC, belief_id LIMIT ?")
      .all(memberId, limit).map(toReceipt);
  }

  markStamped(beliefId: string, stamp: { signature: string; signerAddress: string; explorerUrl: string; at: number }): void {
    this.db.prepare(`
      UPDATE belief_receipts SET status = 'stamped', signature = ?, signer_address = ?, explorer_url = ?, stamped_at = ?
      WHERE belief_id = ?
    `).run(stamp.signature, stamp.signerAddress, stamp.explorerUrl, stamp.at, beliefId);
  }

  /** Never demotes a stamped receipt. */
  markFailed(beliefId: string, attempt: { signature?: string | null; signerAddress?: string | null } = {}): void {
    this.db.prepare(`
      UPDATE belief_receipts SET status = 'failed', signature = ?, signer_address = ?
      WHERE belief_id = ? AND status != 'stamped'
    `).run(attempt.signature ?? null, attempt.signerAddress ?? null, beliefId);
  }
}
