// Belief receipts: every belief gets a local commitment straight away, and, when receipts are live
// (BLUFF_LIVE=1 or BLUFF_RECEIPTS_LIVE=1) with an RPC URL and Bluff's receipt key, a Memo v2 stamp
// on Solana. Stamping never throws: a failure leaves the receipt local or failed, and is logged
// without key material.
import type { DatabaseSync } from "node:sqlite";
import type { KeyPairSigner } from "@solana/kit";
import type { Belief } from "../basket/types.ts";
import { canonicalPayload, commitmentHash, formatMemo, receiptSalt, type ReceiptForecastTerms } from "./hash.ts";
import { clusterOf, explorerUrl, loadReceiptSigner, stampMemoOnChain, verifyOnChainMemo, type MemoVerification } from "./memo.ts";
import { ReceiptStorage, type BeliefReceipt } from "./storage.ts";

export * from "./hash.ts";
export * from "./memo.ts";
export * from "./storage.ts";

export type ReceiptVerification =
  | { found: false }
  | {
    found: true;
    receipt: BeliefReceipt;
    /** The stored payload hashes to the stored commitment, and the memo is that commitment's. */
    commitment: boolean;
    onChain: MemoVerification | { ok: false; reason: "not_stamped" | "rpc_unavailable" };
  };

export interface ReceiptService {
  stamp(belief: Belief, forecast?: ReceiptForecastTerms): Promise<BeliefReceipt>;
  get(idOrHash: string): BeliefReceipt | undefined;
  verify(idOrHash: string): Promise<ReceiptVerification>;
  byGroup(groupId: string, limit?: number): BeliefReceipt[];
  storage: ReceiptStorage;
}

export function createReceiptService(options: {
  db: DatabaseSync;
  env?: NodeJS.ProcessEnv;
  rpcUrl?: string | null;
  logger: Pick<Console, "warn">;
  fetchImpl?: typeof fetch;
  /** Test seam; defaults to loading from env or data/keys/receipt.json. */
  loadSigner?: () => Promise<KeyPairSigner | null>;
  now?: () => number;
}): ReceiptService {
  const { db, env = process.env, rpcUrl = null, logger, fetchImpl, now = Date.now } = options;
  const storage = new ReceiptStorage(db);
  const live = env.FOCAL_LIVE === "1" || env.BLUFF_LIVE === "1" || env.FOCAL_RECEIPTS_LIVE === "1" || env.BLUFF_RECEIPTS_LIVE === "1";
  let signer: Promise<KeyPairSigner | null> | undefined;
  const receiptSigner = () => signer ??= (options.loadSigner ?? (() => loadReceiptSigner(env)))().catch((error: unknown) => {
    logger.warn(`Receipts stay local: ${error instanceof Error ? error.message : "the receipt key can't be loaded"}`);
    return null;
  });
  const inFlight = new Map<string, Promise<BeliefReceipt>>();

  async function stampOnChain(receipt: BeliefReceipt): Promise<BeliefReceipt> {
    if (!live || !rpcUrl || receipt.status === "stamped") return receipt;
    const key = await receiptSigner();
    if (!key) return receipt;
    try {
      const result = await stampMemoOnChain({ signer: key, rpcUrl, memo: receipt.memoText, fetchImpl });
      if (result.status === "stamped") {
        storage.markStamped(receipt.beliefId, {
          signature: result.signature, signerAddress: key.address, explorerUrl: explorerUrl(result.signature, clusterOf(rpcUrl)), at: now(),
        });
      } else {
        logger.warn(`Receipt ${receipt.commitmentHash.slice(0, 12)} wasn't stamped: ${result.reason}`);
        storage.markFailed(receipt.beliefId, { signature: result.signature, signerAddress: key.address });
      }
    } catch (error) {
      logger.warn(`Receipt ${receipt.commitmentHash.slice(0, 12)} wasn't stamped: ${error instanceof Error ? error.message : "unknown error"}`);
      storage.markFailed(receipt.beliefId, { signerAddress: key.address });
    }
    return storage.get(receipt.beliefId)!;
  }

  function stamp(belief: Belief, forecast?: ReceiptForecastTerms): Promise<BeliefReceipt> {
    const running = inFlight.get(belief.id);
    if (running) return running;
    const run = (async () => {
      const salt = receiptSalt();
      const payload = canonicalPayload(belief, salt, forecast);
      const hash = commitmentHash(payload);
      const receipt = storage.record({ belief, payload, salt, commitmentHash: hash, memoText: formatMemo(payload, hash), at: now() });
      return stampOnChain(receipt);
    })().finally(() => inFlight.delete(belief.id));
    inFlight.set(belief.id, run);
    return run;
  }

  async function verify(idOrHash: string): Promise<ReceiptVerification> {
    const receipt = storage.get(idOrHash);
    if (!receipt) return { found: false };
    const hash = commitmentHash(receipt.payload);
    const commitment = hash === receipt.commitmentHash && formatMemo(receipt.payload, hash) === receipt.memoText;
    if (receipt.status !== "stamped" || !receipt.signature) return { found: true, receipt, commitment, onChain: { ok: false, reason: "not_stamped" } };
    if (!rpcUrl) return { found: true, receipt, commitment, onChain: { ok: false, reason: "rpc_unavailable" } };
    try {
      const onChain = await verifyOnChainMemo({
        rpcUrl, signature: receipt.signature, expectedMemo: receipt.memoText, expectedSigner: receipt.signerAddress ?? undefined, fetchImpl,
      });
      return { found: true, receipt, commitment, onChain };
    } catch {
      return { found: true, receipt, commitment, onChain: { ok: false, reason: "rpc_unavailable" } };
    }
  }

  return {
    stamp,
    get: (idOrHash) => storage.get(idOrHash),
    verify,
    byGroup: (groupId, limit) => storage.byGroup(groupId, limit),
    storage,
  };
}
