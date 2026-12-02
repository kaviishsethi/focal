// Signs a transaction from a member's wallet with Bluff's signer, against a pending reservation.
// The wallet is the reservation's member, never an argument. Before Privy sees the transaction,
// its top-level instructions are checked here:
//   - only the policy's programs, plus SPL Token TransferChecked of USDC with accounts in the
//     message itself (not from a lookup table); never Token-2022 or the System program
//   - USDC transfers total exactly a share's amount, or at most a basket reservation's
// Nothing is retried. Every failure settles the reservation: refused or rejected gives the amount
// back, ambiguous keeps it. No transaction body or key is ever logged.
import {
  getBase58Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { walletConfig } from "./config.ts";
import { PROGRAMS, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "./policy.ts";
import type { PrivySdk } from "./privy.ts";
import type { ConfirmationKind, Reservation, WalletStorage } from "./storage.ts";

export type SignErrorCode = "not_pending" | "policy_denied" | "rejected" | "ambiguous";

export class SignError extends Error {
  readonly code: SignErrorCode;

  constructor(code: SignErrorCode) {
    super(`Signing ${code}`);
    this.code = code;
  }
}

const TRANSFER_CHECKED = 12;
const USDC_DECIMALS = 6;
const allowed = new Set<string>(PROGRAMS);

/** Why a transaction can't be signed for this reservation, or null when it can. */
export function refusal(transaction: Uint8Array, kind: ConfirmationKind, amountMicros: bigint): string | null {
  let message: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]>;
  try {
    const { messageBytes } = getTransactionDecoder().decode(transaction);
    message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  } catch {
    return "undecodable";
  }
  if (message.version !== "legacy" && message.version !== 0) return "unsupported_version";
  const accounts = message.staticAccounts;
  let usdcMicros = 0n;
  for (const instruction of message.instructions) {
    const program = accounts[instruction.programAddressIndex];
    if (program === undefined) return "program_not_static";
    if (program === TOKEN_2022_PROGRAM) return "token_2022";
    if (program === TOKEN_PROGRAM) {
      const data = instruction.data ?? new Uint8Array();
      const indices = instruction.accountIndices ?? [];
      if (data.length !== 10 || data[0] !== TRANSFER_CHECKED || indices.length < 4) return "token_instruction";
      if (indices.some((i) => i >= accounts.length)) return "lookup_table_transfer";
      if (accounts[indices[1]!] !== USDC_MINT || data[9] !== USDC_DECIMALS) return "not_usdc";
      usdcMicros += new DataView(data.buffer, data.byteOffset + 1, 8).getBigUint64(0, true);
      continue;
    }
    if (!allowed.has(program)) return "program_not_allowed";
  }
  if (kind === "share" ? usdcMicros !== amountMicros : usdcMicros > amountMicros) return "over_amount";
  return null;
}

/** The fee payer's signature, which is the transaction's ID, once it has one. */
function transactionId(transactionBase64: string): string | undefined {
  try {
    const { signatures } = getTransactionDecoder().decode(getBase64Encoder().encode(transactionBase64));
    const first = Object.values(signatures)[0];
    return first ? getBase58Decoder().decode(first) : undefined;
  } catch {
    return undefined;
  }
}

/** 4xx means Privy refused the request before anything went out; anything else may have been sent. */
function outcomeOf(error: unknown, canBroadcast: boolean): Exclude<SignErrorCode, "not_pending"> {
  const status = (error as { status?: unknown })?.status;
  const refused = typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 409;
  if (refused) {
    const text = String((error as { message?: unknown }).message ?? "");
    return status === 403 || /polic/i.test(text) ? "policy_denied" : "rejected";
  }
  return canBroadcast ? "ambiguous" : "rejected";
}

export function createSigner(options: {
  storage: WalletStorage;
  privy: PrivySdk;
  authorizationKey: string;
  logger?: Pick<Console, "warn">;
}) {
  const { storage, privy, authorizationKey, logger = console } = options;

  function fail(reservationId: number, code: Exclude<SignErrorCode, "not_pending">, reason: string): never {
    storage.settle(reservationId, code === "ambiguous" ? "ambiguous" : "rejected");
    logger.warn("Bluff signing failed", { reservationId, code, reason });
    throw new SignError(code);
  }

  /** Checks everything that doesn't need Privy and returns the member's wallet ID. */
  function prepare(reservationId: number, transactionBase64: string): { walletId: string } {
    const spending = storage.spending(reservationId);
    if (spending?.reservation.state !== "pending") throw new SignError("not_pending");
    const { reservation, confirmation, member } = spending;
    if (!member || member.paused || member.signer !== "active") {
      fail(reservationId, "policy_denied", !member || member.paused ? "paused_or_unknown" : "signer_inactive");
    }
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(getBase64Encoder().encode(transactionBase64));
    } catch {
      fail(reservationId, "policy_denied", "undecodable");
    }
    const reason = refusal(bytes, confirmation.kind, reservation.amountMicros);
    if (reason) fail(reservationId, "policy_denied", reason);
    return { walletId: member.walletId };
  }

  const request = (reservationId: number, transaction: string) => ({
    caip2: walletConfig.caip2,
    transaction,
    // Privy drops a repeated request with the same key, so one reservation can't send twice.
    idempotency_key: `bluff-reservation-${reservationId}`,
    authorization_context: { authorization_private_keys: [authorizationKey] },
  });

  return {
    /** Signs and broadcasts through Privy. Resolves to the settled reservation with its signature. */
    async signAndSend(reservationId: number, transactionBase64: string, { sponsor }: { sponsor: boolean }): Promise<Reservation> {
      const { walletId } = prepare(reservationId, transactionBase64);
      let hash: string;
      try {
        ({ hash } = await privy.wallets().solana().signAndSendTransaction(walletId, {
          ...request(reservationId, transactionBase64),
          sponsor,
        }));
      } catch (error) {
        fail(reservationId, outcomeOf(error, true), "privy");
      }
      return storage.settle(reservationId, "sent", hash);
    },

    /**
     * Signs without broadcasting and returns the signed transaction. Whoever holds it can send it,
     * so the reservation is settled as sent under the transaction's own signature.
     */
    async signOnly(reservationId: number, transactionBase64: string): Promise<{ reservation: Reservation; signedTransaction: string }> {
      const { walletId } = prepare(reservationId, transactionBase64);
      let signed: string;
      try {
        ({ signed_transaction: signed } = await privy.wallets().solana().signTransaction(
          walletId, request(reservationId, transactionBase64),
        ));
      } catch (error) {
        fail(reservationId, outcomeOf(error, false), "privy");
      }
      return { reservation: storage.settle(reservationId, "sent", transactionId(signed)), signedTransaction: signed };
    },
  };
}
