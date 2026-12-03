// Signs a transaction from a member's wallet with Bluff's signer, against a pending reservation.
// The wallet is the reservation's member, never an argument. Before Privy sees the transaction,
// the reservation is claimed (pending to signing, once), then its top-level instructions are checked
// against the one step it's for, which the caller names:
//   - share: ComputeBudget, Associated Token CreateIdempotent of the expected USDC account, and one
//     USDC TransferChecked from the member's own USDC account, by the member, to the expected
//     destination, carrying the split's reference, for exactly the share
//   - gas: CreateIdempotent of the member's wSOL account, one route_v2 from the member's USDC account
//     to it, and closing it back to the member
//   - jupiter_order: one CreateOrder2 owned by the member
//   - phoenix_onboard: Phoenix register_trader (the member's cross account, at the configured size)
//     and Phoenix's onboarding grant, nothing else from Phoenix
//   - phoenix_open: register the isolated child (optional), sync, CreateIdempotent of the member's
//     PhUsd account, Ember deposit from the member's USDC account into it, deposit_funds of that same
//     amount, and a market order that isn't reduce-only, all on one of the member's own children
//   - phoenix_close: a reduce-only market order and the sweep of that child back to cross, or the
//     order alone when another basket still holds lots in that child
//   - jupiter_sell: one CreateOrder2 owned by the member that sells (isBuy false) and deposits nothing
//   - jupiter_claim: one Jupiter prediction instruction, not CreateOrder2, that names the member
//   (both may create the member's own USDC account, idempotently, to be paid into)
// Plus, everywhere: ComputeBudget's unit price at most walletConfig.maxComputeUnitPriceMicroLamports;
// never Token-2022 or the System program; every account a check reads comes from the message
// itself, not a lookup table; USDC moved (counting Ember deposits, CreateOrder2 deposits and route_v2
// inputs, decode.ts) totals exactly a share, or at most a basket step's reservation. A zero
// reservation is only ever onboarding or a close (Phoenix, a Jupiter sale or claim), and those only
// ever a zero reservation, so a close moves no USDC out at all.
// Privy's idempotency key and reference ID are the reservation's stored UUID. Nothing is retried.
// Every failure settles the reservation: refused or rejected gives the amount back, ambiguous keeps
// it. No transaction body or key is ever logged.
import { getPhoenixTraderSubaccountAddress, MAX_SUBACCOUNTS } from "@ellipsis-labs/rise";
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
import { createOrder2, emberDepositAmount, phoenixCall, routeV2InAmount } from "./decode.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, EMBER_PROGRAM, JUPITER_PREDICTION_PROGRAM, JUPITER_SWAP_PROGRAM,
  PHOENIX_PROGRAM, PHUSD_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT,
} from "./policy.ts";
import type { PrivySdk } from "./privy.ts";
import type { Reservation, WalletStorage } from "./storage.ts";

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
/** An isolated child holds one position; Rise's toMaxPositions(Isolated). */
const ISOLATED_MAX_POSITIONS = 1n;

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

/** The step one signature is for. A share names where it must pay and the reference it carries. */
export type SignStep =
  | { kind: "share"; destination: string; reference: string }
  | { kind: "gas" | "phoenix_onboard" | "phoenix_open" | "phoenix_close" | "jupiter_order" | "jupiter_sell" | "jupiter_claim" };

/** The member's own accounts the checks compare against. */
export interface MemberAccounts {
  usdc: string;
  wsol: string;
  phusd: string;
  /** Phoenix trader accounts by subaccount: 0 is cross, 1 to MAX_SUBACCOUNTS the isolated children. */
  traders: readonly string[];
}

const derived = new Map<string, Promise<MemberAccounts>>();

/** Derived once per wallet: they never change. */
export function memberAccounts(member: string): Promise<MemberAccounts> {
  let found = derived.get(member);
  if (!found) {
    found = (async () => {
      const [usdc, wsol, phusd, ...traders] = await Promise.all([
        associatedTokenAccount(member, USDC_MINT), associatedTokenAccount(member, WSOL_MINT), associatedTokenAccount(member, PHUSD_MINT),
        ...Array.from({ length: MAX_SUBACCOUNTS + 1 }, (_, subaccountIndex) =>
          getPhoenixTraderSubaccountAddress({ authority: address(member) as never, traderPdaIndex: 0, subaccountIndex }) as Promise<string>),
      ]);
      return { usdc: usdc!, wsol: wsol!, phusd: phusd!, traders };
    })();
    found.catch(() => derived.delete(member));
    derived.set(member, found);
  }
  return found;
}

/** What one signature may do: the step, the reservation's amount, and the member's accounts. */
export interface Allowance {
  step: SignStep;
  amountMicros: bigint;
  member: string;
  accounts: MemberAccounts;
}

/** The venue instructions each step builds, in order; "?" marks one that may be left out. */
const SEQUENCES: Record<SignStep["kind"], readonly string[][]> = {
  share: [["transfer"]],
  gas: [["swap"], ["swap", "close"]],
  jupiter_order: [["order"]],
  phoenix_onboard: [["onboard"], ["register_trader", "onboard"]],
  phoenix_open: [["sync", "ember", "deposit_funds", "place_market_order"], ["register_trader", "sync", "ember", "deposit_funds", "place_market_order"]],
  phoenix_close: [["place_market_order", "sweep"], ["place_market_order"]],
  jupiter_sell: [["sell"]],
  jupiter_claim: [["claim"]],
};

/** Why a transaction can't be signed for this step, or null when it can. */
export function refusal(transaction: Uint8Array, allowance: Allowance): string | null {
  const { step, amountMicros, member, accounts: own } = allowance;
  let message: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]>;
  try {
    const { messageBytes } = getTransactionDecoder().decode(transaction);
    message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  } catch {
    return "undecodable";
  }
  if (message.version !== "legacy" && message.version !== 0) return "unsupported_version";
  const zeroStep = step.kind === "phoenix_onboard" || step.kind === "phoenix_close" || step.kind === "jupiter_sell"
    || step.kind === "jupiter_claim";
  if ((amountMicros === 0n) !== zeroStep) return "zero_reservation_step";
  const keys = message.staticAccounts;
  const cross = own.traders[0];
  let usdcMicros = 0n;
  const seen: string[] = [];
  let child: string | undefined;
  let ember: bigint | undefined;
  let deposited: bigint | undefined;
  /** The one isolated child a Phoenix step touches: the member's own, and the same every time. */
  const sameChild = (account: string | undefined) => {
    if (account === undefined || account === cross || !own.traders.includes(account)) return false;
    child ??= account;
    return child === account;
  };
  for (const instruction of message.instructions) {
    const program = keys[instruction.programAddressIndex];
    if (program === undefined) return "program_not_static";
    const data = instruction.data ?? new Uint8Array();
    const indices = instruction.accountIndices ?? [];
    /** The instruction's nth account, or undefined when it's missing or comes from a lookup table. */
    const at = (n: number) => (indices[n] === undefined ? undefined : keys[indices[n]!]);
    if (program === COMPUTE_BUDGET_PROGRAM) {
      if (COMPUTE_BUDGET_LENGTHS.get(data[0]!) !== data.length) return "compute_budget_instruction";
      if (data[0] === SET_COMPUTE_UNIT_PRICE && u64(data, 1) > walletConfig.maxComputeUnitPriceMicroLamports) return "compute_unit_price";
      continue;
    }
    if (program === TOKEN_2022_PROGRAM) return "token_2022";
    if (program === ASSOCIATED_TOKEN_PROGRAM) {
      // CreateIdempotent's accounts: payer, the new account, its owner, the mint, System, Token.
      if (data.length !== 1 || data[0] !== CREATE_IDEMPOTENT || indices.length !== 6) return "associated_token_instruction";
      const mint = at(3);
      if (mint === undefined) return "lookup_table_mint";
      const expected = step.kind === "share" ? { mint: USDC_MINT, account: step.destination, owner: undefined }
        : step.kind === "gas" ? { mint: WSOL_MINT, account: own.wsol, owner: member }
          : step.kind === "phoenix_open" ? { mint: PHUSD_MINT, account: own.phusd, owner: member }
            : step.kind === "jupiter_sell" || step.kind === "jupiter_claim" ? { mint: USDC_MINT, account: own.usdc, owner: member }
              : undefined;
      if (!expected || mint !== expected.mint) return "mint_not_allowed";
      if (at(1) !== expected.account || (expected.owner !== undefined && at(2) !== expected.owner)) return "token_account";
      continue;
    }
    if (program === TOKEN_PROGRAM) {
      if (step.kind === "gas" && data.length === 1 && data[0] === CLOSE_ACCOUNT) {
        // Only the gas swap's own wSOL account, closed to the member by the member.
        if (indices.length !== 3 || at(0) !== own.wsol || at(1) !== member || at(2) !== member) return "close_account";
        seen.push("close");
        continue;
      }
      if (step.kind !== "share" || data.length !== 10 || data[0] !== TRANSFER_CHECKED || indices.length !== 5) return "token_instruction";
      // TransferChecked: source, mint, destination, authority, then the split's reference.
      if (indices.some((i) => i >= keys.length)) return "lookup_table_transfer";
      if (at(1) !== USDC_MINT || data[9] !== USDC_DECIMALS) return "not_usdc";
      if (at(0) !== own.usdc) return "wrong_source";
      if (at(2) !== step.destination) return "wrong_destination";
      if (at(3) !== member) return "wrong_authority";
      if (at(4) !== step.reference) return "wrong_reference";
      usdcMicros += u64(data, 1);
      seen.push("transfer");
      continue;
    }
    if (step.kind === "share") return "share_instruction";
    if (program === JUPITER_SWAP_PROGRAM) {
      if (step.kind !== "gas") return "instruction_for_step";
      // Accounts: transfer authority, source account, destination account, source mint, destination mint, …
      const amount = routeV2InAmount(data);
      if (amount === null || indices.length < 5) return "swap_instruction";
      if (at(0) !== member) return "swap_owner";
      if (at(3) === undefined || at(4) === undefined) return "lookup_table_mint";
      if (at(3) !== USDC_MINT || at(4) !== WSOL_MINT) return "swap_mints";
      if (at(1) !== own.usdc) return "swap_source";
      if (at(2) !== own.wsol) return "swap_destination";
      usdcMicros += amount;
      seen.push("swap");
      continue;
    }
    if (program === JUPITER_PREDICTION_PROGRAM && step.kind === "jupiter_sell") {
      // A sale: the member's own contracts out, nothing deposited.
      const order = createOrder2(data);
      if (order === null || order.isBuy || order.depositMicros !== 0n || indices.length < 9) return "jupiter_instruction";
      if (at(0) !== member || at(1) !== member) return "jupiter_owner";
      seen.push("sell");
      continue;
    }
    if (program === JUPITER_PREDICTION_PROGRAM && step.kind === "jupiter_claim") {
      // A claim pays the member's winning position out; it's never an order.
      if (createOrder2(data) !== null) return "jupiter_instruction";
      if (!indices.some((index) => keys[index] === member)) return "jupiter_owner";
      seen.push("claim");
      continue;
    }
    if (program === JUPITER_PREDICTION_PROGRAM) {
      if (step.kind !== "jupiter_order") return "instruction_for_step";
      // Accounts 0 and 1 are the owner; account 8 is the deposit mint.
      const order = createOrder2(data);
      if (order === null || !order.isBuy || indices.length < 9) return "jupiter_instruction";
      if (at(0) !== member || at(1) !== member) return "jupiter_owner";
      if (at(8) === undefined) return "lookup_table_mint";
      if (at(8) !== USDC_MINT) return "not_usdc";
      usdcMicros += order.depositMicros;
      seen.push("order");
      continue;
    }
    if (program === EMBER_PROGRAM) {
      if (step.kind !== "phoenix_open") return "instruction_for_step";
      // Accounts: owner, state, input mint, output mint, input account, output account, vault, Token.
      const amount = emberDepositAmount(data);
      if (amount === null || indices.length !== 8) return "ember_instruction";
      if (at(0) !== member) return "ember_owner";
      if (at(2) === undefined || at(3) === undefined) return "lookup_table_mint";
      if (at(2) !== USDC_MINT || at(3) !== PHUSD_MINT) return "not_usdc";
      if (at(4) !== own.usdc || at(5) !== own.phusd) return "ember_accounts";
      usdcMicros += amount;
      ember = amount;
      seen.push("ember");
      continue;
    }
    if (program === PHOENIX_PROGRAM) {
      // Every Phoenix instruction starts with the program, its log authority and global configuration.
      const call = phoenixCall(data);
      if (!call) return "phoenix_instruction";
      const ok = (() => {
        switch (call.name) {
          case "register_trader":
            // Payer and authority, then the trader account it creates, then System.
            if (indices.length !== 7 || at(3) !== member || at(4) !== member || call.pdaIndex !== 0) return false;
            if (at(5) !== own.traders[call.subaccount]) return false;
            return step.kind === "phoenix_onboard"
              ? call.subaccount === 0 && call.maxPositions === walletConfig.phoenixCrossMaxPositions
              : step.kind === "phoenix_open" && call.subaccount >= 1 && call.maxPositions === ISOLATED_MAX_POSITIONS && sameChild(at(5));
          case "onboard":
            // Phoenix's onboarder signs; the trader account is the member's cross account.
            return step.kind === "phoenix_onboard" && indices.length >= 8 && at(5) === cross;
          case "sync":
            return step.kind === "phoenix_open" && indices.length >= 7 && at(3) === member && at(4) === cross && sameChild(at(5));
          case "deposit_funds":
            deposited = call.amount;
            return step.kind === "phoenix_open" && indices.length >= 9 && at(3) === member && at(4) === own.phusd && sameChild(at(5));
          case "place_market_order":
            if (indices.length < 10 || at(3) !== member || !sameChild(at(4))) return false;
            return step.kind === "phoenix_open" ? !call.reduceOnly : step.kind === "phoenix_close" && call.reduceOnly;
          case "sweep":
            return step.kind === "phoenix_close" && indices.length >= 9 && at(3) === member && sameChild(at(4)) && at(5) === cross;
        }
      })();
      if (!ok) return "phoenix_layout";
      seen.push(call.name);
      continue;
    }
    return "program_not_allowed";
  }
  if (!SEQUENCES[step.kind].some((sequence) => sequence.length === seen.length && sequence.every((name, i) => seen[i] === name))) {
    return "step_instructions";
  }
  if (step.kind === "phoenix_open" && ember !== deposited) return "deposit_mismatch";
  if (step.kind === "share" ? usdcMicros !== amountMicros : usdcMicros > amountMicros) return "over_amount";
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
   * accounts) comes before the claim, so a claimed reservation goes straight on to Privy.
   */
  async function prepare(reservationId: number, transactionBase64: string, step: SignStep) {
    const before = storage.spending(reservationId)?.member?.address;
    const accounts = before === undefined ? undefined : await memberAccounts(before).catch(() => undefined);
    const { reservation, confirmation, member } = claim(reservationId);
    if (accounts === undefined || member.address !== before) fail(reservationId, "policy_denied", "wallet_changed");
    if ((confirmation.kind === "share") !== (step.kind === "share")) fail(reservationId, "policy_denied", "step_kind");
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(getBase64Encoder().encode(transactionBase64));
    } catch {
      fail(reservationId, "policy_denied", "undecodable");
    }
    const reason = refusal(bytes, { step, amountMicros: reservation.amountMicros, member: member.address, accounts });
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
    /** Signs and broadcasts through Privy. Resolves to the settled reservation with its signature. */
    async signAndSend(reservationId: number, transactionBase64: string, { sponsor, step }: { sponsor: boolean; step: SignStep }): Promise<Reservation> {
      const { walletId, key } = await prepare(reservationId, transactionBase64, step);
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
    async signOnly(reservationId: number, transactionBase64: string, step: SignStep): Promise<{ reservation: Reservation; signedTransaction: string }> {
      const { walletId, key } = await prepare(reservationId, transactionBase64, step);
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
