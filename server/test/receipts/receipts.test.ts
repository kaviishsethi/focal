// Receipt v1/v2 byte semantics and v3 anchored grading terms (with no raw identity or message ID).
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { EventBelief } from "../../src/basket/types.ts";
import {
  canonicalJson, canonicalPayload, commitmentHash, createReceiptService, formatMemo, MEMO_V2_PROGRAM, verifyCommitment,
} from "../../src/receipts/index.ts";
import type { FrozenForecast } from "../../src/social/index.ts";

const at = Date.parse("2026-12-02T12:00:00Z");
const cutoffAt = Date.parse("2026-12-16T19:00:00Z");
const salt = "0123456789abcdef0123456789abcdef";

const belief: EventBelief = {
  kind: "event",
  id: "b-fed-1",
  groupId: "-1001234567890",
  memberId: "+15555550199",
  messageIds: ["4242"],
  quote: "fed cuts rates in december, lock it",
  claim: "the fed cuts rates in december",
  stance: "yes",
  topics: ["fed", "rate cut"],
  horizon: "weeks",
  confidence: "high",
  tell: null,
  at,
};

const forecast: FrozenForecast = {
  beliefId: belief.id,
  groupId: belief.groupId,
  memberId: belief.memberId,
  marketId: "jup-fed-dec",
  marketTitle: "Fed cuts rates in December",
  side: "yes",
  cutoffAt,
  ruleVersion: 1,
  lockedAt: at,
  messageId: "42429988",
  topicId: 774499,
};

describe("receipts v1/v2 compatibility and v3 anchored grading terms", () => {
  it("preserves v1 and v2 canonical payloads and formats new focal memos", () => {
    const v1 = canonicalPayload(belief, null);
    expect(v1.version).toBe(1);
    expect("forecast" in v1).toBe(false);
    expect(v1.memberHash).toBe(createHash("sha256").update(`focal:member:${belief.memberId}`).digest("hex").slice(0, 16));
    const v1Hash = commitmentHash(v1);
    expect(formatMemo(v1, v1Hash)).toBe(`focal:v1:${v1Hash}`);
    expect(verifyCommitment(belief, v1Hash, null)).toBe(true);

    const v2 = canonicalPayload(belief, salt);
    expect(v2.version).toBe(2);
    expect("forecast" in v2).toBe(false);
    expect(v2.memberHash).toBe(createHash("sha256").update(`focal:member:${salt}:${belief.memberId}`).digest("hex").slice(0, 16));
    const v2Hash = commitmentHash(v2);
    expect(formatMemo(v2, v2Hash)).toBe(`focal:v1:${v2Hash}`);
    expect(verifyCommitment(belief, v2Hash, salt)).toBe(true);
  });

  it("verifies the commitment and Solana stamp of a historical focal receipt", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const payload = canonicalPayload(belief, salt);
      const hash = commitmentHash(payload);
      const memoText = `focal:v1:${hash}`;
      const signerAddress = "receipt-signer";
      const service = createReceiptService({
        db, env: {}, logger: { warn: () => {} }, rpcUrl: "https://rpc.example",
        fetchImpl: async () => Response.json({
          jsonrpc: "2.0",
          result: {
            slot: 42, blockTime: 1, meta: { err: null },
            transaction: {
              message: {
                accountKeys: [{ pubkey: signerAddress, signer: true }],
                instructions: [{ programId: MEMO_V2_PROGRAM, parsed: memoText }],
              },
            },
          },
        }),
      });
      service.storage.record({ belief, payload, salt, commitmentHash: hash, memoText, at });
      service.storage.markStamped(belief.id, { signature: "historical-signature", signerAddress, explorerUrl: "", at });
      expect(await service.verify(belief.id)).toMatchObject({
        found: true, commitment: true, onChain: { ok: true, slot: 42, signers: [signerAddress] },
      });
    } finally {
      db.close();
    }
  });

  it("anchors only safe locked grading terms in v3 payloads with no raw identity or message ID", async () => {
    expect(() => canonicalPayload(belief, null, forecast)).toThrow();

    const db = new DatabaseSync(":memory:");
    const service = createReceiptService({ db, env: {}, logger: { warn: () => {} } });
    const receipt = await service.stamp(belief, forecast);

    expect(receipt.payload.version).toBe(3);
    expect(receipt.payload.forecast).toEqual({
      marketId: forecast.marketId,
      marketTitle: forecast.marketTitle,
      side: forecast.side,
      cutoffAt: forecast.cutoffAt,
      ruleVersion: 1,
      lockedAt: forecast.lockedAt,
    });

    expect(Object.keys(receipt.payload.forecast!).sort()).toEqual([
      "cutoffAt", "lockedAt", "marketId", "marketTitle", "ruleVersion", "side",
    ]);

    const json = canonicalJson(receipt.payload);
    // Salted hashes only, and never raw groupId, phone, messageId, topicId, or salt.
    for (const forbidden of [
      belief.groupId,
      belief.memberId,
      belief.memberId.slice(1),
      forecast.messageId,
      String(forecast.topicId),
      receipt.salt!,
      "topicId",
      "messageId",
      createHash("sha256").update(`focal:member:${belief.memberId}`).digest("hex").slice(0, 16),
    ]) {
      expect(json).not.toContain(forbidden);
    }

    expect(receipt.memoText).toBe(`focal:v1:${receipt.commitmentHash}`);
    expect(verifyCommitment(belief, receipt.commitmentHash, receipt.salt, forecast)).toBe(true);
    // Changing any anchored grading term breaks verification.
    expect(verifyCommitment(belief, receipt.commitmentHash, receipt.salt, { ...forecast, side: "no" })).toBe(false);
    expect(verifyCommitment(belief, receipt.commitmentHash, receipt.salt, { ...forecast, cutoffAt: cutoffAt + 1 })).toBe(false);
    expect(verifyCommitment(belief, receipt.commitmentHash, receipt.salt, { ...forecast, marketId: "jup-other" })).toBe(false);

    const verified = await service.verify(receipt.commitmentHash.slice(0, 12));
    expect(verified).toMatchObject({ found: true, commitment: true, receipt: { payload: { version: 3 } } });
  });

  it("never rewrites an existing v2 receipt when stamped again with a forecast", async () => {
    const db = new DatabaseSync(":memory:");
    const service = createReceiptService({ db, env: {}, logger: { warn: () => {} } });

    const first = await service.stamp(belief);
    expect(first.payload.version).toBe(2);

    const second = await service.stamp(belief, forecast);
    expect(second.payload.version).toBe(2);
    expect(second.commitmentHash).toBe(first.commitmentHash);
    expect(second.payloadJson).toBe(first.payloadJson);
    expect(second.salt).toBe(first.salt);
  });
});
