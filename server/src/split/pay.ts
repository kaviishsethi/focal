import { generateKeyPairSync } from "node:crypto";
import { MICRO_PER_USD } from "../basket/config.ts";
import { splitConfig } from "./config.ts";
import { allocate, unresolved } from "./split.ts";
import type { Split } from "./types.ts";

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
  // The split's revision these requests were computed from. Storage only accepts a newer revision than it has.
  revision: number;
  groupId: string;
  memberId: string;
  // The member has a Bluff wallet, so Bluff moves their share once they confirm their line in the chat. Without one,
  // `url` is their way to pay.
  inChat: boolean;
  recipient: string;
  amount: bigint;
  reference: string;
  url: string;
}

const maxU64 = 2n ** 64n - 1n;

// One request per member who owes, paid to the payer's wallet. The payer is never asked. The shares are computed
// here from the split as it is now, never taken from the caller, and nothing is requested while any seat is open or
// any item unclaimed. `wallets` is Bluff's own record of members' wallets, by member id, with null for a member who has
// none; a member missing from it is an error, never read as "no wallet". The recipient is the payer's, never an
// address someone typed, and a member with no wallet gets the Solana Pay link instead of a confirmation in the chat.
// Requests open only through SplitStorage.openShares, after the payer confirmed.
export function paymentRequests(split: Split, wallets: ReadonlyMap<string, string | null>): PaymentRequest[] {
  const allocation = allocate(split);
  if (unresolved(split, allocation)) throw new Error("The split still has open seats or unclaimed items");
  const walletOf = (memberId: string) => {
    const found = wallets.get(memberId);
    if (found === undefined) throw new Error("A member of the split has no wallet lookup");
    return found;
  };
  const wallet = walletOf(split.payerId);
  if (wallet === null) throw new Error("The payer has no wallet on record");
  if (!isPublicKey(wallet)) throw new TypeError("The payer's wallet is not a Solana public key");
  // On-chain checks of who owns the recipient (a wallet, not a token account or program) come later.
  if (wallet === splitConfig.usdcMint || (splitConfig.programIds as readonly string[]).includes(wallet)) {
    throw new TypeError("The payer's wallet is a mint or program address");
  }
  return allocation.shares
    .filter((share) => share.memberId !== split.payerId && share.amount > 0n)
    .map((share) => {
      if (share.amount > maxU64) throw new RangeError("The amount does not fit in a token transfer");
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
        revision: split.revision,
        groupId: split.groupId,
        memberId: share.memberId,
        inChat: walletOf(share.memberId) !== null,
        recipient: wallet,
        amount: share.amount,
        reference,
        url: `solana:${wallet}?${query}`,
      };
    });
}
