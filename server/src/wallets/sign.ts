// Signs a transaction from a member's wallet with focal's signer, against a pending reservation.
// The wallet is the reservation's member, never an argument. Before Privy sees the transaction,
// the reservation is claimed (pending to signing, once), then its top-level instructions are checked
// against the one step it's for, which the caller names:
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
//   - jupiter_spot_buy: one route_v2 from the member's USDC account to the member's own account for the
//     step's mint, which must be an allowlisted spot token (venues/spot.ts); it may create that account,
//     idempotently, and, for wrapped SOL only, close it back to the member
//   - jupiter_spot_sell: one route_v2 from the member's own account for the step's allowlisted mint to
//     the member's USDC account, which it may create, idempotently; it deposits no USDC
// Plus, everywhere: ComputeBudget's unit price at most walletConfig.maxComputeUnitPriceMicroLamports;
// never Token-2022 or the System program; every account a check reads comes from the message
// itself, not a lookup table; USDC moved (counting Ember deposits, CreateOrder2 deposits and route_v2
// inputs, decode.ts) totals at most the step's reservation.
// Basket steps refuse SPL transfers. A separate payment confirmation authorizes a checked USDC
// transfer to one recipient's canonical ATA. Only signAndSend can use a payment confirmation.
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
import { MEMO_V2_PROGRAM } from "../receipts/memo.ts";
import { SPOT_TOKENS, spotToken } from "../venues/spot.ts";
import { walletConfig } from "./config.ts";
import { createOrder2, emberDepositAmount, emberWithdrawAmount, phoenixCall, routeV2InAmount } from "./decode.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, EMBER_PROGRAM, JUPITER_PREDICTION_PROGRAM, JUPITER_SWAP_PROGRAM,
  JUPUSD_MINT, PAYMENT_MEMO_PREFIX, PHOENIX_PROGRAM, PHUSD_MINT, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT,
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

const CLOSE_ACCOUNT = 9;
const TRANSFER = 3;
const TRANSFER_CHECKED = 12;
const CREATE_IDEMPOTENT = 1;
const SET_COMPUTE_UNIT_PRICE = 3;
/** ComputeBudget instructions by discriminator, with their data length: heap frame, unit limit, unit price, loaded data size. */
const COMPUTE_BUDGET_LENGTHS = new Map([[1, 5], [2, 5], [SET_COMPUTE_UNIT_PRICE, 9], [4, 5]]);
/** An isolated child holds one position; Rise's toMaxPositions(Isolated). */
const ISOLATED_MAX_POSITIONS = 1n;

/** A little-endian u64 at `offset` in instruction data. */
const u64 = (data: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number }, offset: number) =>
  new DataView(data.buffer, data.byteOffset + offset, 8).getBigUint64(0, true);

/** The associated token account of `owner` for `mint` (SPL Token or Token-2022). */
export async function associatedTokenAccount(owner: string, mint: string, tokenProgram: string = TOKEN_PROGRAM): Promise<string> {
  const encoder = getAddressEncoder();
  const [account] = await getProgramDerivedAddress({
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
    seeds: [encoder.encode(address(owner)), encoder.encode(address(tokenProgram)), encoder.encode(address(mint))],
  });
  return account;
}

/** The step one signature is for. A spot swap names its token's mint, which the guard holds to the allowlist. */
export type SignStep =
  | { kind: "gas" | "phoenix_onboard" | "phoenix_open" | "phoenix_close" | "phoenix_withdraw" | "jupiter_order" | "jupiter_sell" | "jupiter_claim" | "jupiter_jupusd_sell" }
  | { kind: "jupiter_spot_buy" | "jupiter_spot_sell"; mint: string };

export interface PaymentSignStep {
  kind: "payment";
  walletId: string;
  commitment: string;
}

/** The member's own accounts the checks compare against. */
export interface MemberAccounts {
  usdc: string;
  wsol: string;
  phusd: string;
  jupusd?: string;
  /** Phoenix trader accounts by subaccount: 0 is cross, 1 to MAX_SUBACCOUNTS the isolated children. */
  traders: readonly string[];
  /** The member's associated token account for each allowlisted spot mint. */
  spots: Readonly<Record<string, string>>;
}

const derived = new Map<string, Promise<MemberAccounts>>();

/** Derived once per wallet: they never change. */
export function memberAccounts(member: string): Promise<MemberAccounts> {
  let found = derived.get(member);
  if (!found) {
    found = (async () => {
      const [[usdc, wsol, phusd, jupusd, ...traders], spotAccounts] = await Promise.all([Promise.all([
        associatedTokenAccount(member, USDC_MINT), associatedTokenAccount(member, WSOL_MINT), associatedTokenAccount(member, PHUSD_MINT),
        associatedTokenAccount(member, JUPUSD_MINT),
        ...Array.from({ length: MAX_SUBACCOUNTS + 1 }, (_, subaccountIndex) =>
          getPhoenixTraderSubaccountAddress({ authority: address(member) as never, traderPdaIndex: 0, subaccountIndex }) as Promise<string>),
      ]), Promise.all(SPOT_TOKENS.map(async ({ mint, tokenProgram }) => [mint, await associatedTokenAccount(member, mint, tokenProgram)] as const))]);
      return { usdc: usdc!, wsol: wsol!, phusd: phusd!, jupusd: jupusd!, traders, spots: Object.fromEntries(spotAccounts) };
    })();
    found.catch(() => derived.delete(member));
    derived.set(member, found);
  }
  return found;
}

/** The member's accounts a step is checked against: memberAccounts, plus a verified spot token's own account. */
export async function stepAccounts(member: string, step: SignStep): Promise<MemberAccounts> {
  const base = await memberAccounts(member);
  if ("mint" in step && base.spots[step.mint] === undefined) {
    const allowed = spotToken(step.mint);
    if (allowed) {
      const ata = await associatedTokenAccount(member, allowed.mint, allowed.tokenProgram);
      return { ...base, spots: { ...base.spots, [allowed.mint]: ata } };
    }
  }
  return base;
}

/** What one signature may do: the step, the reservation's amount, and the member's accounts. */
export interface Allowance {
  step: SignStep;
  amountMicros: bigint;
  member: string;
  accounts: MemberAccounts;
  /** On-chain resolved LUT accounts (writable then readonly) for externally built Jupiter orders. */
  resolvedAccounts?: readonly string[];
}

interface PaymentAllowance {
  kind: "payment";
  amountMicros: bigint;
  member: string;
  sourceAta: string;
  recipientAddress: string;
  recipientAta: string;
  commitment: string;
  sponsor?: boolean;
}

type CompiledMessage = ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]>;

function paymentRefusal(message: Extract<CompiledMessage, { version: "legacy" | 0 }>, allowance: PaymentAllowance): string | null {
  const { member, recipientAddress, sourceAta, recipientAta, amountMicros, commitment } = allowance;
  if (recipientAddress === member || recipientAta === sourceAta) return "self_pay";
  if ("addressTableLookups" in message && message.addressTableLookups?.length) return "lookup_tables";
  const keys = message.staticAccounts;
  if (message.header.numSignerAccounts !== 1 || message.header.numReadonlySignerAccounts !== 0 || keys[0] !== member) {
    return "payment_signer";
  }
  if (!/^[a-f0-9]{64}$/.test(commitment)) return "payment_memo";
  let ataCreated = false;
  let transferred = false;
  let memoed = false;
  for (const instruction of message.instructions) {
    const program = keys[instruction.programAddressIndex];
    const data = instruction.data ?? new Uint8Array();
    const indices = instruction.accountIndices ?? [];
    const accountsMatch = (...expected: string[]) => indices.length === expected.length
      && indices.every((index, i) => keys[index] === expected[i]);
    if (program === COMPUTE_BUDGET_PROGRAM) {
      if (indices.length || COMPUTE_BUDGET_LENGTHS.get(data[0]!) !== data.length) return "compute_budget_instruction";
      if (data[0] === SET_COMPUTE_UNIT_PRICE && u64(data, 1) > walletConfig.maxComputeUnitPriceMicroLamports) return "compute_unit_price";
    } else if (program === ASSOCIATED_TOKEN_PROGRAM) {
      if (allowance.sponsor) return "sponsored_ata_creation";
      if (ataCreated || data.length !== 1 || data[0] !== CREATE_IDEMPOTENT
        || !accountsMatch(member, recipientAta, recipientAddress, USDC_MINT, SYSTEM_PROGRAM, TOKEN_PROGRAM)) {
        return "associated_token_instruction";
      }
      ataCreated = true;
    } else if (program === TOKEN_PROGRAM) {
      if (transferred || data.length !== 10 || data[0] !== TRANSFER_CHECKED || data[9] !== 6
        || !accountsMatch(sourceAta, USDC_MINT, recipientAta, member)) return "token_instruction";
      const amount = u64(data, 1);
      if (amount <= 0n || amount > amountMicros) return "over_amount";
      transferred = true;
    } else if (program === MEMO_V2_PROGRAM) {
      if (memoed || !accountsMatch(member)
        || !Buffer.from(data).equals(Buffer.from(PAYMENT_MEMO_PREFIX + commitment))) return "payment_memo";
      memoed = true;
    } else {
      return "program_not_allowed";
    }
  }
  return transferred && memoed ? null : "payment_instructions";
}

/** The venue instructions each step builds, in order; "?" marks one that may be left out. */
const SEQUENCES: Record<SignStep["kind"], readonly string[][]> = {
  gas: [["swap"], ["swap", "close"]],
  jupiter_order: [["order"], ["swap", "order"]],
  phoenix_onboard: [["onboard"], ["register_trader", "onboard"]],
  phoenix_open: [["sync", "ember", "deposit_funds", "place_market_order"], ["register_trader", "sync", "ember", "deposit_funds", "place_market_order"]],
  phoenix_close: [["place_market_order", "sweep"], ["place_market_order"]],
  phoenix_withdraw: [["withdraw_funds", "ember_withdraw"]],
  jupiter_sell: [["sell"]],
  jupiter_claim: [["claim"]],
  jupiter_jupusd_sell: [["swap"]],
  // The close is the wrapped-SOL account's only; the guard refuses it for any other mint.
  jupiter_spot_buy: [["swap"], ["swap", "close"]],
  jupiter_spot_sell: [["swap"]],
};

/** Why a transaction can't be signed for this step, or null when it can. */
export function refusal(transaction: Uint8Array, allowance: Allowance | PaymentAllowance): string | null {
  let message: CompiledMessage;
  try {
    const { messageBytes } = getTransactionDecoder().decode(transaction);
    message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  } catch {
    return "undecodable";
  }
  if (message.version !== "legacy" && message.version !== 0) return "unsupported_version";
  if ("kind" in allowance) return paymentRefusal(message, allowance);
  const { step, amountMicros, member, accounts: own, resolvedAccounts } = allowance;
  const keys = message.staticAccounts;
  const externalJupiter = step.kind === "jupiter_order" || step.kind === "jupiter_sell" || step.kind === "jupiter_claim";
  const allKeys = externalJupiter && resolvedAccounts?.length ? [...keys, ...resolvedAccounts] : keys;
  if (message.instructions.some(({ programAddressIndex, data }) => keys[programAddressIndex] === TOKEN_PROGRAM
    && (data?.[0] === TRANSFER || data?.[0] === TRANSFER_CHECKED))) return "token_instruction";
  const zeroStep = step.kind === "phoenix_onboard" || step.kind === "phoenix_close" || step.kind === "phoenix_withdraw"
    || step.kind === "jupiter_sell" || step.kind === "jupiter_claim" || step.kind === "jupiter_spot_sell" || step.kind === "jupiter_jupusd_sell";
  if ((amountMicros === 0n) !== zeroStep) return "zero_reservation_step";
  // A spot swap's token: on the allowlist, never USDC itself, and the member's own account for it.
  const spot = "mint" in step ? { mint: step.mint, account: own.spots[step.mint] } : undefined;
  if (spot && (!spotToken(spot.mint) || spot.mint === USDC_MINT || spot.account === undefined)) return "mint_not_allowed";
  const cross = own.traders[0];
  let usdcMicros = 0n;
  const seen: string[] = [];
  let child: string | undefined;
  let ember: bigint | undefined;
  let deposited: bigint | undefined;
  let withdrawn: bigint | undefined;
  let emberWithdrawn: bigint | undefined;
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
    /** The instruction's nth account, or undefined when it's missing or comes from an unresolved lookup table. */
    const at = (n: number) => {
      const idx = indices[n];
      if (idx === undefined) return undefined;
      const addr = allKeys[idx];
      return addr ? addr : undefined;
    };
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
      // Only ever the member's own account, owned by the member, under the mint's exact token program (SPL or Token-2022).
      const spotProgram = spot ? spotToken(spot.mint)?.tokenProgram ?? TOKEN_PROGRAM : TOKEN_PROGRAM;
      const wsolIntermediate = (step.kind === "jupiter_spot_buy" || step.kind === "jupiter_spot_sell" || step.kind === "jupiter_jupusd_sell") && mint === WSOL_MINT
        ? { mint: WSOL_MINT, account: own.wsol, owner: member, tokenProgram: TOKEN_PROGRAM }
        : undefined;
      const withdrawAta = step.kind === "phoenix_withdraw"
        ? (mint === PHUSD_MINT ? { mint: PHUSD_MINT, account: own.phusd, owner: member, tokenProgram: TOKEN_PROGRAM }
          : mint === USDC_MINT ? { mint: USDC_MINT, account: own.usdc, owner: member, tokenProgram: TOKEN_PROGRAM }
            : undefined)
        : undefined;
      const predictionPayoutAta = (step.kind === "jupiter_sell" || step.kind === "jupiter_claim") && mint === JUPUSD_MINT && own.jupusd
        ? { mint: JUPUSD_MINT, account: own.jupusd, owner: member, tokenProgram: TOKEN_PROGRAM }
        : undefined;
      const expected = wsolIntermediate ?? withdrawAta ?? predictionPayoutAta
        ?? (step.kind === "gas" ? { mint: WSOL_MINT, account: own.wsol, owner: member, tokenProgram: TOKEN_PROGRAM }
          : step.kind === "phoenix_open" ? { mint: PHUSD_MINT, account: own.phusd, owner: member, tokenProgram: TOKEN_PROGRAM }
            : step.kind === "jupiter_order" && own.jupusd
              ? { mint: JUPUSD_MINT, account: own.jupusd, owner: member, tokenProgram: TOKEN_PROGRAM }
              : step.kind === "jupiter_sell" || step.kind === "jupiter_claim" || step.kind === "jupiter_spot_sell" || step.kind === "jupiter_jupusd_sell"
                ? { mint: USDC_MINT, account: own.usdc, owner: member, tokenProgram: TOKEN_PROGRAM }
                : step.kind === "jupiter_spot_buy" && spot ? { mint: spot.mint, account: spot.account, owner: member, tokenProgram: spotProgram }
                  : undefined);
      if (!expected || mint !== expected.mint) return "mint_not_allowed";
      const tokenProgram = at(5);
      // focal-compiled steps keep the token program static; externally compiled Jupiter prediction steps always use SPL USDC
      // (whose PDA `at(1) === own.usdc` already binds the token program on-chain) and may reference TOKEN_PROGRAM via a lookup table.
      const allowLookupTokenProgram = step.kind === "jupiter_sell" || step.kind === "jupiter_claim";
      if (at(1) !== expected.account || at(2) !== expected.owner) return "token_account";
      if (tokenProgram !== expected.tokenProgram && !(allowLookupTokenProgram && tokenProgram === undefined)) return "token_account";
      continue;
    }
    if (program === TOKEN_PROGRAM) {
      const closesWsol = step.kind === "gas" || (step.kind === "jupiter_spot_buy" && spot?.mint === WSOL_MINT);
      if (closesWsol && data.length === 1 && data[0] === CLOSE_ACCOUNT) {
        // Only the swap's own wSOL account, closed to the member by the member.
        if (indices.length !== 3 || at(0) !== own.wsol || at(1) !== member || at(2) !== member) return "close_account";
        seen.push("close");
        continue;
      }
      // Transfer, TransferChecked, Approve, SetAuthority and every other token instruction: never.
      return "token_instruction";
    }
    if (program === JUPITER_SWAP_PROGRAM) {
      // What each swap step trades: USDC into wSOL (gas), JupUSD (prediction order) or spot token, or spot back to USDC.
      const route = step.kind === "gas" ? { from: USDC_MINT, to: WSOL_MINT, source: own.usdc, destination: own.wsol }
        : step.kind === "jupiter_order" && own.jupusd ? { from: USDC_MINT, to: JUPUSD_MINT, source: own.usdc, destination: own.jupusd }
          : step.kind === "jupiter_jupusd_sell" && own.jupusd ? { from: JUPUSD_MINT, to: USDC_MINT, source: own.jupusd, destination: own.usdc }
            : step.kind === "jupiter_spot_buy" && spot ? { from: USDC_MINT, to: spot.mint, source: own.usdc, destination: spot.account }
              : step.kind === "jupiter_spot_sell" && spot ? { from: spot.mint, to: USDC_MINT, source: spot.account, destination: own.usdc }
                : undefined;
      if (!route) return "instruction_for_step";
      // Accounts: transfer authority, source account, destination account, source mint, destination mint, …
      const amount = routeV2InAmount(data);
      if (amount === null || indices.length < 5) return "swap_instruction";
      if (at(0) !== member) return "swap_owner";
      if (at(3) === undefined || at(4) === undefined) return "lookup_table_mint";
      if (at(3) !== route.from || at(4) !== route.to) return "swap_mints";
      if (at(1) !== route.source) return "swap_source";
      if (at(2) !== route.destination) return "swap_destination";
      // Only USDC in counts against the reservation; a sale's input is the member's own token.
      if (route.from === USDC_MINT) usdcMicros += amount;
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
      if (at(8) === USDC_MINT) {
        usdcMicros += order.depositMicros;
      } else if (seen.includes("swap") && at(8) === JUPUSD_MINT) {
        // USDC was already counted in the preceding USDC->JupUSD swap; still enforce deposit <= reservation.
        if (order.depositMicros > amountMicros) return "over_amount";
      } else {
        return "not_usdc";
      }
      seen.push("order");
      continue;
    }
    if (program === EMBER_PROGRAM) {
      if (step.kind === "phoenix_withdraw") {
        // Accounts: owner, state, input mint (USDC), output mint (PhUsd), input account (USDC), output account (PhUsd), vault, Token.
        const amount = emberWithdrawAmount(data);
        if (amount === null || indices.length !== 8) return "ember_instruction";
        if (at(0) !== member) return "ember_owner";
        if (at(2) === undefined || at(3) === undefined) return "lookup_table_mint";
        if (at(2) !== USDC_MINT || at(3) !== PHUSD_MINT) return "not_usdc";
        if (at(4) !== own.usdc || at(5) !== own.phusd) return "ember_accounts";
        emberWithdrawn = amount;
        seen.push("ember_withdraw");
        continue;
      }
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
          case "withdraw_funds":
            withdrawn = call.amount;
            return step.kind === "phoenix_withdraw" && indices.length >= 11 && at(3) === member && at(4) === cross && at(7) === own.phusd;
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
  if (step.kind === "phoenix_withdraw" && withdrawn !== emberWithdrawn) return "withdraw_mismatch";
  if (usdcMicros > amountMicros) return "over_amount";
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
    logger.warn("focal signing failed", { reservationId, code, reason });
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
  async function prepare(reservationId: number, transactionBase64: string, step: SignStep | PaymentSignStep, canBroadcast: boolean, sponsor = false, resolvedAccounts?: readonly string[]) {
    const before = storage.spending(reservationId);
    const payer = before?.member?.address;
    const recipient = before?.confirmation.recipientAddress;
    const payment = canBroadcast && step.kind === "payment";
    const accountLookup = payer === undefined ? undefined : payment
      ? recipient ? Promise.all([associatedTokenAccount(payer, USDC_MINT), associatedTokenAccount(recipient, USDC_MINT)]) : undefined
      : stepAccounts(payer, step as SignStep);
    const accounts = await accountLookup?.catch(() => undefined);
    const { reservation, confirmation, member } = claim(reservationId);
    if (confirmation.kind !== (payment ? "payment" : "basket") || (!payment && step.kind === "payment")) {
      fail(reservationId, "policy_denied", "step_kind");
    }
    if (accounts === undefined || member.address !== payer) fail(reservationId, "policy_denied", "wallet_changed");
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(getBase64Encoder().encode(transactionBase64));
    } catch {
      fail(reservationId, "policy_denied", "undecodable");
    }
    let reason: string | null;
    const amountMicros = reservation.amountMicros;
    if (step.kind === "payment") {
      if (member.walletId !== step.walletId || !recipient || confirmation.recipientAddress !== recipient
        || !Array.isArray(accounts)) fail(reservationId, "policy_denied", "wallet_changed");
      if (now() >= confirmation.expiresAt) fail(reservationId, "policy_denied", "expired");
      const [sourceAta, recipientAta] = accounts;
      reason = refusal(bytes, {
        kind: "payment", amountMicros, member: member.address, sourceAta, recipientAddress: recipient,
        recipientAta, commitment: step.commitment, sponsor,
      });
    } else {
      if (Array.isArray(accounts)) fail(reservationId, "policy_denied", "step_kind");
      reason = refusal(bytes, { step, amountMicros, member: member.address, accounts, resolvedAccounts });
    }
    if (reason) fail(reservationId, "policy_denied", reason);
    return { walletId: member.walletId, key: reservation.idempotencyKey };
  }

  // Privy drops a repeated request with the same key, and keys are unique forever, so one
  // reservation can't send twice and never collides with another's cached response.
  const authorized = (key: string) => ({
    idempotency_key: key,
    authorization_context: { authorization_private_keys: [authorizationKey] },
  });

  let sponsorshipDisabled = false;

  return {
    /** Signs and broadcasts through Privy. Resolves to the settled reservation with its signature. */
    async signAndSend(reservationId: number, transactionBase64: string, { sponsor, step }: {
      sponsor: boolean; step: SignStep | PaymentSignStep;
    }): Promise<Reservation> {
      const { walletId, key } = await prepare(reservationId, transactionBase64, step, true, sponsor);
      const send = (sponsored: boolean, idempKey: string) => privy.wallets().solana().signAndSendTransaction(walletId, {
        ...authorized(idempKey),
        caip2: walletConfig.caip2,
        transaction: transactionBase64,
        sponsor: sponsored,
        reference_id: idempKey,
      });
      const useSponsor = sponsor && !sponsorshipDisabled;
      let hash: string;
      try {
        ({ hash } = await send(useSponsor, key));
      } catch (error) {
        const msg = error instanceof Error ? error.message : "";
        if (useSponsor && /gas sponsorship is not enabled/i.test(msg)) {
          sponsorshipDisabled = true;
          try {
            ({ hash } = await send(false, `${key}:nosponsor`));
          } catch (retryError) {
            fail(reservationId, outcomeOf(retryError, true), "privy");
          }
        } else {
          fail(reservationId, outcomeOf(error, true), "privy");
        }
      }
      if (step.kind === "payment" && !hash) fail(reservationId, "ambiguous", "missing_signature");
      return storage.settle(reservationId, "sent", now(), hash);
    },

    /**
     * Signs without broadcasting and returns the signed transaction. Whoever holds it can send it,
     * so the reservation is settled as sent under the transaction's own signature.
     */
    async signOnly(reservationId: number, transactionBase64: string, step: SignStep, resolvedAccounts?: readonly string[]): Promise<{ reservation: Reservation; signedTransaction: string }> {
      const { walletId, key } = await prepare(reservationId, transactionBase64, step, false, false, resolvedAccounts);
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
