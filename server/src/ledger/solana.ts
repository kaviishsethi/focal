import { createHash } from "node:crypto";
import {
  AccountRole,
  address,
  createSolanaRpc,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  signature,
  verifySignature,
  type Base64EncodedWireTransaction,
  type Instruction,
  type TransactionMessageBytes,
  type TransactionMessageBytesBase64,
} from "@solana/kit";
import { compile, type Chain } from "../execution/chain.ts";
import { canonicalJson } from "../receipts/hash.ts";
import { MEMO_V2_PROGRAM, type Cluster } from "../receipts/memo.ts";
import { ASSOCIATED_TOKEN_PROGRAM, PAYMENT_MEMO_PREFIX, SYSTEM_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../wallets/policy.ts";
import { associatedTokenAccount } from "../wallets/sign.ts";

const devnetUsdcMint = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const maxTransactionBytes = 1232;
const maxU64 = 18_446_744_073_709_551_615n;
export const USDC_MICROS_PER_CENT = 10_000n;
export { PAYMENT_MEMO_PREFIX };
const legacyPaymentMemoPrefix = "bluff:pay:v1:";
const decoder = getTransactionDecoder();
const encoder = getTransactionEncoder();
const messageDecoder = getCompiledTransactionMessageDecoder();
const hashMessage = (bytes: TransactionMessageBytes) => createHash("sha256").update(Uint8Array.from(bytes)).digest("hex");

export interface UsdcPayment {
  id: string;
  cluster: Cluster;
  payerAddress: string;
  payeeAddress: string;
  amountCents: bigint;
}

const mintFor = (cluster: Cluster) => cluster === "devnet" ? devnetUsdcMint : USDC_MINT;

export function paymentCommitment(payment: UsdcPayment): string {
  const { id, cluster, payerAddress, payeeAddress, amountCents } = payment;
  const payload = { id, cluster, payerAddress, payeeAddress, mint: mintFor(cluster), amountMicros: String(amountCents * USDC_MICROS_PER_CENT) };
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export function paymentTokenAccount(owner: string, cluster: Cluster): Promise<string> {
  return associatedTokenAccount(owner, mintFor(cluster));
}

export function getPaymentMemoPrefix(data: ArrayLike<number> | undefined, commitment: string) {
  const memo = Buffer.from(data ?? []);
  return ([PAYMENT_MEMO_PREFIX, legacyPaymentMemoPrefix] as const)
    .find((prefix) => memo.equals(Buffer.from(prefix + commitment)));
}

type PaymentLifetime = { blockhash: string; lastValidBlockHeight: bigint };

export function buildUsdcTransaction(payment: UsdcPayment, lifetime: PaymentLifetime, needsRecipientAta: boolean) {
  return buildPaymentTransaction(payment, lifetime, needsRecipientAta, PAYMENT_MEMO_PREFIX);
}

async function buildPaymentTransaction(
  payment: UsdcPayment, lifetime: PaymentLifetime, needsRecipientAta: boolean,
  memoPrefix: typeof PAYMENT_MEMO_PREFIX | typeof legacyPaymentMemoPrefix,
) {
  const payer = address(payment.payerAddress);
  const payee = address(payment.payeeAddress);
  const amount = payment.amountCents * USDC_MICROS_PER_CENT;
  if (payer === payee || amount <= 0n || amount > maxU64) throw new Error("Invalid USDC payment");
  const mint = address(mintFor(payment.cluster));
  const [source, destination] = (await Promise.all([
    paymentTokenAccount(payer, payment.cluster),
    paymentTokenAccount(payee, payment.cluster),
  ])).map(address);
  const commitment = paymentCommitment(payment);
  const tokenProgram = address(TOKEN_PROGRAM);
  const transferData = new Uint8Array(10);
  transferData[0] = 12; // SPL Token TransferChecked
  new DataView(transferData.buffer).setBigUint64(1, amount, true);
  transferData[9] = 6; // USDC decimals

  const instructions: Instruction[] = [];
  if (needsRecipientAta) {
    instructions.push({
      programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
      accounts: [
        { address: payer, role: AccountRole.WRITABLE_SIGNER },
        { address: destination!, role: AccountRole.WRITABLE },
        { address: payee, role: AccountRole.READONLY },
        { address: mint, role: AccountRole.READONLY },
        { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
        { address: tokenProgram, role: AccountRole.READONLY },
      ],
      data: Uint8Array.of(1), // CreateIdempotent
    });
  }
  instructions.push({
    programAddress: tokenProgram,
    accounts: [
      { address: source!, role: AccountRole.WRITABLE },
      { address: mint, role: AccountRole.READONLY },
      { address: destination!, role: AccountRole.WRITABLE },
      { address: payer, role: AccountRole.READONLY_SIGNER },
    ],
    data: transferData,
  }, {
    programAddress: address(MEMO_V2_PROGRAM),
    accounts: [{ address: payer, role: AccountRole.READONLY_SIGNER }],
    data: new TextEncoder().encode(memoPrefix + commitment),
  });

  const unsignedTxBase64 = compile({ feePayer: payer, instructions, ...lifetime, legacy: true });
  const { messageBytes } = decoder.decode(Buffer.from(unsignedTxBase64, "base64"));
  return {
    commitment,
    unsignedTxBase64,
    messageHash: hashMessage(messageBytes),
    messageBase64: Buffer.from(Uint8Array.from(messageBytes)).toString("base64"),
  };
}

interface ExpectedPayment extends UsdcPayment {
  commitment: string;
  messageHash: string;
  lastValidBlockHeight: number;
  needsRecipientAta: boolean;
}

/** Accept only the canonical signed wire for the exact payment and message the server prepared. */
export async function verifySignedUsdcTransaction(wire: string, expected: ExpectedPayment): Promise<{ signature: string } | null> {
  try {
    if (wire.length > Math.ceil(maxTransactionBytes / 3) * 4) return null;
    const bytes = Buffer.from(wire, "base64");
    if (bytes.length > maxTransactionBytes || bytes.toString("base64") !== wire) return null;
    const transaction = decoder.decode(bytes);
    if (!bytes.equals(Uint8Array.from(encoder.encode(transaction)))) return null;
    if (hashMessage(transaction.messageBytes) !== expected.messageHash) return null;

    const payer = address(expected.payerAddress);
    const message = messageDecoder.decode(transaction.messageBytes);
    if (message.version !== "legacy" || message.header.numSignerAccounts !== 1
      || message.header.numReadonlySignerAccounts !== 0 || message.staticAccounts[0] !== payer) return null;
    const memoPrefix = getPaymentMemoPrefix(message.instructions.at(-1)?.data, expected.commitment);
    if (memoPrefix === undefined) return null;
    const rebuilt = await buildPaymentTransaction(expected, {
      blockhash: message.lifetimeToken,
      lastValidBlockHeight: BigInt(expected.lastValidBlockHeight),
    }, expected.needsRecipientAta, memoPrefix);
    if (rebuilt.commitment !== expected.commitment || rebuilt.messageHash !== expected.messageHash) return null;

    const payerSignature = transaction.signatures[payer];
    if (!payerSignature || !await verifySignature(await getPublicKeyFromAddress(payer), payerSignature, transaction.messageBytes)) {
      return null;
    }
    return { signature: getSignatureFromTransaction(transaction) };
  } catch {
    return null;
  }
}

export interface FinalizedUsdcTransaction {
  wireTxBase64: string;
  meta: { err: unknown } | null;
}

export interface PaymentRpc extends Pick<Chain, "latestBlockhash" | "blockHeight" | "signatureStatus"> {
  accountExists(account: string): Promise<boolean>;
  feeForMessage(messageBase64: string): Promise<number | null>;
  sendTransaction(wireTxBase64: string): Promise<string>;
  getFinalizedTransaction(signature: string): Promise<FinalizedUsdcTransaction | null>;
}

export function createPaymentRpc(rpcUrl: string): PaymentRpc {
  const rpc = createSolanaRpc(rpcUrl);
  const timeout = () => ({ abortSignal: AbortSignal.timeout(15_000) });
  return {
    async latestBlockhash() {
      return (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send(timeout())).value;
    },
    blockHeight(commitment) {
      return rpc.getBlockHeight({ commitment }).send(timeout());
    },
    async signatureStatus(txSignature) {
      const { value: [status] } = await rpc.getSignatureStatuses([signature(txSignature)], { searchTransactionHistory: true })
        .send(timeout());
      if (!status) return { kind: "none" };
      const commitment = status.confirmationStatus ?? (status.confirmations === null ? "finalized" : "processed");
      return { kind: "seen", commitment, failed: status.err !== null };
    },
    async accountExists(account) {
      const { value } = await rpc.getAccountInfo(address(account), { commitment: "confirmed", encoding: "base64" })
        .send(timeout());
      return value !== null;
    },
    async feeForMessage(messageBase64) {
      const { value } = await rpc.getFeeForMessage(messageBase64 as TransactionMessageBytesBase64, { commitment: "confirmed" })
        .send(timeout());
      return value === null ? null : Number(value);
    },
    sendTransaction(wireTxBase64) {
      return rpc.sendTransaction(wireTxBase64 as Base64EncodedWireTransaction, {
        encoding: "base64", preflightCommitment: "confirmed", maxRetries: 5n,
      }).send(timeout());
    },
    async getFinalizedTransaction(txSignature) {
      const found = await rpc.getTransaction(signature(txSignature), {
        commitment: "finalized", encoding: "base64", maxSupportedTransactionVersion: 0,
      }).send(timeout());
      return found === null ? null : { wireTxBase64: found.transaction[0], meta: found.meta };
    },
  };
}
