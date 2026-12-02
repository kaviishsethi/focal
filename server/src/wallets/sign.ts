// Signs a transaction from a member's wallet with Bluff's signer, against a pending reservation.
// The wallet is the reservation's member, never an argument. Before Privy sees the transaction,
// the reservation is claimed (pending to signing, once), then its top-level instructions are checked:
//   - a share may hold only ComputeBudget, Associated Token CreateIdempotent for USDC and the USDC
//     TransferChecked, which must go to the share's expected destination
//   - a basket may also call Phoenix, Ember deposit, Jupiter's CreateOrder2 and Jupiter's swap
//     (route_v2, USDC to the member's own wSOL account), and close that wSOL account back to the member
//   - SPL Token only as TransferChecked of USDC, or that one CloseAccount; never Token-2022 or the
//     System program
//   - Associated Token only as CreateIdempotent, for a mint in walletConfig.associatedTokenMints
//   - ComputeBudget's compute unit price at most walletConfig.maxComputeUnitPriceMicroLamports
//   - the accounts those checks read come from the message itself, not from a lookup table
//   - USDC moved, counting Ember deposits, CreateOrder2 deposits and route_v2 inputs as well as
//     transfers (decode.ts), totals exactly a share's amount, or at most a basket reservation's
//     (so exactly 0 for a zero reservation)
// Privy's idempotency key and reference ID are the reservation's stored UUID. Nothing is retried.
// Every failure settles the reservation: refused or rejected gives the amount back, ambiguous keeps
// it. No transaction body or key is ever logged.
import {
  address,
  getAddressEncoder,
  getBase58Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
} from "@solana/kit";
import { walletConfig } from "./config.ts";
import { createOrder2, emberDepositAmount, routeV2InAmount } from "./decode.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, EMBER_PROGRAM, JUPITER_PREDICTION_PROGRAM, JUPITER_SWAP_PROGRAM,
  PHOENIX_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT,
} from "./policy.ts";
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
const CLOSE_ACCOUNT = 9;
const USDC_DECIMALS = 6;
const CREATE_IDEMPOTENT = 1;
const SET_COMPUTE_UNIT_PRICE = 3;
/** ComputeBudget instructions by discriminator, with their data length: heap frame, unit limit, unit price, loaded data size. */
const COMPUTE_BUDGET_LENGTHS = new Map([[1, 5], [2, 5], [SET_COMPUTE_UNIT_PRICE, 9], [4, 5]]);

/** A little-endian u64 at `offset` in instruction data. */
const u64 = (data: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number }, offset: number) =>
  new DataView(data.buffer, data.byteOffset + offset, 8).getBigUint64(0, true);

/** The associated token account of `owner` for `mint` (SPL Token). */
export async function associatedTokenAccount(owner: string, mint: string): Promise<string> {
  const encoder = getAddressEncoder();
  const [account] = await getProgramDerivedAddress({
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
    seeds: [encoder.encode(address(owner)), encoder.encode(address(TOKEN_PROGRAM)), encoder.encode(address(mint))],
  });
  return account;
}

/** What one signature may do: the reservation's kind and amount, and the accounts it may touch. */
export interface Allowance {
  kind: ConfirmationKind;
  amountMicros: bigint;
  /** The member's wallet: owner of every deposit, and the only place a swap or close may pay out. */
  member: string;
  /** ATA(member, wSOL): the gas swap's output, and the one account a basket may close. */
  wsolAccount: string;
  /** A share's USDC account it pays: ATA(payer of the split, USDC). Required for a share. */
  usdcDestination?: string;
}

/** Why a transaction can't be signed for this reservation, or null when it can. */
export function refusal(transaction: Uint8Array, allowance: Allowance): string | null {
  const { kind, amountMicros, member, wsolAccount, usdcDestination } = allowance;
  let message: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]>;
  try {
    const { messageBytes } = getTransactionDecoder().decode(transaction);
    message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  } catch {
    return "undecodable";
  }
  if (message.version !== "legacy" && message.version !== 0) return "unsupported_version";
  if (kind === "share" && !usdcDestination) return "no_destination";
  const accounts = message.staticAccounts;
  let usdcMicros = 0n;
  for (const instruction of message.instructions) {
    const program = accounts[instruction.programAddressIndex];
    if (program === undefined) return "program_not_static";
    const data = instruction.data ?? new Uint8Array();
    const indices = instruction.accountIndices ?? [];
    /** The instruction's nth account, or undefined when it's missing or comes from a lookup table. */
    const at = (n: number) => (indices[n] === undefined ? undefined : accounts[indices[n]!]);
    if (program === TOKEN_2022_PROGRAM) return "token_2022";
    if (program === TOKEN_PROGRAM) {
      if (kind === "basket" && data.length === 1 && data[0] === CLOSE_ACCOUNT) {
        // Only the gas swap's own wSOL account, closed to the member by the member.
        if (indices.length !== 3 || at(0) !== wsolAccount || at(1) !== member || at(2) !== member) return "close_account";
        continue;
      }
      if (data.length !== 10 || data[0] !== TRANSFER_CHECKED || indices.length < 4) return "token_instruction";
      if (indices.some((i) => i >= accounts.length)) return "lookup_table_transfer";
      if (at(1) !== USDC_MINT || data[9] !== USDC_DECIMALS) return "not_usdc";
      if (usdcDestination !== undefined && at(2) !== usdcDestination) return "wrong_destination";
      usdcMicros += u64(data, 1);
      continue;
    }
    if (program === COMPUTE_BUDGET_PROGRAM) {
      if (COMPUTE_BUDGET_LENGTHS.get(data[0]!) !== data.length) return "compute_budget_instruction";
      if (data[0] === SET_COMPUTE_UNIT_PRICE && u64(data, 1) > walletConfig.maxComputeUnitPriceMicroLamports) return "compute_unit_price";
      continue;
    }
    if (program === ASSOCIATED_TOKEN_PROGRAM) {
      // CreateIdempotent's accounts: payer, the new account, its owner, the mint, System, Token.
      if (data.length !== 1 || data[0] !== CREATE_IDEMPOTENT || indices.length !== 6) return "associated_token_instruction";
      const mint = at(3);
      if (mint === undefined) return "lookup_table_mint";
      const mints = kind === "share" ? [USDC_MINT] : walletConfig.associatedTokenMints;
      if (!mints.includes(mint)) return "mint_not_allowed";
      continue;
    }
    if (kind === "share") return "share_instruction";
    if (program === PHOENIX_PROGRAM) continue;
    if (program === EMBER_PROGRAM) {
      // Accounts: owner, state, input mint, output mint, input account, output account, vault, Token.
      const amount = emberDepositAmount(data);
      if (amount === null || indices.length !== 8) return "ember_instruction";
      if (at(0) !== member) return "ember_owner";
      if (at(2) === undefined) return "lookup_table_mint";
      if (at(2) !== USDC_MINT) return "not_usdc";
      usdcMicros += amount;
      continue;
    }
    if (program === JUPITER_PREDICTION_PROGRAM) {
      // Accounts 0 and 1 are the owner; account 8 is the deposit mint.
      const order = createOrder2(data);
      if (order === null || !order.isBuy || indices.length < 9) return "jupiter_instruction";
      if (at(0) !== member || at(1) !== member) return "jupiter_owner";
      if (at(8) === undefined) return "lookup_table_mint";
      if (at(8) !== USDC_MINT) return "not_usdc";
      usdcMicros += order.depositMicros;
      continue;
    }
    if (program === JUPITER_SWAP_PROGRAM) {
      // Accounts: transfer authority, source account, destination account, source mint, destination mint, …
      const amount = routeV2InAmount(data);
      if (amount === null || indices.length < 5) return "swap_instruction";
      if (at(0) !== member) return "swap_owner";
      if (at(3) === undefined || at(4) === undefined) return "lookup_table_mint";
      if (at(3) !== USDC_MINT || at(4) !== WSOL_MINT) return "swap_mints";
      if (at(2) !== wsolAccount) return "swap_destination";
      usdcMicros += amount;
      continue;
    }
    return "program_not_allowed";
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
    const code = (error as { error?: { code?: unknown } }).error?.code;
    return status === 403 || code === "policy_violation" || /polic/i.test(text) ? "policy_denied" : "rejected";
  }
  return canBroadcast ? "ambiguous" : "rejected";
}

export function createSigner(options: {
  storage: WalletStorage;
  privy: PrivySdk;
  authorizationKey: string;
  now?: () => number;
  logger?: Pick<Console, "warn">;
}) {
  const { storage, privy, authorizationKey, now = Date.now, logger = console } = options;

  function fail(reservationId: number, code: Exclude<SignErrorCode, "not_pending">, reason: string): never {
    storage.settle(reservationId, code === "ambiguous" ? "ambiguous" : "rejected", now());
    logger.warn("Bluff signing failed", { reservationId, code, reason });
    throw new SignError(code);
  }

  /**
   * Claims the reservation and checks the member. Only one caller can claim a reservation, so only
   * one ever reaches Privy with it.
   */
  function claim(reservationId: number) {
    if (!storage.claim(reservationId)) throw new SignError("not_pending");
    const { reservation, confirmation, member } = storage.spending(reservationId)!;
    if (!member || member.paused || member.signer !== "active") {
      fail(reservationId, "policy_denied", !member || member.paused ? "paused_or_unknown" : "signer_inactive");
    }
    return { reservation, confirmation, member };
  }

  /**
   * Claims, then checks everything that doesn't need Privy. The one await (deriving the member's
   * wSOL account) comes before the claim, so a claimed reservation goes straight on to Privy.
   */
  async function prepare(reservationId: number, transactionBase64: string, usdcDestination?: string) {
    const before = storage.spending(reservationId)?.member?.address;
    const wsolAccount = before === undefined ? undefined : await associatedTokenAccount(before, WSOL_MINT).catch(() => undefined);
    const { reservation, confirmation, member } = claim(reservationId);
    if (wsolAccount === undefined || member.address !== before) fail(reservationId, "policy_denied", "wallet_changed");
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(getBase64Encoder().encode(transactionBase64));
    } catch {
      fail(reservationId, "policy_denied", "undecodable");
    }
    const reason = refusal(bytes, {
      kind: confirmation.kind, amountMicros: reservation.amountMicros, member: member.address, wsolAccount, usdcDestination,
    });
    if (reason) fail(reservationId, "policy_denied", reason);
    return { walletId: member.walletId, key: reservation.idempotencyKey };
  }

  // Privy drops a repeated request with the same key, and keys are unique forever, so one
  // reservation can't send twice and never collides with another's cached response.
  const authorized = (key: string) => ({
    idempotency_key: key,
    authorization_context: { authorization_private_keys: [authorizationKey] },
  });

  return {
    /**
     * Signs and broadcasts through Privy. Resolves to the settled reservation with its signature.
     * A share names the USDC account it must pay.
     */
    async signAndSend(
      reservationId: number, transactionBase64: string, { sponsor, usdcDestination }: { sponsor: boolean; usdcDestination?: string },
    ): Promise<Reservation> {
      const { walletId, key } = await prepare(reservationId, transactionBase64, usdcDestination);
      let hash: string;
      try {
        ({ hash } = await privy.wallets().solana().signAndSendTransaction(walletId, {
          ...authorized(key),
          caip2: walletConfig.caip2,
          transaction: transactionBase64,
          sponsor,
          reference_id: key,
        }));
      } catch (error) {
        fail(reservationId, outcomeOf(error, true), "privy");
      }
      return storage.settle(reservationId, "sent", now(), hash);
    },

    /**
     * Signs without broadcasting and returns the signed transaction. Whoever holds it can send it,
     * so the reservation is settled as sent under the transaction's own signature.
     */
    async signOnly(reservationId: number, transactionBase64: string): Promise<{ reservation: Reservation; signedTransaction: string }> {
      const { walletId, key } = await prepare(reservationId, transactionBase64);
      let signed: string;
      try {
        ({ signed_transaction: signed } = await privy.wallets().solana().signTransaction(walletId, {
          ...authorized(key),
          transaction: transactionBase64,
        }));
      } catch (error) {
        fail(reservationId, outcomeOf(error, false), "privy");
      }
      return { reservation: storage.settle(reservationId, "sent", now(), transactionId(signed)), signedTransaction: signed };
    },

    /**
     * The gas swap's fallback: Privy's Swap action, USDC in for exactly the reservation, native SOL
     * out to the member's own wallet. Privy builds and broadcasts it, so there's no transaction to
     * check; exact input of the reserved amount is what keeps it inside the limit. Resolves to the
     * settled reservation and Privy's action ID.
     */
    async swapToSol(reservationId: number, { slippageBps }: { slippageBps: number }): Promise<{ reservation: Reservation; actionId: string }> {
      const { reservation, confirmation, member } = claim(reservationId);
      if (confirmation.kind !== "basket" || reservation.amountMicros <= 0n) fail(reservationId, "policy_denied", "swap_not_basket");
      let id: string;
      try {
        ({ id } = await privy.wallets().swaps().execute(member.walletId, {
          ...authorized(reservation.idempotencyKey),
          source: { caip2: walletConfig.caip2, asset_address: USDC_MINT },
          destination: { asset_address: "native" },
          base_amount: String(reservation.amountMicros),
          amount_type: "exact_input",
          slippage_bps: slippageBps,
          reference_id: reservation.idempotencyKey,
        }));
      } catch (error) {
        fail(reservationId, outcomeOf(error, true), "privy");
      }
      return { reservation: storage.settle(reservationId, "sent", now()), actionId: id };
    },
  };
}

export type Signer = ReturnType<typeof createSigner>;
