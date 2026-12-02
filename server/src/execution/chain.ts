// Solana reads (read-only RPC) and compiling a member's transaction. Nothing here signs or sends.
import { setTimeout as delay } from "node:timers/promises";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash as toBlockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createSolanaRpc,
  createTransactionMessage,
  getBase58Decoder,
  getBase64Decoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signature as toSignature,
  type Address,
  type Base64EncodedWireTransaction,
  type Instruction,
} from "@solana/kit";

/** How a sent transaction ended up. "failed" landed with an error, which reverts it. */
export type Landing = "landed" | "failed" | "expired" | "unknown";

export interface Chain {
  lamports(owner: string): Promise<bigint>;
  /** A token account's balance in base units, or null when the account doesn't exist. */
  tokenBalance(account: string): Promise<bigint | null>;
  /** Each account's data, or null when it doesn't exist. */
  accounts(addresses: readonly string[]): Promise<(Uint8Array | null)[]>;
  latestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  blockHeight(): Promise<bigint>;
  /** "landed" (confirmed, no error), "failed" (landed with an error) or "none" (no status yet). */
  signatureStatus(signature: string): Promise<"landed" | "failed" | "none">;
  /** Signatures of transactions that mention `account`, newest first. */
  signaturesFor(account: string): Promise<string[]>;
  /** Compute units a simulation used, or null when it couldn't run (a wallet with no SOL, say). */
  simulateUnits(transactionBase64: string): Promise<number | null>;
  /** The addresses in an address lookup table. */
  lookupTable(table: string): Promise<string[]>;
}

/** Instructions as venues return them over HTTP. */
export interface ApiInstruction {
  programId: string;
  accounts?: readonly { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  keys?: readonly { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  /** Base64 (Jupiter) or bytes (Phoenix). */
  data: string | readonly number[];
}

export function toInstruction(ix: ApiInstruction): Instruction {
  const metas = ix.accounts ?? ix.keys ?? [];
  return {
    programAddress: address(ix.programId),
    accounts: metas.map(({ pubkey, isSigner, isWritable }) => ({
      address: address(pubkey),
      role: isSigner
        ? isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER
        : isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
    })),
    data: typeof ix.data === "string" ? Uint8Array.from(Buffer.from(ix.data, "base64")) : Uint8Array.from(ix.data),
  };
}

/** ComputeBudget SetComputeUnitLimit and SetComputeUnitPrice. */
export function computeBudget(units: number, microLamports: bigint): Instruction[] {
  const limit = new Uint8Array(5);
  limit[0] = 2;
  new DataView(limit.buffer).setUint32(1, units, true);
  const price = new Uint8Array(9);
  price[0] = 3;
  new DataView(price.buffer).setBigUint64(1, microLamports, true);
  const program = address("ComputeBudget111111111111111111111111111111");
  return [{ programAddress: program, data: limit }, { programAddress: program, data: price }];
}

/**
 * An unsigned v0 transaction, base64, with the member as fee payer. Lookup tables shorten it, but
 * every address in `keepStatic` (the mints and accounts the guard checks) stays in the message.
 */
export function compile(options: {
  feePayer: string;
  instructions: readonly Instruction[];
  blockhash: string;
  lastValidBlockHeight: bigint;
  lookupTables?: Readonly<Record<string, readonly string[]>>;
  keepStatic?: readonly string[];
  legacy?: boolean;
}): string {
  const { feePayer, instructions, lookupTables = {}, keepStatic = [] } = options;
  const lifetime = { blockhash: toBlockhash(options.blockhash), lastValidBlockHeight: options.lastValidBlockHeight };
  const base = pipe(
    createTransactionMessage({ version: options.legacy ? "legacy" : 0 }),
    (m) => setTransactionMessageFeePayer(address(feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const keep = new Set([feePayer, ...keepStatic]);
  const tables = Object.fromEntries(Object.entries(lookupTables)
    .map(([table, entries]) => [address(table), entries.filter((entry) => !keep.has(entry)).map((entry) => address(entry))]));
  const message = options.legacy || Object.keys(tables).length === 0
    ? base
    : compressTransactionMessageUsingAddressLookupTables(base as Parameters<typeof compressTransactionMessageUsingAddressLookupTables>[0], tables as Record<Address, Address[]>);
  return getBase64Decoder().decode(getTransactionEncoder().encode(compileTransaction(message as typeof base)));
}

/** Watches a signature until it lands, fails, its blockhash expires, or the time runs out. */
export async function awaitLanding(chain: Chain, signature: string, options: {
  lastValidBlockHeight?: bigint;
  timeoutMs: number;
  pollMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
}): Promise<Landing> {
  const { now = Date.now, sleep = (ms) => delay(ms) } = options;
  const until = now() + options.timeoutMs;
  for (;;) {
    const status = await chain.signatureStatus(signature).catch(() => "none" as const);
    if (status !== "none") return status;
    if (options.lastValidBlockHeight !== undefined) {
      const height = await chain.blockHeight().catch(() => undefined);
      // Recheck after reading the height, so a landing in between isn't read as expiry.
      if (height !== undefined && height > options.lastValidBlockHeight) {
        const last = await chain.signatureStatus(signature).catch(() => "none" as const);
        return last === "none" ? "expired" : last;
      }
    }
    if (now() >= until) return "unknown";
    await sleep(options.pollMs);
  }
}

const LOOKUP_TABLE_HEADER = 56;

export function createChain(rpcUrl: string): Chain {
  const rpc = createSolanaRpc(rpcUrl);
  const base58 = getBase58Decoder();
  const commitment = "confirmed" as const;
  return {
    async lamports(owner) {
      return (await rpc.getBalance(address(owner), { commitment }).send()).value;
    },
    async tokenBalance(account) {
      const info = await rpc.getAccountInfo(address(account), { commitment, encoding: "base64" }).send();
      if (!info.value) return null;
      return BigInt((await rpc.getTokenAccountBalance(address(account), { commitment }).send()).value.amount);
    },
    async accounts(addresses) {
      const found: (Uint8Array | null)[] = [];
      for (let i = 0; i < addresses.length; i += 100) {
        const chunk = addresses.slice(i, i + 100).map((a) => address(a));
        const { value } = await rpc.getMultipleAccounts(chunk, { commitment, encoding: "base64" }).send();
        for (const account of value) found.push(account ? Uint8Array.from(Buffer.from(account.data[0], "base64")) : null);
      }
      return found;
    },
    async latestBlockhash() {
      const { value } = await rpc.getLatestBlockhash({ commitment }).send();
      return { blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight };
    },
    async blockHeight() {
      return rpc.getBlockHeight({ commitment }).send();
    },
    async signatureStatus(signature) {
      const { value } = await rpc.getSignatureStatuses([toSignature(signature)], { searchTransactionHistory: true }).send();
      const status = value[0];
      if (!status || status.confirmationStatus === "processed" || status.confirmationStatus === null) return "none";
      return status.err === null ? "landed" : "failed";
    },
    async signaturesFor(account) {
      const rows = await rpc.getSignaturesForAddress(address(account), { commitment, limit: 20 }).send();
      return rows.map((row) => row.signature);
    },
    async simulateUnits(transactionBase64) {
      try {
        const { value } = await rpc.simulateTransaction(transactionBase64 as Base64EncodedWireTransaction, {
          encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment,
        }).send();
        return value.err === null && value.unitsConsumed !== undefined ? Number(value.unitsConsumed) : null;
      } catch {
        return null;
      }
    },
    async lookupTable(table) {
      const [data] = await this.accounts([table]);
      if (!data || data.length < LOOKUP_TABLE_HEADER || (data.length - LOOKUP_TABLE_HEADER) % 32 !== 0) {
        throw new Error("Not an address lookup table");
      }
      const entries: string[] = [];
      for (let offset = LOOKUP_TABLE_HEADER; offset < data.length; offset += 32) entries.push(base58.decode(data.subarray(offset, offset + 32)));
      return entries;
    },
  };
}
