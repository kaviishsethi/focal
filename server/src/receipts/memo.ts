// Stamping and reading belief receipts on Solana with SPL Memo v2. Bluff's receipt key pays the fee
// and signs the memo, and nothing else: it never appears in a member's transaction or touches funds.
// RPC goes over plain JSON-RPC through `fetchImpl`, so tests can stand in for the network.
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash as toBlockhash,
  createKeyPairSignerFromBytes,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";

export const MEMO_V2_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
/** SPL Memo accepts more, but a receipt is a short commitment and stays well inside one transaction. */
const MAX_MEMO_BYTES = 256;

export const DEFAULT_RECEIPT_KEY_PATH = new URL("../../../data/keys/receipt.json", import.meta.url);

type Fetch = typeof fetch;

/** The key's 64 bytes (secret then public), as a JSON array or base64. Throws without echoing it. */
function keypairBytes(text: string, source: string): Uint8Array {
  const trimmed = text.trim();
  let bytes: Uint8Array | undefined;
  try {
    if (trimmed.startsWith("[")) {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) bytes = Uint8Array.from(parsed as number[]);
    } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
      bytes = Uint8Array.from(Buffer.from(trimmed, "base64"));
    }
  } catch {
    bytes = undefined;
  }
  if (!bytes || bytes.length !== 64) throw new Error(`${source} is not a 64-byte Solana keypair`);
  return bytes;
}

/**
 * Bluff's receipt signer from BLUFF_RECEIPT_KEYPAIR, else `keyPath`, or null when neither is set.
 * A key that is set but malformed throws (with no key material in the message).
 */
export async function loadReceiptSigner(env: NodeJS.ProcessEnv = process.env, keyPath: string | URL = DEFAULT_RECEIPT_KEY_PATH): Promise<KeyPairSigner | null> {
  const fromEnv = (env.FOCAL_RECEIPT_KEYPAIR ?? env.BLUFF_RECEIPT_KEYPAIR)?.trim();
  if (fromEnv) return createKeyPairSignerFromBytes(keypairBytes(fromEnv, env.FOCAL_RECEIPT_KEYPAIR ? "FOCAL_RECEIPT_KEYPAIR" : "BLUFF_RECEIPT_KEYPAIR"));
  let text: string;
  try {
    text = readFileSync(keyPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("focal's receipt key file can't be read");
  }
  return createKeyPairSignerFromBytes(keypairBytes(text, "focal's receipt key file"));
}

export function memoInstruction(signer: KeyPairSigner, memo: string): Instruction {
  const data = new TextEncoder().encode(memo);
  if (data.length === 0 || data.length > MAX_MEMO_BYTES) throw new Error(`A receipt memo must be 1 to ${MAX_MEMO_BYTES} bytes`);
  return {
    programAddress: address(MEMO_V2_PROGRAM),
    accounts: [{ address: signer.address, role: AccountRole.READONLY_SIGNER }],
    data,
  };
}

/** A signed memo transaction with the receipt signer as fee payer, base64 wire format. */
export async function buildMemoTransaction(options: {
  signer: KeyPairSigner;
  memo: string;
  blockhash: string;
  lastValidBlockHeight: bigint;
}): Promise<{ wire: string; signature: string }> {
  const { signer, memo } = options;
  const lifetime = { blockhash: toBlockhash(options.blockhash), lastValidBlockHeight: options.lastValidBlockHeight };
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions([memoInstruction(signer, memo)], m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  return { wire: getBase64EncodedWireTransaction(signed), signature: getSignatureFromTransaction(signed) };
}

let rpcId = 0;
async function rpcCall<T>(fetchImpl: Fetch, rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const response = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Solana RPC ${method} answered HTTP ${response.status}`);
  const body = await response.json() as { result?: T; error?: { code: number; message: string } };
  if (body.error) throw new Error(`Solana RPC ${method} failed: ${body.error.message}`);
  if (!("result" in body)) throw new Error(`Solana RPC ${method} gave no result`);
  return body.result as T;
}

export type StampResult =
  | { status: "stamped"; signature: string }
  /** Sent but not seen landing in time, or landed with an error. The signature can be checked again later. */
  | { status: "failed"; signature: string | null; reason: string };

/**
 * Sends the memo and watches it until confirmed, failed, or `timeoutMs` passes. Throws only for
 * errors before a signature exists (no blockhash, a rejected send); after that it reports.
 */
export async function stampMemoOnChain(options: {
  signer: KeyPairSigner;
  rpcUrl: string;
  memo: string;
  fetchImpl?: Fetch;
  timeoutMs?: number;
  pollMs?: number;
}): Promise<StampResult> {
  const { signer, rpcUrl, memo, fetchImpl = fetch, timeoutMs = 45_000, pollMs = 1_500 } = options;
  const { value } = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
    fetchImpl, rpcUrl, "getLatestBlockhash", [{ commitment: "confirmed" }],
  );
  const { wire, signature } = await buildMemoTransaction({
    signer, memo, blockhash: value.blockhash, lastValidBlockHeight: BigInt(value.lastValidBlockHeight),
  });
  await rpcCall<string>(fetchImpl, rpcUrl, "sendTransaction", [wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 5 }]);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await delay(pollMs);
    const statuses = await rpcCall<{ value: ({ err: unknown; confirmationStatus: string | null } | null)[] }>(
      fetchImpl, rpcUrl, "getSignatureStatuses", [[signature]],
    ).catch(() => null);
    const status = statuses?.value[0];
    if (!status) continue;
    if (status.err != null) return { status: "failed", signature, reason: "landed with an error" };
    if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") return { status: "stamped", signature };
  }
  return { status: "failed", signature, reason: "not confirmed in time" };
}

export type MemoVerification =
  | { ok: true; slot: number; blockTime: number | null; signers: string[] }
  | { ok: false; reason: "not_found" | "failed" | "memo_mismatch" | "signer_mismatch" };

interface ParsedTransaction {
  slot: number;
  blockTime: number | null;
  meta: { err: unknown } | null;
  transaction: {
    message: {
      accountKeys: { pubkey: string; signer: boolean }[];
      instructions: { programId: string; parsed?: unknown }[];
    };
  };
}

/**
 * Whether `signature` landed without error carrying exactly `expectedMemo` through Memo v2 and,
 * when `expectedSigner` is given, signed by it (anyone can post the same text; only Bluff's key
 * makes it a Bluff receipt). Throws when the RPC can't answer.
 */
export async function verifyOnChainMemo(options: {
  rpcUrl: string;
  signature: string;
  expectedMemo: string;
  expectedSigner?: string;
  fetchImpl?: Fetch;
}): Promise<MemoVerification> {
  const { rpcUrl, signature, expectedMemo, expectedSigner, fetchImpl = fetch } = options;
  const found = await rpcCall<ParsedTransaction | null>(fetchImpl, rpcUrl, "getTransaction", [
    signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
  ]);
  if (!found) return { ok: false, reason: "not_found" };
  if (found.meta?.err != null) return { ok: false, reason: "failed" };
  const { message } = found.transaction;
  if (!message.instructions.some((ix) => ix.programId === MEMO_V2_PROGRAM && ix.parsed === expectedMemo)) return { ok: false, reason: "memo_mismatch" };
  const signers = message.accountKeys.filter((key) => key.signer).map((key) => key.pubkey);
  if (expectedSigner && !signers.includes(expectedSigner)) return { ok: false, reason: "signer_mismatch" };
  return { ok: true, slot: found.slot, blockTime: found.blockTime, signers };
}

export type Cluster = "mainnet-beta" | "devnet";

export const clusterOf = (rpcUrl: string): Cluster => (/devnet/i.test(rpcUrl) ? "devnet" : "mainnet-beta");

export function explorerUrl(signature: string, cluster: Cluster = "mainnet-beta"): string {
  const base = `https://explorer.solana.com/tx/${encodeURIComponent(signature)}`;
  return cluster === "devnet" ? `${base}?cluster=devnet` : base;
}
