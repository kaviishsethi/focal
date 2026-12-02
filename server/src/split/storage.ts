import type { DatabaseSync } from "node:sqlite";
import { splitConfig } from "./config.ts";
import type { PaymentRequest } from "./pay.ts";

export type StoredRequest = Omit<PaymentRequest, "url"> & { mint: string; createdAt: number; voidedAt: number | null };

// A write for a revision no newer than the one already stored. The caller drops it; the current requests stand.
export class StaleRevision extends Error {}

// Keeps every reference ever issued, so a later step can match a payment on-chain even to a request a re-split voided.
export class SplitStorage {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS split_revisions (splitId TEXT PRIMARY KEY, revision INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS payment_requests (
        reference TEXT PRIMARY KEY, splitId TEXT NOT NULL, revision INTEGER NOT NULL, groupId TEXT NOT NULL,
        memberId TEXT NOT NULL, recipient TEXT NOT NULL, mint TEXT NOT NULL, amount TEXT NOT NULL,
        createdAt INTEGER NOT NULL, voidedAt INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS payment_requests_split ON payment_requests (splitId);
    `);
  }

  // Replaces the split's open requests with those of a newer revision. The revision check and the replacement are one
  // transaction (compare-and-set), so a delayed write from an older revision can never void the current requests.
  // Earlier requests are voided, not deleted, and a voided request never comes back.
  replaceRequests(splitId: string, revision: number, requests: readonly PaymentRequest[], now: number): void {
    if (requests.some((request) => request.splitId !== splitId)) throw new Error("Request belongs to another split");
    if (requests.some((request) => request.revision !== revision)) throw new Error("Request belongs to another revision");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stored = this.db.prepare("SELECT revision FROM split_revisions WHERE splitId = ?").get(splitId);
      if (stored && Number(stored.revision) >= revision) throw new StaleRevision("A newer revision is already stored");
      this.db.prepare(`
        INSERT INTO split_revisions (splitId, revision) VALUES (?, ?)
        ON CONFLICT (splitId) DO UPDATE SET revision = excluded.revision
      `).run(splitId, revision);
      this.db.prepare("UPDATE payment_requests SET voidedAt = ? WHERE splitId = ? AND voidedAt IS NULL").run(now, splitId);
      const insert = this.db.prepare(`
        INSERT INTO payment_requests (reference, splitId, revision, groupId, memberId, recipient, mint, amount, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const request of requests) {
        insert.run(request.reference, request.splitId, request.revision, request.groupId, request.memberId,
          request.recipient, splitConfig.usdcMint, String(request.amount), now);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  openRequests(splitId: string): StoredRequest[] {
    return this.rows("SELECT * FROM payment_requests WHERE splitId = ? AND voidedAt IS NULL ORDER BY rowid", splitId);
  }

  request(reference: string): StoredRequest | undefined {
    return this.rows("SELECT * FROM payment_requests WHERE reference = ?", reference)[0];
  }

  private rows(sql: string, key: string): StoredRequest[] {
    return this.db.prepare(sql).all(key).map((row) => ({
      reference: String(row.reference),
      splitId: String(row.splitId),
      revision: Number(row.revision),
      groupId: String(row.groupId),
      memberId: String(row.memberId),
      recipient: String(row.recipient),
      mint: String(row.mint),
      amount: BigInt(String(row.amount)),
      createdAt: Number(row.createdAt),
      voidedAt: row.voidedAt === null ? null : Number(row.voidedAt),
    }));
  }
}
