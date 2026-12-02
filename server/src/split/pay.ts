import { generateKeyPairSync } from "node:crypto";
import { MICRO_PER_USD } from "../basket/config.ts";
import { splitConfig } from "./config.ts";
import type { Allocation, Split } from "./types.ts";

const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let text = "";
  for (; value > 0n; value /= 58n) text = alphabet[Number(value % 58n)] + text;
  for (const byte of bytes) {
    if (byte !== 0) break;
    text = `1${text}`;
  }
  return text;
}

export function fromBase58(text: string): Uint8Array | undefined {
  let value = 0n;
  for (const char of text) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return undefined;
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  for (; value > 0n; value /= 256n) bytes.unshift(Number(value % 256n));
  for (const char of text) {
    if (char !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

export function isPublicKey(text: string): boolean {
  return fromBase58(text)?.length === 32;
}

// A fresh ed25519 public key. Only the public half is kept: a reference is never signed with.
export function newReference(): string {
  const { x } = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
  if (!x) throw new Error("No ed25519 public key");
  return base58(Buffer.from(x, "base64url"));
}

// Micro-USD to the USDC decimal Solana Pay expects: 52300000n is "52.3", 10000n is "0.01".
export function usdcAmount(micro: bigint): string {
  if (micro <= 0n) throw new RangeError("A request needs a positive amount");
  const fraction = String(micro % MICRO_PER_USD).padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${micro / MICRO_PER_USD}.${fraction}` : String(micro / MICRO_PER_USD);
}

export interface PaymentRequest {
  splitId: string;
  groupId: string;
  memberId: string;
  recipient: string;
  amount: bigint;
  reference: string;
  url: string;
}

// One Solana Pay transfer request per member who owes, paid to the payer's wallet. The payer is never asked.
export function paymentRequests(split: Split, allocation: Allocation, payerWallet: string): PaymentRequest[] {
  if (allocation.unassigned !== 0n) throw new Error("The split still has unassigned items or seats");
  if (!isPublicKey(payerWallet)) throw new TypeError("The payer's wallet is not a Solana public key");
  return allocation.shares
    .filter((share) => share.memberId !== split.payerId && share.amount > 0n)
    .map((share) => {
      const reference = newReference();
      const query = [
        `amount=${usdcAmount(share.amount)}`,
        `spl-token=${splitConfig.usdcMint}`,
        `reference=${reference}`,
        `label=${encodeURIComponent(splitConfig.label)}`,
        `message=${encodeURIComponent("bill split")}`,
      ].join("&");
      return {
        splitId: split.id,
        groupId: split.groupId,
        memberId: share.memberId,
        recipient: payerWallet,
        amount: share.amount,
        reference,
        url: `solana:${payerWallet}?${query}`,
      };
    });
}
