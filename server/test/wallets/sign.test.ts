import { DatabaseSync } from "node:sqlite";
import { buildOnboardTraderDelegatedIx, buildRegisterTraderIx, DISCRIMINANTS } from "@ellipsis-labs/rise";
import { AccountRole, address, type Instruction } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PerpLeg } from "../../src/basket/index.ts";
import { closeInstructions, openInstructions, withdrawInstructions } from "../../src/execution/phoenix.ts";
import { buildUsdcTransaction } from "../../src/ledger/solana.ts";
import { MEMO_V2_PROGRAM } from "../../src/receipts/memo.ts";
import { associatedTokenAccount, createSigner, SignError, type SignErrorCode, type SignStep } from "../../src/wallets/sign.ts";
import { WalletStorage, type ConfirmationKind } from "../../src/wallets/storage.ts";
import { walletConfig } from "../../src/wallets/config.ts";
import { PAYMENT_MEMO_PREFIX, PHUSD_MINT, TOKEN_2022_PROGRAM, USDC_MINT, WSOL_MINT } from "../../src/wallets/policy.ts";
import { KEYS, MARKET, paired } from "../execution/fakes.ts";
import {
  DESTINATION, fakePrivy, HANDLE, httpError, ix, MEMBER, OTHER_MINT, OWN, PAYEE, STRANGER, tx, WALLET_ID,
} from "./helpers.ts";

const KEY = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg-test-only-not-a-key";
const at = Date.now();

let db: DatabaseSync;
let storage: WalletStorage;
let privy: ReturnType<typeof fakePrivy>;
let logger: { warn: ReturnType<typeof vi.fn<(...args: unknown[]) => void>> };

function reserve(kind: ConfirmationKind, confirmed: bigint, amount = confirmed, ref = `${kind}-${Math.random()}`, recipient: string = PAYEE): number {
  const { id } = storage.recordConfirmation({
    handle: HANDLE, kind, recipientAddress: kind === "payment" ? recipient : null,
    ref, amountMicros: confirmed, eventId: `e${Math.random()}`, at,
  });
  const result = storage.reserve(id, amount, at);
  if (!result.ok) throw new Error(result.reason);
  return result.reservation.id;
}

const signer = () => createSigner({ storage, privy: privy.sdk, authorizationKey: KEY, logger, now: () => at + 7 });
/** JitoSOL: an allowlisted spot mint (venues/spot.ts). */
const SPOT_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const stepOf = (kind: SignStep["kind"], mint = SPOT_MINT): SignStep =>
  (kind === "jupiter_spot_buy" || kind === "jupiter_spot_sell" ? { kind, mint } : { kind });
const as = (kind: SignStep["kind"], mint?: string) => ({ sponsor: true, step: stepOf(kind, mint) });
const stepKinds: SignStep["kind"][] = [
  "gas", "phoenix_onboard", "phoenix_open", "phoenix_close", "phoenix_withdraw", "jupiter_order", "jupiter_sell", "jupiter_claim", "jupiter_jupusd_sell", "jupiter_spot_buy", "jupiter_spot_sell",
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const perp = paired.legs.find((leg): leg is PerpLeg => leg.kind === "perp")!;
const ONBOARDER = address("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");

/** The instructions each step builds, from the real builders, for MEMBER. */
const steps = {
  gas: (amount: bigint) => [
    ix.createTokenAccount({ mint: WSOL_MINT, account: OWN.wsol, owner: MEMBER }), ix.routeV2(amount, OWN.wsol), ix.closeAccount(OWN.wsol),
  ],
  open: (child = 2, register = true, leg: PerpLeg = perp) =>
    openInstructions({ member: MEMBER, keys: KEYS, market: MARKET, leg, child: { index: child, register, merge: false } }),
  close: (child = 2) => closeInstructions({ member: MEMBER, keys: KEYS, market: MARKET, childIndex: child, positionLots: 5n, priceLimit: perp.priceLimit }),
  onboard({ register = true, maxPositions = 32n, subaccount = 0 } = {}): Instruction[] {
    const arena = [address(KEYS.globalTraderIndex[0]!)] as never;
    return [
      ...register ? [buildRegisterTraderIx({
        payer: MEMBER as never, trader: MEMBER as never, traderAccount: OWN.traders[subaccount] as never, maxPositions,
        traderPdaIndex: 0, traderSubaccountIndex: subaccount,
      }) as Instruction] : [],
      buildOnboardTraderDelegatedIx({
        authority: ONBOARDER as never, permissionAccount: address(PAYEE) as never, traderAccount: OWN.traders[0] as never,
        globalTraderIndex: arena, activeTraderBuffer: [address(KEYS.activeTraderBuffer[0]!)] as never,
      }) as Instruction,
    ];
  },
};

/** An instruction with its data or one account replaced. */
const withData = (instruction: Instruction, data: Uint8Array): Instruction => ({ ...instruction, data });
const withAccount = (instruction: Instruction, n: number, to: string): Instruction => ({
  ...instruction, accounts: instruction.accounts!.map((a, i) => (i === n ? { ...a, address: address(to) } : a)),
});
const u64 = (value: bigint) => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value, true);
  return bytes;
};

async function code(work: Promise<unknown>): Promise<SignErrorCode> {
  const error = await work.then(() => undefined, (e: unknown) => e);
  if (!(error instanceof SignError)) throw new Error(`expected a SignError, got ${String(error)}`);
  return error.code;
}

/** The reason the guard logged for the last refusal. */
const lastReason = () => (logger.warn.mock.lastCall?.[1] as { reason?: string } | undefined)?.reason;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  storage = new WalletStorage(db);
  storage.saveMember({ handle: HANDLE, privyUserId: "did:privy:member", walletId: WALLET_ID, address: MEMBER }, at);
  storage.setSigner(HANDLE, "active", at);
  privy = fakePrivy();
  logger = { warn: vi.fn<(...args: unknown[]) => void>() };
});
afterEach(() => db.close());

describe("signAndSend", () => {
  it("sends a step's transaction from the reservation's member wallet, once", async () => {
    const id = reserve("basket", 5_000_000n);
    const transaction = tx([ix.computeBudget(), ix.createOrder2(5_000_000n)]);
    const settled = await signer().signAndSend(id, transaction, as("jupiter_order"));
    expect(settled).toMatchObject({ state: "sent", signature: "5igSig" });
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    const key = storage.reservation(id)!.idempotencyKey;
    expect(key).toMatch(UUID);
    expect(privy.signAndSendTransaction).toHaveBeenCalledWith(WALLET_ID, {
      caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      transaction,
      sponsor: true,
      reference_id: key,
      idempotency_key: key,
      authorization_context: { authorization_private_keys: [KEY] },
    });
  });

  it("keys every reservation with its own stored UUID, never its row ID", async () => {
    const ids = [reserve("basket", 2_000_000n, 1_000_000n, "b"), reserve("basket", 2_000_000n, 1_000_000n, "b")];
    const send = signer();
    for (const id of ids) await send.signAndSend(id, tx([ix.createOrder2(1_000_000n)]), as("jupiter_order"));
    const keys = privy.signAndSendTransaction.mock.calls.map(([, input]) => (input as { idempotency_key: string }).idempotency_key);
    expect(keys).toEqual(ids.map((id) => storage.reservation(id)!.idempotencyKey));
    expect(new Set(keys).size).toBe(2);
    for (const [i, key] of keys.entries()) {
      expect(key).toMatch(UUID);
      expect(key).not.toContain(`reservation-${ids[i]}`);
    }
  });

  it("signs each basket step with exactly the instructions that step builds", async () => {
    const send = signer();
    const cases: [SignStep["kind"], bigint, Instruction[]][] = [
      ["gas", 1_100_000n, steps.gas(1_100_000n)],
      ["jupiter_order", 5_000_000n, [ix.createOrder2(5_000_000n)]],
      ["phoenix_open", perp.collateral, await steps.open()],
      ["phoenix_open", perp.collateral, await steps.open(3, false)],
      ["phoenix_onboard", 0n, steps.onboard()],
      ["phoenix_onboard", 0n, steps.onboard({ register: false })],
      ["phoenix_close", 0n, await steps.close()],
    ];
    for (const [kind, amount, instructions] of cases) {
      const id = reserve("basket", amount || 1n, amount);
      await send.signAndSend(id, tx([ix.computeBudget(), ...instructions]), as(kind));
      expect(storage.reservation(id)?.state).toBe("sent");
    }
  });

  it("counts Ember deposits, CreateOrder2 deposits and swap inputs against the reservation", async () => {
    const send = signer();
    for (const [kind, amount, instructions] of [
      ["phoenix_open", perp.collateral, await steps.open()],
      ["jupiter_order", 5_000_000n, [ix.createOrder2(5_000_000n)]],
      ["gas", 1_100_000n, steps.gas(1_100_000n)],
    ] as const) {
      const under = reserve("basket", amount, amount - 1n);
      expect(await code(send.signAndSend(under, tx([...instructions]), as(kind)))).toBe("policy_denied");
      expect(lastReason()).toBe("over_amount");
    }
  });

  it("lets a zero reservation sign only onboarding or a close, and those only a zero reservation", async () => {
    const { id: confirmationId } = storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "basket-0", amountMicros: 5_000_000n, eventId: "e-zero", at });
    const zero = storage.reserve(confirmationId, 0n, at);
    if (!zero.ok) throw new Error(zero.reason);
    await signer().signOnly(zero.reservation.id, tx([ix.computeBudget(), ...steps.onboard()]), { kind: "phoenix_onboard" });
    expect(storage.reservation(zero.reservation.id)?.state).toBe("sent");
    expect(storage.reserve(confirmationId, 0n, at)).toEqual({ ok: false, reason: "zero_taken" });

    for (const [kind, instructions] of [
      ["jupiter_order", [ix.createOrder2(0n)]], ["gas", steps.gas(0n)], ["phoenix_open", await steps.open()],
    ] as const) {
      expect(await code(signer().signOnly(reserve("basket", 5_000_000n, 0n), tx([...instructions]), { kind }))).toBe("policy_denied");
      expect(lastReason()).toBe("zero_reservation_step");
    }
    expect(await code(signer().signOnly(reserve("basket", 5_000_000n, 1n), tx(steps.onboard()), { kind: "phoenix_onboard" }))).toBe("policy_denied");
    expect(lastReason()).toBe("zero_reservation_step");
  });

  it.each([
    ["a USDC transfer", "basket", 5_000_000n, () => [ix.transferChecked(3_000_000n)], "token_instruction"],
    ["a non-USDC transfer", "basket", 5_000_000n, () => [ix.otherMintTransfer(5_000_000n)], "token_instruction"],
    ["a USDC transfer beside an order", "basket", 10_000_000n, () => [ix.createOrder2(5_000_000n), ix.transferChecked(5_000_000n)], "token_instruction"],
    ["a token account for someone else", "basket", 5_000_000n, () => [ix.createTokenAccount({ mint: WSOL_MINT }), ix.createOrder2(5_000_000n)], "mint_not_allowed"],
    ["an SPL Approve", "basket", 5_000_000n, () => [ix.approve()], "token_instruction"],
    ["a Token-2022 instruction", "basket", 5_000_000n, () => [ix.token2022Transfer()], "token_2022"],
    ["a System instruction", "basket", 5_000_000n, () => [ix.system()], "program_not_allowed"],
    ["an order's token account", "basket", 5_000_000n, () => [ix.createTokenAccount({ mint: USDC_MINT }), ix.createOrder2(5_000_000n)], "mint_not_allowed"],
    ["an Associated Token plain Create", "basket", 5_000_000n, () => [ix.createTokenAccount({ data: [0] }), ix.createOrder2(5_000_000n)], "associated_token_instruction"],
    ["an Associated Token RecoverNested", "basket", 5_000_000n, () => [ix.createTokenAccount({ data: [2] })], "associated_token_instruction"],
    ["a compute unit price over the cap", "basket", 5_000_000n, () => [ix.computeUnitPrice(walletConfig.maxComputeUnitPriceMicroLamports + 1n), ix.createOrder2(5_000_000n)], "compute_unit_price"],
    ["an unknown ComputeBudget instruction", "basket", 5_000_000n, () => [{ ...ix.computeBudget(), data: new Uint8Array([9]) }, ix.createOrder2(5_000_000n)], "compute_budget_instruction"],
    ["two orders", "basket", 10_000_000n, () => [ix.createOrder2(5_000_000n), ix.createOrder2(5_000_000n)], "step_instructions"],
    ["a non-JupUSD swap inside an order", "basket", 10_000_000n, () => [ix.createOrder2(5_000_000n), ix.routeV2(1_000_000n, OWN.wsol)], "swap_mints"],
    ["Phoenix inside an order", "basket", 10_000_000n, () => [ix.createOrder2(5_000_000n), ix.phoenix()], "phoenix_instruction"],
  ] as const)("refuses %s without calling Privy and gives the amount back", async (_name, kind, amount, build, reason) => {
    const id = reserve(kind, amount);
    expect(await code(signer().signAndSend(id, tx([...build()]), as("jupiter_order")))).toBe("policy_denied");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    expect(storage.reservation(id)?.state).toBe("rejected");
    expect(lastReason()).toBe(reason);
  });

  it("sends a step that bids within the compute unit price cap", async () => {
    const id = reserve("basket", 5_000_000n);
    const transaction = tx([ix.computeUnitPrice(walletConfig.maxComputeUnitPriceMicroLamports), ix.createOrder2(5_000_000n)]);
    expect(await signer().signAndSend(id, transaction, as("jupiter_order"))).toMatchObject({ state: "sent", settledAt: at + 7 });
  });

  describe("never moves a member's USDC to anyone", () => {
    // Every way a token transfer could ride along: the plain and checked forms, the full amount and a sliver, to an
    // outsider's account, under every step there is, sponsored or not, signed or only signed-for.
    const transfers = [
      ["TransferChecked of the whole amount", () => ix.transferChecked(5_000_000n)],
      ["TransferChecked of one micro", () => ix.transferChecked(1n)],
      ["TransferChecked to the member's own account", () => ix.transferChecked(5_000_000n, { destination: OWN.usdc })],
      ["plain Transfer", () => ({ ...ix.transferChecked(5_000_000n), data: Uint8Array.from([3, ...u64(5_000_000n)]) })],
      ["Approve", () => ix.approve()],
    ] as const;
    it.each(stepKinds.flatMap((kind) => transfers.map(([name, build]) => [kind, name, build] as const)))(
      "refuses %s carrying a %s, without calling Privy",
      async (kind, _name, build) => {
        // Onboarding and closes run on a zero reservation; every other step on the amount.
        const zero = ["phoenix_onboard", "phoenix_close", "phoenix_withdraw", "jupiter_sell", "jupiter_claim", "jupiter_jupusd_sell", "jupiter_spot_sell"].includes(kind);
        const held = () => reserve("basket", 5_000_000n, zero ? 0n : 5_000_000n, `${zero ? "close:" : ""}${Math.random()}`);
        expect(await code(signer().signAndSend(held(), tx([ix.computeBudget(), build()]), as(kind)))).toBe("policy_denied");
        expect(lastReason()).toBe("token_instruction");
        expect(await code(signer().signOnly(held(), tx([build()]), stepOf(kind)))).toBe("policy_denied");
        expect(lastReason()).toBe("token_instruction");
        expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
        expect(privy.signTransaction).not.toHaveBeenCalled();
      },
    );

    it("archives legacy share confirmations and refuses to spend them", () => {
      // A database from before bills were removed kept the old CHECK, so a share confirmation can still be there.
      const legacy = new DatabaseSync(":memory:");
      legacy.exec(`CREATE TABLE money_confirmations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, handle TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('basket', 'share')), ref TEXT NOT NULL,
        amount_micros INTEGER NOT NULL CHECK (amount_micros > 0), confirmed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      ) STRICT`);
      legacy.prepare(`INSERT INTO money_confirmations (event_id, handle, kind, ref, amount_micros, confirmed_at, expires_at)
        VALUES ('legacy', ?, 'share', 'ref#1', 46000000, ?, ?)`).run(HANDLE, at, at + 3_600_000);
      const old = new WalletStorage(legacy);
      expect(old.reserve(1, 46_000_000n, at)).toEqual({ ok: false, reason: "unknown_confirmation" });
      expect(legacy.prepare("SELECT id, kind, event_id FROM legacy_money_confirmations").get())
        .toMatchObject({ id: 1, kind: "share", event_id: "legacy" });
      expect(legacy.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      legacy.close();
    });
  });

  describe("Phoenix steps admit only their own Phoenix and Ember instructions", () => {
    const withdraw = async () => {
      const [, , , , deposit] = await steps.open(2, false);
      return withData(deposit!, Uint8Array.from([...DISCRIMINANTS.WITHDRAW_FUNDS!, ...u64(1n)]));
    };
    it.each([
      ["onboarding with an open's sync", "phoenix_onboard", 0n, async () => [...steps.onboard(), (await steps.open(2, false))[0]!], "phoenix_layout"],
      ["onboarding that registers a child", "phoenix_onboard", 0n, async () => steps.onboard({ subaccount: 2 }), "phoenix_layout"],
      ["onboarding at another size", "phoenix_onboard", 0n, async () => steps.onboard({ maxPositions: 128n }), "phoenix_layout"],
      ["onboarding with no grant", "phoenix_onboard", 0n, async () => steps.onboard().slice(0, 1), "step_instructions"],
      ["onboarding with Ember", "phoenix_onboard", 0n, async () => [...steps.onboard(), ix.emberDeposit(0n)], "instruction_for_step"],
      ["an open with a reduce-only order", "phoenix_open", perp.collateral, async () => [...(await steps.open()).slice(0, -1), (await steps.close())[0]!], "phoenix_layout"],
      ["an open with a sweep", "phoenix_open", perp.collateral, async () => [...await steps.open(), (await steps.close())[1]!], "phoenix_layout"],
      ["an open that withdraws", "phoenix_open", perp.collateral, async () => [...await steps.open(2, false), await withdraw()], "phoenix_layout"],
      ["an open with no order", "phoenix_open", perp.collateral, async () => (await steps.open()).slice(0, -1), "step_instructions"],
      ["an open whose order is on another child", "phoenix_open", perp.collateral, async () => [...(await steps.open(2, false)).slice(0, -1), (await steps.open(3, false)).at(-1)!], "phoenix_layout"],
      ["an open on someone else's account", "phoenix_open", perp.collateral, async () => (await steps.open(2, false)).map((i, n) => (n === 0 ? withAccount(i, 5, STRANGER) : i)), "phoenix_layout"],
      ["an open syncing from another parent", "phoenix_open", perp.collateral, async () => (await steps.open(2, false)).map((i, n) => (n === 0 ? withAccount(i, 4, OWN.traders[5]!) : i)), "phoenix_layout"],
      ["an open whose Ember deposit isn't what Phoenix deposits", "phoenix_open", perp.collateral, async () => (await steps.open(2, false)).map((i) => (i.programAddress.startsWith("EMBER") ? withData(i, Uint8Array.from([...i.data!.subarray(0, 8), ...u64(perp.collateral - 1n)])) : i)), "deposit_mismatch"],
      ["an open paying Ember from another USDC account", "phoenix_open", perp.collateral, async () => (await steps.open(2, false)).map((i) => (i.programAddress.startsWith("EMBER") ? withAccount(i, 4, PAYEE) : i)), "ember_accounts"],
      ["an open creating another token account", "phoenix_open", perp.collateral, async () => (await steps.open(2, false)).map((i) => (i.programAddress.startsWith("AToken") ? withAccount(i, 1, PAYEE) : i)), "token_account"],
      ["a close with an order that isn't reduce-only", "phoenix_close", 0n, async () => [(await steps.open(2, false)).at(-1)!, (await steps.close())[1]!], "phoenix_layout"],
      ["a close with a deposit", "phoenix_close", 0n, async () => [...await steps.close(), (await steps.open(2, false))[3]!], "phoenix_layout"],
      ["a close sweeping another child", "phoenix_close", 0n, async () => [(await steps.close(2))[0]!, (await steps.close(3))[1]!], "phoenix_layout"],
    ] as const)("refuses %s", async (_name, kind, amount, build, reason) => {
      const id = reserve("basket", amount || 1n, amount);
      expect(await code(signer().signAndSend(id, tx([...await build()]), as(kind)))).toBe("policy_denied");
      expect(lastReason()).toBe(reason);
      expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["another account than the member's wSOL account", () => ix.closeAccount(DESTINATION), "close_account"],
    ["to another destination", (w: string) => ix.closeAccount(w, { destination: STRANGER }), "close_account"],
    ["by another authority", (w: string) => ix.closeAccount(w, { authority: STRANGER }), "close_account"],
    ["with extra data", (w: string) => ix.closeAccount(w, { data: [9, 0] }), "token_instruction"],
  ] as const)("refuses a CloseAccount of %s", async (_name, build, reason) => {
    const id = reserve("basket", 1_100_000n);
    expect(await code(signer().signAndSend(id, tx([ix.routeV2(1_100_000n, OWN.wsol), build(OWN.wsol)]), as("gas")))).toBe("policy_denied");
    expect(lastReason()).toBe(reason);
  });

  it.each([
    ["an Ember deposit of another mint", "phoenix_open", () => ix.emberDeposit(1_000_000n, { mint: OTHER_MINT }), "not_usdc"],
    ["an Ember deposit owned by someone else", "phoenix_open", () => ix.emberDeposit(1_000_000n, { owner: STRANGER }), "ember_owner"],
    ["an Ember instruction that isn't a deposit", "phoenix_open", () => ix.emberDeposit(1_000_000n, { data: new Uint8Array(16) }), "ember_instruction"],
    ["a CreateOrder2 of another mint", "jupiter_order", () => ix.createOrder2(1_000_000n, { mint: OTHER_MINT }), "not_usdc"],
    ["a CreateOrder2 owned by someone else", "jupiter_order", () => ix.createOrder2(1_000_000n, { owner: STRANGER }), "jupiter_owner"],
    ["a CreateOrder2 sell", "jupiter_order", () => ix.createOrder2(1_000_000n, { isBuy: false }), "jupiter_instruction"],
    ["a swap from another mint", "gas", () => ix.routeV2(1_000_000n, OWN.wsol, { sourceMint: OTHER_MINT }), "swap_mints"],
    ["a swap into another mint", "gas", () => ix.routeV2(1_000_000n, OWN.wsol, { destinationMint: USDC_MINT }), "swap_mints"],
    ["a swap paying someone else's account", "gas", () => ix.routeV2(1_000_000n, DESTINATION), "swap_destination"],
    ["a swap by someone else", "gas", () => ix.routeV2(1_000_000n, OWN.wsol, { owner: STRANGER }), "swap_owner"],
    ["a Jupiter prediction instruction that isn't CreateOrder2", "jupiter_order", () => ix.jupiter(), "jupiter_instruction"],
    ["a basket's token account for another mint", "gas", () => ix.createTokenAccount({ mint: PHUSD_MINT, account: OWN.phusd, owner: MEMBER }), "mint_not_allowed"],
  ] as const)("refuses %s", async (_name, kind, build, reason) => {
    const id = reserve("basket", 5_000_000n);
    expect(await code(signer().signAndSend(id, tx([build()]), as(kind)))).toBe("policy_denied");
    expect(lastReason()).toBe(reason);
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("never lets a second concurrent call on one reservation reach Privy, release the amount or let it be spent twice", async () => {
    // A $20 basket confirmation, all of it reserved. A is in flight at Privy when B arrives.
    const id = reserve("basket", 20_000_000n);
    const confirmationId = storage.reservation(id)!.confirmationId;
    let finishA!: (value: { hash: string }) => void;
    privy.signAndSendTransaction.mockImplementationOnce(() => new Promise((resolve) => (finishA = resolve)));
    privy.signAndSendTransaction.mockRejectedValueOnce(httpError(400, "Transaction simulation failed"));
    const send = signer();
    const a = send.signAndSend(id, tx([ix.createOrder2(20_000_000n)]), as("jupiter_order"));
    const b = send.signAndSend(id, tx([ix.createOrder2(20_000_000n)]), as("jupiter_order"));

    expect(await code(b)).toBe("not_pending");
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(storage.reservation(id)?.state).toBe("signing");
    expect(storage.reserve(confirmationId, 20_000_000n, at)).toEqual({ ok: false, reason: "over_amount" });

    finishA({ hash: "5igA" });
    expect(await a).toMatchObject({ state: "sent", signature: "5igA" });
    expect(storage.reserve(confirmationId, 1n, at)).toEqual({ ok: false, reason: "over_amount" });
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
  });

  it("refuses a token account whose mint comes from a lookup table", async () => {
    const transaction = tx([ix.createTokenAccount(), ix.createOrder2(5_000_000n)], { lookupTable: true });
    expect(await code(signer().signAndSend(reserve("basket", 5_000_000n), transaction, as("jupiter_order")))).toBe("policy_denied");
    expect(logger.warn.mock.calls[0]?.[1]).toMatchObject({ reason: "lookup_table_mint" });
  });

  it("refuses a USDC transfer whose accounts come from a lookup table", async () => {
    const id = reserve("basket", 5_000_000n);
    expect(await code(signer().signAndSend(id, tx([ix.transferChecked(5_000_000n)], { lookupTable: true }), as("jupiter_order")))).toBe("policy_denied");
    expect(lastReason()).toBe("token_instruction");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("refuses something that isn't a transaction", async () => {
    const id = reserve("basket", 5_000_000n);
    expect(await code(signer().signAndSend(id, "bm90IGEgdHJhbnNhY3Rpb24=", as("jupiter_order")))).toBe("policy_denied");
  });

  it("refuses once the member pauses or loses the signer after reserving", async () => {
    const paused = reserve("basket", 5_000_000n);
    storage.setPaused(HANDLE, true, at);
    expect(await code(signer().signAndSend(paused, tx([ix.createOrder2(1_000_000n)]), as("jupiter_order")))).toBe("policy_denied");
    storage.setPaused(HANDLE, false, at);
    const removed = reserve("basket", 5_000_000n, 1_000_000n);
    storage.setSigner(HANDLE, "none", at);
    expect(await code(signer().signAndSend(removed, tx([ix.createOrder2(1_000_000n)]), as("jupiter_order")))).toBe("policy_denied");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("needs a pending reservation", async () => {
    const id = reserve("basket", 5_000_000n);
    storage.claim(id);
    storage.settle(id, "rejected", at);
    expect(await code(signer().signAndSend(id, tx([ix.createOrder2(1_000_000n)]), as("jupiter_order")))).toBe("not_pending");
    expect(await code(signer().signAndSend(9999, tx([ix.createOrder2(1_000_000n)]), as("jupiter_order")))).toBe("not_pending");
  });

  it.each([
    [403, "Transaction denied by policy", "policy_denied", "rejected"],
    [400, "Policy violation", "policy_denied", "rejected"],
    [400, "Transaction simulation failed", "rejected", "rejected"],
    [429, "Too many requests", "rejected", "rejected"],
    [408, "Request timeout", "ambiguous", "ambiguous"],
    [409, "Idempotent request in progress", "ambiguous", "ambiguous"],
    [500, "Internal error", "ambiguous", "ambiguous"],
    [503, "Unavailable", "ambiguous", "ambiguous"],
  ] as const)("maps Privy %s %s to %s and settles it %s", async (status, message, expected, state) => {
    const id = reserve("basket", 5_000_000n);
    privy.signAndSendTransaction.mockRejectedValueOnce(httpError(status, message));
    expect(await code(signer().signAndSend(id, tx([ix.createOrder2(1_000_000n)]), as("jupiter_order")))).toBe(expected);
    expect(storage.reservation(id)?.state).toBe(state);
  });

  it("never retries an ambiguous failure, and keeps its amount", async () => {
    const id = reserve("basket", 5_000_000n);
    privy.signAndSendTransaction.mockRejectedValueOnce(new Error("socket hang up"));
    const send = signer();
    expect(await code(send.signAndSend(id, tx([ix.createOrder2(1_000_000n)]), as("jupiter_order")))).toBe("ambiguous");
    expect(await code(send.signAndSend(id, tx([ix.createOrder2(1_000_000n)]), as("jupiter_order")))).toBe("not_pending");
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(storage.reservation(id)?.state).toBe("ambiguous");
    expect(storage.reserve(storage.reservation(id)!.confirmationId, 1n, at)).toEqual({ ok: false, reason: "over_amount" });
  });

  it("logs nothing secret", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const send = createSigner({ storage, privy: privy.sdk, authorizationKey: KEY });
      const transaction = tx([ix.otherMintTransfer(1n)]);
      await code(send.signAndSend(reserve("basket", 5_000_000n), transaction, as("jupiter_order")));
      privy.signAndSendTransaction.mockRejectedValueOnce(httpError(500, `boom ${KEY}`));
      const failing = tx([ix.createOrder2(1_000_000n)]);
      await code(send.signAndSend(reserve("basket", 5_000_000n, 1_000_000n), failing, as("jupiter_order")));
      const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
      expect(logged).not.toBe("[]");
      for (const secret of [KEY, transaction, failing, "boom"]) expect(logged).not.toContain(secret);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("payment signing", () => {
  const amount = 5_000_000n;
  const recipientAta = associatedTokenAccount(PAYEE, USDC_MINT);
  const commitment = "b".repeat(64);
  const opts = { sponsor: false, step: { kind: "payment", walletId: WALLET_ID, commitment } } as const;
  const memo: Instruction = {
    programAddress: address(MEMO_V2_PROGRAM),
    accounts: [{ address: MEMBER, role: AccountRole.READONLY_SIGNER }],
    data: Buffer.from(PAYMENT_MEMO_PREFIX + commitment),
  };
  const hold = () => reserve("payment", amount);
  const transfer = async (micros = amount) => ix.transferChecked(micros, { destination: await recipientAta, reference: null });

  it.each([true, false])("sends a canonical payment once with recipient ATA creation %s", async (needsAta) => {
    const id = hold();
    const built = await buildUsdcTransaction({
      id: "payment", cluster: "mainnet-beta", payerAddress: MEMBER, payeeAddress: PAYEE, amountCents: amount / 10_000n,
    }, { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 10n }, needsAta);
    const settings = { ...opts, sponsor: !needsAta, step: { ...opts.step, commitment: built.commitment } };
    const send = signer();
    const first = await send.signAndSend(id, built.unsignedTxBase64, settings);
    expect(first).toMatchObject({ state: "sent", signature: "5igSig" });
    expect(await code(send.signAndSend(id, built.unsignedTxBase64, settings))).toBe("not_pending");
    expect(privy.signAndSendTransaction).toHaveBeenCalledExactlyOnceWith(WALLET_ID, {
      caip2: walletConfig.caip2, transaction: built.unsignedTxBase64, sponsor: !needsAta,
      reference_id: first.idempotencyKey, idempotency_key: first.idempotencyKey,
      authorization_context: { authorization_private_keys: [KEY] },
    });
    expect(first.idempotencyKey).toMatch(UUID);
  });

  it("rejects an attempt to sponsor a payment with an ATA creation instruction", async () => {
    const built = await buildUsdcTransaction({
      id: "payment", cluster: "mainnet-beta", payerAddress: MEMBER, payeeAddress: PAYEE, amountCents: amount / 10_000n,
    }, { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 10n }, true);
    expect(await code(signer().signAndSend(hold(), built.unsignedTxBase64, {
      sponsor: true, step: { ...opts.step, commitment: built.commitment },
    }))).toBe("policy_denied");
    expect(lastReason()).toBe("sponsored_ata_creation");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("allows accountless compute-budget instructions within the existing price limit", async () => {
    const budget = { ...ix.computeUnitPrice(1n), accounts: [] };
    expect(await signer().signAndSend(hold(), tx([budget, await transfer(), memo]), opts)).toMatchObject({ state: "sent" });
  });

  it.each([
    ["wrong destination", async (t) => [withAccount(t, 2, DESTINATION), memo], "token_instruction"],
    ["wrong mint", async (t) => [withAccount(t, 1, OTHER_MINT), memo], "token_instruction"],
    ["wrong source", async (t) => [withAccount(t, 0, DESTINATION), memo], "token_instruction"],
    ["wrong authority", async () => [ix.transferChecked(amount, { authority: STRANGER, destination: await recipientAta, reference: null }), memo], "token_instruction"],
    ["wrong decimals", async (t) => [withData(t, Uint8Array.of(...t.data!.slice(0, 9), 7)), memo], "token_instruction"],
    ["over amount", async () => [await transfer(amount + 1n), memo], "over_amount"],
    ["zero amount", async () => [await transfer(0n), memo], "over_amount"],
    ["plain Transfer", async (t) => [withData(t, Uint8Array.of(3, ...u64(amount))), memo], "token_instruction"],
    ["Token-2022", async (t) => [{ ...t, programAddress: address(TOKEN_2022_PROGRAM) }, memo], "program_not_allowed"],
    ["System transfer", async (t) => [ix.system(), t, memo], "program_not_allowed"],
    ["an extra venue instruction", async (t) => [ix.jupiter(), t, memo], "program_not_allowed"],
    ["duplicate transfer", async (t) => [t, t, memo], "token_instruction"],
    ["duplicate memo", async (t) => [t, memo, memo], "payment_memo"],
    ["missing memo", async (t) => [t], "payment_instructions"],
    ["mismatched memo", async (t) => [t, withData(memo, Buffer.from(PAYMENT_MEMO_PREFIX + "a".repeat(64)))], "payment_memo"],
    ["another wallet's ATA creation", async (t) => [ix.createTokenAccount({ owner: STRANGER, account: await recipientAta }), t, memo], "associated_token_instruction"],
    ["a second signer", async (t) => [
      t, { ...memo, accounts: [...memo.accounts!, { address: STRANGER, role: AccountRole.READONLY_SIGNER }] },
    ], "payment_signer"],
  ] satisfies Array<[string, (t: Instruction) => Promise<Instruction[]>, string]>)(
    "refuses %s", async (_name, instructions, reason) => {
      expect(await code(signer().signAndSend(hold(), tx(await instructions(await transfer())), opts))).toBe("policy_denied");
      expect(lastReason()).toBe(reason);
      expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    },
  );

  it("refuses lookup tables, self-pay, and a signer paused after the payment was reserved", async () => {
    const instructions = [await transfer(), memo];
    expect(await code(signer().signAndSend(hold(), tx(instructions, { lookupTable: true }), opts))).toBe("policy_denied");
    expect(lastReason()).toBe("lookup_tables");
    expect(await code(signer().signAndSend(reserve("payment", amount, amount, "self-pay", MEMBER), tx(instructions), opts)))
      .toBe("policy_denied");
    expect(lastReason()).toBe("self_pay");
    const id = hold();
    storage.setPaused(HANDLE, true, at);
    expect(await code(signer().signAndSend(id, tx(instructions), opts))).toBe("policy_denied");
    expect(lastReason()).toBe("paused_or_unknown");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("does not use a basket confirmation for payment or hand back a signed payment wire", async () => {
    const wire = tx([await transfer(), memo]);
    expect(await code(signer().signAndSend(reserve("basket", amount), wire, opts))).toBe("policy_denied");
    expect(await code(signer().signOnly(hold(), wire, { kind: "jupiter_order" }))).toBe("policy_denied");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    expect(privy.signTransaction).not.toHaveBeenCalled();
  });
});

describe("signOnly", () => {
  it("returns the signed transaction and keeps the amount as sent", async () => {
    const id = reserve("basket", 5_000_000n);
    const transaction = tx([ix.createOrder2(5_000_000n)]);
    const { reservation, signedTransaction } = await signer().signOnly(id, transaction, { kind: "jupiter_order" });
    expect(signedTransaction).toBe(transaction);
    expect(reservation.state).toBe("sent");
  });

  it("calls signTransaction with no caip2 or sponsor, keyed by the reservation's UUID", async () => {
    const id = reserve("basket", 5_000_000n);
    const transaction = tx([ix.createOrder2(5_000_000n)]);
    await signer().signOnly(id, transaction, { kind: "jupiter_order" });
    expect(privy.signTransaction).toHaveBeenCalledWith(WALLET_ID, {
      transaction,
      idempotency_key: storage.reservation(id)!.idempotencyKey,
      authorization_context: { authorization_private_keys: [KEY] },
    });
  });

  it("gives the amount back when Privy fails, since nothing was broadcast", async () => {
    const id = reserve("basket", 5_000_000n);
    privy.signTransaction.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await code(signer().signOnly(id, tx([ix.createOrder2(5_000_000n)]), { kind: "jupiter_order" }))).toBe("rejected");
    expect(storage.reservation(id)?.state).toBe("rejected");
  });

  it("refuses an over-amount transfer", async () => {
    const id = reserve("basket", 5_000_000n);
    expect(await code(signer().signOnly(id, tx([ix.createOrder2(5_000_001n)]), { kind: "jupiter_order" }))).toBe("policy_denied");
    expect(privy.signTransaction).not.toHaveBeenCalled();
  });
});

describe("swapToSol", () => {
  it("swaps exactly the reserved USDC into the member's own SOL through Privy's Swap action", async () => {
    const id = reserve("basket", 5_000_000n, 1_100_000n);
    const { reservation, actionId } = await signer().swapToSol(id, { slippageBps: 100 });
    expect(actionId).toBe("action_swap");
    expect(reservation.state).toBe("sent");
    const key = storage.reservation(id)!.idempotencyKey;
    expect(privy.swapExecute).toHaveBeenCalledWith(WALLET_ID, {
      source: { caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", asset_address: USDC_MINT },
      destination: { asset_address: "native" },
      base_amount: "1100000",
      amount_type: "exact_input",
      slippage_bps: 100,
      reference_id: key,
      idempotency_key: key,
      authorization_context: { authorization_private_keys: [KEY] },
    });
  });

  it("never swaps on a zero reservation, and settles a Privy timeout as ambiguous", async () => {
    expect(await code(signer().swapToSol(reserve("basket", 1_000_000n, 0n, `close:${Math.random()}`), { slippageBps: 100 }))).toBe("policy_denied");
    privy.swapExecute.mockRejectedValueOnce(new Error("timeout"));
    const id = reserve("basket", 1_000_000n);
    expect(await code(signer().swapToSol(id, { slippageBps: 100 }))).toBe("ambiguous");
    expect(storage.reservation(id)?.state).toBe("ambiguous");
  });
});

describe("close steps", () => {
  /** A close confirmation (ref close:…) and one zero reservation on it. */
  const closeReservation = () => reserve("basket", 1n, 0n, `close:${Math.random()}`);

  it("signs a Jupiter sale and a claim on a close's zero reservations, one per leg", async () => {
    const { id } = storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "close:7", amountMicros: 1n, eventId: "e-close", at });
    const sale = storage.reserve(id, 0n, at);
    const claim = storage.reserve(id, 0n, at);
    if (!sale.ok || !claim.ok) throw new Error("A close takes one zero reservation per leg");
    await signer().signOnly(sale.reservation.id, tx([ix.computeBudget(), ix.createOrder2(0n, { isBuy: false })]), { kind: "jupiter_sell" });
    await signer().signOnly(claim.reservation.id, tx([ix.computeBudget(), ix.jupiter()]), { kind: "jupiter_claim" });
    expect(storage.reservation(sale.reservation.id)?.state).toBe("sent");
    expect(storage.reservation(claim.reservation.id)?.state).toBe("sent");
  });

  it("still takes one zero reservation on anything that isn't a close", () => {
    const { id } = storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "offer-1", amountMicros: 5_000_000n, eventId: "e-open", at });
    expect(storage.reserve(id, 0n, at).ok).toBe(true);
    expect(storage.reserve(id, 0n, at)).toEqual({ ok: false, reason: "zero_taken" });
  });

  it.each([
    ["a buy", "jupiter_sell", () => [ix.createOrder2(0n)], "jupiter_instruction"],
    ["a sale that deposits", "jupiter_sell", () => [ix.createOrder2(1n, { isBuy: false })], "jupiter_instruction"],
    ["someone else's sale", "jupiter_sell", () => [ix.createOrder2(0n, { isBuy: false, owner: STRANGER })], "jupiter_owner"],
    ["an order as a claim", "jupiter_claim", () => [ix.createOrder2(0n, { isBuy: false })], "jupiter_instruction"],
    ["a swap in a sale", "jupiter_sell", () => [ix.createOrder2(0n, { isBuy: false }), ix.routeV2(1n, OWN.wsol)], "instruction_for_step"],
    ["two claims", "jupiter_claim", () => [ix.jupiter(), ix.jupiter()], "step_instructions"],
  ] as const)("refuses %s", async (_name, kind, build, reason) => {
    expect(await code(signer().signOnly(closeReservation(), tx([...build()]), { kind }))).toBe("policy_denied");
    expect(lastReason()).toBe(reason);
  });

  it("never signs a sale or claim against money", async () => {
    expect(await code(signer().signOnly(reserve("basket", 5_000_000n), tx([ix.createOrder2(0n, { isBuy: false })]), { kind: "jupiter_sell" })))
      .toBe("policy_denied");
    expect(lastReason()).toBe("zero_reservation_step");
  });

  it("signs a Phoenix cross withdraw to USDC on a close's zero reservation", async () => {
    const keys = { ...KEYS, withdrawQueue: "3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K" };
    const ixs = await withdrawInstructions({ member: MEMBER, keys, amount: 9_563_264n });
    const id = closeReservation();
    await signer().signAndSend(id, tx([ix.computeBudget(), ...ixs]), as("phoenix_withdraw"));
    expect(storage.reservation(id)?.state).toBe("sent");
  });
});
