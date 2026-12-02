// Solana reads (read-only RPC) and compiling a member's transaction. Nothing here signs or sends.
//
// What counts as proof:
//   - landed: a status at confirmed or finalized with no error.
//   - can't land: a status at finalized with an error, or the transaction's own blockhash past its
//     last valid height at finalized and, read after that, no status for it at all. An RPC error and a
//     "processed" status are never either.
import { setTimeout as delay } from "node:timers/promises";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash as toBlockhash,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase58Decoder,
  getBase58Encoder,
  getBase64Decoder,
  getTransactionEncoder,
  isSignerRole,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signature as toSignature,
  type AccountLookupMeta,
  type AccountMeta,
  type Address,
  type Base64EncodedWireTransaction,
  type Instruction,
} from "@solana/kit";

/** How a sent transaction ended up, as watched. "failed" landed with an error at finalized. */
export type Landing = "landed" | "failed" | "expired" | "unknown";

/** What the chain says about one signature. Reading it never fails quietly: an RPC error throws. */
export type SignatureStatus =
  | { kind: "none" }
  | { kind: "seen"; commitment: "processed" | "confirmed" | "finalized"; failed: boolean };

/** A transaction as it landed: its top-level instructions with every account resolved. */
export interface LandedTransaction {
  failed: boolean;
  instructions: { program: string; accounts: string[]; data: Uint8Array }[];
}

export interface Chain {
  lamports(owner: string): Promise<bigint>;
  /** A token account's balance in base units, or null when the account doesn't exist. */
  tokenBalance(account: string): Promise<bigint | null>;
  /** Each account's data, or null when it doesn't exist. */
  accounts(addresses: readonly string[]): Promise<(Uint8Array | null)[]>;
  /** A blockhash and its last valid height, from one response, so the two always belong together. */
  latestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  blockHeight(commitment: "confirmed" | "finalized"): Promise<bigint>;
  /** Searches the transaction history too. Throws when the RPC can't answer. */
  signatureStatus(signature: string): Promise<SignatureStatus>;
  /** Signatures of transactions that mention `account`, newest first. */
  signaturesFor(account: string): Promise<string[]>;
  /** The landed transaction at `commitment`, or null when the RPC has none. Throws when it can't answer. */
  transaction(signature: string, commitment: "confirmed" | "finalized"): Promise<LandedTransaction | null>;
  /** Compute units a simulation used, or null when it couldn't run (a wallet with no SOL, say). */
  simulateUnits(transactionBase64: string): Promise<number | null>;
  /** The addresses in an address lookup table. */
  lookupTable(table: string): Promise<string[]>;
}

export const isLanded = (status: SignatureStatus) => status.kind === "seen" && status.commitment !== "processed" && !status.failed;
const isFinalFailure = (status: SignatureStatus) => status.kind === "seen" && status.commitment === "finalized" && status.failed;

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
 * Each instruction's accounts with those found in a lookup table replaced by a reference to their
 * position in that table as given, so every index resolves to the address it stood for. Signers,
 * programs and `keep` (the fee payer and the accounts the guard reads) stay in the message.
 */
function lookupAccounts(instructions: readonly Instruction[], tables: Readonly<Record<string, readonly string[]>>, keep: ReadonlySet<string>): Instruction[] {
  const pinned = new Set([...keep, ...instructions.map((ix) => ix.programAddress as string)]);
  for (const ix of instructions) for (const account of ix.accounts ?? []) if (isSignerRole(account.role)) pinned.add(account.address);
  const found = new Map<string, { table: Address; index: number }>();
  for (const [table, entries] of Object.entries(tables)) {
    entries.forEach((entry, index) => {
      if (!found.has(entry)) found.set(entry, { table: address(table), index });
    });
  }
  return instructions.map((ix) => ix.accounts ? {
    ...ix,
    accounts: ix.accounts.map((account): AccountMeta | AccountLookupMeta => {
      const at = "lookupTableAddress" in account || pinned.has(account.address) ? undefined : found.get(account.address);
      return at ? { address: account.address, addressIndex: at.index, lookupTableAddress: at.table, role: account.role } : account;
    }),
  } : ix);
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
  const { feePayer, lookupTables = {}, keepStatic = [] } = options;
  const instructions = options.legacy || Object.keys(lookupTables).length === 0
    ? options.instructions
    : lookupAccounts(options.instructions, lookupTables, new Set([feePayer, ...keepStatic]));
  const lifetime = { blockhash: toBlockhash(options.blockhash), lastValidBlockHeight: options.lastValidBlockHeight };
  const message = pipe(
    createTransactionMessage({ version: options.legacy ? "legacy" : 0 }),
    (m) => setTransactionMessageFeePayer(address(feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  return getBase64Decoder().decode(getTransactionEncoder().encode(compileTransaction(message)));
}

/**
 * Proof that a signature can never land, or null without it: it landed with an error at finalized,
 * or `lastValidBlockHeight` (its own blockhash's) is behind the finalized height and, read after
 * that, there's no status for it at all. Throws when the RPC can't answer.
 */
export async function provenNotLanded(chain: Chain, signature: string, lastValidBlockHeight: bigint | undefined): Promise<"failed" | "expired" | null> {
  const status = await chain.signatureStatus(signature);
  if (isFinalFailure(status)) return "failed";
  if (status.kind === "seen" || lastValidBlockHeight === undefined) return null;
  if ((await chain.blockHeight("finalized")) <= lastValidBlockHeight) return null;
  // Read once more after the height, so a landing in between isn't taken for expiry.
  const last = await chain.signatureStatus(signature);
  if (isFinalFailure(last)) return "failed";
  return last.kind === "none" ? "expired" : null;
}

/**
 * Watches a signature until it lands, fails at finalized, its own blockhash expires (only when
 * `lastValidBlockHeight` is that blockhash's), or the time runs out. RPC errors only wait longer.
 */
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
    const status = await chain.signatureStatus(signature).catch(() => undefined);
    if (status && isLanded(status)) return "landed";
    const proof = await provenNotLanded(chain, signature, options.lastValidBlockHeight).catch(() => null);
    if (proof) return proof;
    if (now() >= until) return "unknown";
    await sleep(options.pollMs);
  }
}

const LOOKUP_TABLE_HEADER = 56;

export function createChain(rpcUrl: string): Chain {
  const rpc = createSolanaRpc(rpcUrl);
  const base58 = getBase58Decoder();
  const fromBase58 = getBase58Encoder();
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
    async blockHeight(at) {
      return rpc.getBlockHeight({ commitment: at }).send();
    },
    async signatureStatus(signature) {
      const { value } = await rpc.getSignatureStatuses([toSignature(signature)], { searchTransactionHistory: true }).send();
      const status = value[0];
      if (!status) return { kind: "none" };
      // A status read from the ledger's history has no confirmation level: it's rooted.
      const level = status.confirmationStatus ?? (status.confirmations === null ? "finalized" : "processed");
      return { kind: "seen", commitment: level, failed: status.err !== null };
    },
    async signaturesFor(account) {
      const rows = await rpc.getSignaturesForAddress(address(account), { commitment, limit: 20 }).send();
      return rows.map((row) => row.signature);
    },
    async transaction(signature, at) {
      const found = await rpc.getTransaction(toSignature(signature), { commitment: at, encoding: "json", maxSupportedTransactionVersion: 0 }).send();
      if (!found) return null;
      const { message } = found.transaction;
      const loaded = (found.meta as { loadedAddresses?: { writable: readonly string[]; readonly: readonly string[] } } | null)?.loadedAddresses;
      const keys: string[] = [...message.accountKeys, ...loaded?.writable ?? [], ...loaded?.readonly ?? []];
      return {
        failed: found.meta?.err != null,
        instructions: message.instructions.map((ix) => ({
          program: keys[ix.programIdIndex]!,
          accounts: ix.accounts.map((i) => keys[i]!),
          data: Uint8Array.from(fromBase58.encode(ix.data)),
        })),
      };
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
