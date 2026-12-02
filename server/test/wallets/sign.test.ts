import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { associatedTokenAccount, createSigner, SignError, type SignErrorCode } from "../../src/wallets/sign.ts";
import { WalletStorage, type ConfirmationKind } from "../../src/wallets/storage.ts";
import { walletConfig } from "../../src/wallets/config.ts";
import { PHUSD_MINT, USDC_MINT, WSOL_MINT } from "../../src/wallets/policy.ts";
import { DESTINATION, fakePrivy, HANDLE, httpError, ix, MEMBER, OTHER_MINT, PAYEE, STRANGER, tx, WALLET_ID } from "./helpers.ts";

const KEY = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg-test-only-not-a-key";
const at = Date.now();

let db: DatabaseSync;
let storage: WalletStorage;
let privy: ReturnType<typeof fakePrivy>;
let logger: { warn: ReturnType<typeof vi.fn<(...args: unknown[]) => void>> };

function reserve(kind: ConfirmationKind, confirmed: bigint, amount = confirmed, ref = `${kind}-1`): number {
  const { id } = storage.recordConfirmation({ handle: HANDLE, kind, ref, amountMicros: confirmed, eventId: `e${Math.random()}`, at });
  const result = storage.reserve(id, amount, at);
  if (!result.ok) throw new Error(result.reason);
  return result.reservation.id;
}

const signer = () => createSigner({ storage, privy: privy.sdk, authorizationKey: KEY, logger, now: () => at + 7 });
/** A share pays the split payer's USDC account, which the test transfers name as DESTINATION. */
const share = { sponsor: true, usdcDestination: DESTINATION };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let wsol: string;

/** The refusal each case in the table should hit, so a case can't pass for the wrong reason. */
function reasonOf(kind: string, name: string): string {
  if (name.includes("share closing")) return "token_instruction";
  if (name.includes("venue") || name.includes("in a share")) return "share_instruction";
  if (name.includes("token account for another mint")) return "mint_not_allowed";
  if (name.includes("plain Create") || name.includes("RecoverNested")) return "associated_token_instruction";
  if (name.includes("unit price")) return "compute_unit_price";
  if (name.includes("ComputeBudget")) return "compute_budget_instruction";
  if (name.includes("non-USDC") || name.includes("decimals")) return "not_usdc";
  if (name.includes("Approve")) return "token_instruction";
  if (name.includes("Token-2022")) return "token_2022";
  if (name.includes("System")) return "program_not_allowed";
  return kind === "share" || name.includes("over-amount") ? "over_amount" : "unknown";
}

async function code(work: Promise<unknown>): Promise<SignErrorCode> {
  const error = await work.then(() => undefined, (e: unknown) => e);
  if (!(error instanceof SignError)) throw new Error(`expected a SignError, got ${String(error)}`);
  return error.code;
}

beforeEach(async () => {
  wsol = await associatedTokenAccount(MEMBER, WSOL_MINT);
  db = new DatabaseSync(":memory:");
  storage = new WalletStorage(db);
  storage.saveMember({ handle: HANDLE, privyUserId: "did:privy:member", walletId: WALLET_ID, address: MEMBER }, at);
  storage.setSigner(HANDLE, "active", at);
  privy = fakePrivy();
  logger = { warn: vi.fn<(...args: unknown[]) => void>() };
});
afterEach(() => db.close());

describe("signAndSend", () => {
  it("sends a share's exact USDC transfer from the reservation's member wallet, once", async () => {
    const id = reserve("share", 46_000_000n);
    const transaction = tx([ix.computeBudget(), ix.transferChecked(46_000_000n)]);
    const settled = await signer().signAndSend(id, transaction, share);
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
    const ids = [reserve("basket", 2_000_000n, 1_000_000n), reserve("basket", 2_000_000n, 1_000_000n)];
    const send = signer();
    for (const id of ids) await send.signAndSend(id, tx([ix.phoenix()]), { sponsor: true });
    const keys = privy.signAndSendTransaction.mock.calls.map(([, input]) => (input as { idempotency_key: string }).idempotency_key);
    expect(keys).toEqual(ids.map((id) => storage.reservation(id)!.idempotencyKey));
    expect(new Set(keys).size).toBe(2);
    for (const [i, key] of keys.entries()) {
      expect(key).toMatch(UUID);
      expect(key).not.toContain(`reservation-${ids[i]}`);
    }
  });

  it("sends a basket leg through venue programs with USDC moves at most the reservation", async () => {
    const id = reserve("basket", 10_000_000n, 5_000_000n);
    await signer().signAndSend(id, tx([ix.computeBudget(), ix.phoenix(), ix.createOrder2(2_000_000n), ix.transferChecked(3_000_000n)]), { sponsor: false });
    expect(storage.reservation(id)?.state).toBe("sent");
  });

  it("counts Ember deposits, CreateOrder2 deposits and swap inputs against the reservation", async () => {
    const open = [ix.createTokenAccount({ mint: PHUSD_MINT }), ix.emberDeposit(4_000_000n), ix.phoenix()];
    const swap = [ix.createTokenAccount({ mint: WSOL_MINT }), ix.routeV2(1_100_000n, wsol), ix.closeAccount(wsol)];
    const send = signer();
    for (const [amount, instructions] of [[4_000_000n, open], [5_000_000n, [ix.createOrder2(5_000_000n)]], [1_100_000n, swap]] as const) {
      const exact = reserve("basket", amount, amount, `exact-${amount}`);
      await send.signAndSend(exact, tx([...instructions]), { sponsor: true });
      expect(storage.reservation(exact)?.state).toBe("sent");
      const under = reserve("basket", amount, amount - 1n, `under-${amount}`);
      expect(await code(send.signAndSend(under, tx([...instructions]), { sponsor: true }))).toBe("policy_denied");
      expect(logger.warn.mock.lastCall?.[1]).toMatchObject({ reason: "over_amount" });
    }
  });

  it("lets a zero reservation sign Phoenix onboarding and nothing that moves USDC", async () => {
    const { id: confirmationId } = storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "basket-0", amountMicros: 5_000_000n, eventId: "e-zero", at });
    const zero = storage.reserve(confirmationId, 0n, at);
    if (!zero.ok) throw new Error(zero.reason);
    await signer().signOnly(zero.reservation.id, tx([ix.computeBudget(), ix.phoenix(), ix.phoenix()]));
    expect(storage.reservation(zero.reservation.id)?.state).toBe("sent");
    expect(storage.reserve(confirmationId, 0n, at)).toEqual({ ok: false, reason: "zero_taken" });

    for (const instruction of [ix.emberDeposit(1n), ix.createOrder2(1n), ix.transferChecked(1n)]) {
      const fresh = storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: `z-${Math.random()}`, amountMicros: 5_000_000n, eventId: `e${Math.random()}`, at });
      const reserved = storage.reserve(fresh.id, 0n, at);
      if (!reserved.ok) throw new Error(reserved.reason);
      expect(await code(signer().signOnly(reserved.reservation.id, tx([ix.phoenix(), instruction])))).toBe("policy_denied");
      expect(logger.warn.mock.lastCall?.[1]).toMatchObject({ reason: "over_amount" });
    }
  });

  it.each([
    ["a share transfer short of the share", "share", 46_000_000n, () => [ix.transferChecked(45_000_000n)]],
    ["a share transfer over the share", "share", 46_000_000n, () => [ix.transferChecked(46_000_001n)]],
    ["a share with no transfer", "share", 46_000_000n, () => [ix.computeBudget()]],
    ["an over-amount basket transfer", "basket", 5_000_000n, () => [ix.transferChecked(3_000_000n), ix.transferChecked(2_000_001n)]],
    ["a non-USDC transfer", "share", 5_000_000n, () => [ix.otherMintTransfer(5_000_000n)]],
    ["a USDC transfer with the wrong decimals", "share", 5_000_000n, () => [ix.transferChecked(5_000_000n, { decimals: 9 })]],
    ["an SPL Approve", "basket", 5_000_000n, () => [ix.approve()]],
    ["a Token-2022 instruction", "basket", 5_000_000n, () => [ix.token2022Transfer()]],
    ["a System instruction", "basket", 5_000_000n, () => [ix.system()]],
    ["a share with a Phoenix venue instruction", "share", 5_000_000n, () => [ix.phoenix(), ix.transferChecked(5_000_000n)]],
    ["a share with a Jupiter venue instruction", "share", 5_000_000n, () => [ix.transferChecked(5_000_000n), ix.createOrder2(1n)]],
    ["a share closing a token account", "share", 5_000_000n, () => [ix.transferChecked(5_000_000n), ix.closeAccount(DESTINATION)]],
    ["a System instruction in a share", "share", 5_000_000n, () => [ix.system(), ix.transferChecked(5_000_000n)]],
    ["a share's token account for another mint", "share", 5_000_000n, () => [ix.createTokenAccount({ mint: OTHER_MINT }), ix.transferChecked(5_000_000n)]],
    ["a basket's token account for another mint", "basket", 5_000_000n, () => [ix.createTokenAccount({ mint: OTHER_MINT }), ix.phoenix()]],
    ["an Associated Token plain Create", "basket", 5_000_000n, () => [ix.createTokenAccount({ data: [0] }), ix.phoenix()]],
    ["an Associated Token plain Create with no data", "share", 5_000_000n, () => [ix.createTokenAccount({ data: [] }), ix.transferChecked(5_000_000n)]],
    ["an Associated Token RecoverNested", "basket", 5_000_000n, () => [ix.createTokenAccount({ data: [2] })]],
    ["a compute unit price over the cap", "basket", 5_000_000n, () => [ix.computeUnitPrice(walletConfig.maxComputeUnitPriceMicroLamports + 1n), ix.phoenix()]],
    ["a share's compute unit price over the cap", "share", 5_000_000n, () => [ix.computeUnitPrice(2n ** 63n), ix.transferChecked(5_000_000n)]],
    ["an unknown ComputeBudget instruction", "basket", 5_000_000n, () => [{ ...ix.computeBudget(), data: new Uint8Array([9]) }, ix.phoenix()]],
  ] as const)("refuses %s without calling Privy and gives the amount back", async (_name, kind, amount, build) => {
    const id = reserve(kind, amount);
    expect(await code(signer().signAndSend(id, tx([...build()]), kind === "share" ? share : { sponsor: true }))).toBe("policy_denied");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    expect(storage.reservation(id)?.state).toBe("rejected");
    expect(logger.warn.mock.calls[0]?.[1]).toMatchObject({ reason: reasonOf(kind, _name) });
  });

  it("sends a share that creates the payee's USDC account and bids within the compute unit price cap", async () => {
    const id = reserve("share", 46_000_000n);
    const transaction = tx([ix.computeUnitPrice(walletConfig.maxComputeUnitPriceMicroLamports), ix.createTokenAccount(), ix.transferChecked(46_000_000n)]);
    expect(await signer().signAndSend(id, transaction, share)).toMatchObject({ state: "sent", settledAt: at + 7 });
  });

  it("refuses a share that pays anywhere but its expected destination, or names none", async () => {
    const transaction = tx([ix.transferChecked(46_000_000n)]);
    const send = signer();
    expect(await code(send.signAndSend(reserve("share", 46_000_000n), transaction, { sponsor: true, usdcDestination: PAYEE }))).toBe("policy_denied");
    expect(logger.warn.mock.lastCall?.[1]).toMatchObject({ reason: "wrong_destination" });
    const again = storage.recordConfirmation({ handle: HANDLE, kind: "share", ref: "share-2", amountMicros: 46_000_000n, eventId: "e-share-2", at });
    const reserved = storage.reserve(again.id, 46_000_000n, at);
    if (!reserved.ok) throw new Error(reserved.reason);
    expect(await code(send.signAndSend(reserved.reservation.id, transaction, { sponsor: true }))).toBe("policy_denied");
    expect(logger.warn.mock.lastCall?.[1]).toMatchObject({ reason: "no_destination" });
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ["another account than the member's wSOL account", () => ix.closeAccount(DESTINATION), "close_account"],
    ["to another destination", (w: string) => ix.closeAccount(w, { destination: STRANGER }), "close_account"],
    ["by another authority", (w: string) => ix.closeAccount(w, { authority: STRANGER }), "close_account"],
    ["with extra data", (w: string) => ix.closeAccount(w, { data: [9, 0] }), "token_instruction"],
  ] as const)("refuses a CloseAccount of %s", async (_name, build, reason) => {
    const id = reserve("basket", 1_100_000n);
    expect(await code(signer().signAndSend(id, tx([ix.routeV2(1_100_000n, wsol), build(wsol)]), { sponsor: true }))).toBe("policy_denied");
    expect(logger.warn.mock.lastCall?.[1]).toMatchObject({ reason });
  });

  it.each([
    ["an Ember deposit of another mint", () => ix.emberDeposit(1_000_000n, { mint: OTHER_MINT }), "not_usdc"],
    ["an Ember deposit owned by someone else", () => ix.emberDeposit(1_000_000n, { owner: STRANGER }), "ember_owner"],
    ["an Ember instruction that isn't a deposit", () => ix.emberDeposit(1_000_000n, { data: new Uint8Array(16) }), "ember_instruction"],
    ["a CreateOrder2 of another mint", () => ix.createOrder2(1_000_000n, { mint: OTHER_MINT }), "not_usdc"],
    ["a CreateOrder2 owned by someone else", () => ix.createOrder2(1_000_000n, { owner: STRANGER }), "jupiter_owner"],
    ["a CreateOrder2 sell", () => ix.createOrder2(1_000_000n, { isBuy: false }), "jupiter_instruction"],
    ["a swap from another mint", (w: string) => ix.routeV2(1_000_000n, w, { sourceMint: OTHER_MINT }), "swap_mints"],
    ["a swap into another mint", (w: string) => ix.routeV2(1_000_000n, w, { destinationMint: USDC_MINT }), "swap_mints"],
    ["a swap paying someone else's account", () => ix.routeV2(1_000_000n, DESTINATION), "swap_destination"],
    ["a swap by someone else", (w: string) => ix.routeV2(1_000_000n, w, { owner: STRANGER }), "swap_owner"],
    ["a Jupiter prediction instruction that isn't CreateOrder2", () => ix.jupiter(), "jupiter_instruction"],
  ] as const)("refuses %s", async (_name, build, reason) => {
    const id = reserve("basket", 5_000_000n);
    expect(await code(signer().signAndSend(id, tx([build(wsol)]), { sponsor: true }))).toBe("policy_denied");
    expect(logger.warn.mock.lastCall?.[1]).toMatchObject({ reason });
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
    const a = send.signAndSend(id, tx([ix.phoenix()]), { sponsor: true });
    const b = send.signAndSend(id, tx([ix.phoenix()]), { sponsor: true });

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
    const id = reserve("basket", 5_000_000n);
    const transaction = tx([ix.createTokenAccount(), ix.phoenix()], { lookupTable: true });
    expect(await code(signer().signAndSend(id, transaction, { sponsor: true }))).toBe("policy_denied");
    expect(logger.warn.mock.calls[0]?.[1]).toMatchObject({ reason: "lookup_table_mint" });
  });

  it("refuses a USDC transfer whose accounts come from a lookup table", async () => {
    const id = reserve("share", 5_000_000n);
    expect(await code(signer().signAndSend(id, tx([ix.transferChecked(5_000_000n)], { lookupTable: true }), share))).toBe("policy_denied");
    expect(logger.warn).toHaveBeenCalledWith("Bluff signing failed", { reservationId: id, code: "policy_denied", reason: "lookup_table_transfer" });
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("refuses something that isn't a transaction", async () => {
    const id = reserve("basket", 5_000_000n);
    expect(await code(signer().signAndSend(id, "bm90IGEgdHJhbnNhY3Rpb24=", { sponsor: true }))).toBe("policy_denied");
  });

  it("refuses once the member pauses or loses the signer after reserving", async () => {
    const paused = reserve("basket", 5_000_000n);
    storage.setPaused(HANDLE, true, at);
    expect(await code(signer().signAndSend(paused, tx([ix.phoenix()]), { sponsor: true }))).toBe("policy_denied");
    storage.setPaused(HANDLE, false, at);
    const removed = reserve("basket", 5_000_000n, 1_000_000n);
    storage.setSigner(HANDLE, "none", at);
    expect(await code(signer().signAndSend(removed, tx([ix.phoenix()]), { sponsor: true }))).toBe("policy_denied");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("needs a pending reservation", async () => {
    const id = reserve("basket", 5_000_000n);
    storage.claim(id);
    storage.settle(id, "rejected", at);
    expect(await code(signer().signAndSend(id, tx([ix.phoenix()]), { sponsor: true }))).toBe("not_pending");
    expect(await code(signer().signAndSend(9999, tx([ix.phoenix()]), { sponsor: true }))).toBe("not_pending");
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
    expect(await code(signer().signAndSend(id, tx([ix.phoenix()]), { sponsor: true }))).toBe(expected);
    expect(storage.reservation(id)?.state).toBe(state);
  });

  it("never retries an ambiguous failure, and keeps its amount", async () => {
    const id = reserve("basket", 5_000_000n);
    privy.signAndSendTransaction.mockRejectedValueOnce(new Error("socket hang up"));
    const send = signer();
    expect(await code(send.signAndSend(id, tx([ix.phoenix()]), { sponsor: true }))).toBe("ambiguous");
    expect(await code(send.signAndSend(id, tx([ix.phoenix()]), { sponsor: true }))).toBe("not_pending");
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(storage.reservation(id)?.state).toBe("ambiguous");
    expect(storage.reserve(storage.reservation(id)!.confirmationId, 1n, at)).toEqual({ ok: false, reason: "over_amount" });
  });

  it("logs nothing secret", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const send = createSigner({ storage, privy: privy.sdk, authorizationKey: KEY });
      const transaction = tx([ix.otherMintTransfer(1n)]);
      await code(send.signAndSend(reserve("basket", 5_000_000n), transaction, { sponsor: true }));
      privy.signAndSendTransaction.mockRejectedValueOnce(httpError(500, `boom ${KEY}`));
      const failing = tx([ix.phoenix()]);
      await code(send.signAndSend(reserve("basket", 5_000_000n, 1_000_000n), failing, { sponsor: true }));
      const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
      expect(logged).not.toBe("[]");
      for (const secret of [KEY, transaction, failing, "boom"]) expect(logged).not.toContain(secret);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("signOnly", () => {
  it("returns the signed transaction and keeps the amount as sent", async () => {
    const id = reserve("basket", 5_000_000n);
    const transaction = tx([ix.createOrder2(5_000_000n)]);
    const { reservation, signedTransaction } = await signer().signOnly(id, transaction);
    expect(signedTransaction).toBe(transaction);
    expect(reservation.state).toBe("sent");
  });

  it("calls signTransaction with no caip2 or sponsor, keyed by the reservation's UUID", async () => {
    const id = reserve("basket", 5_000_000n);
    const transaction = tx([ix.createOrder2(5_000_000n)]);
    await signer().signOnly(id, transaction);
    expect(privy.signTransaction).toHaveBeenCalledWith(WALLET_ID, {
      transaction,
      idempotency_key: storage.reservation(id)!.idempotencyKey,
      authorization_context: { authorization_private_keys: [KEY] },
    });
  });

  it("gives the amount back when Privy fails, since nothing was broadcast", async () => {
    const id = reserve("basket", 5_000_000n);
    privy.signTransaction.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await code(signer().signOnly(id, tx([ix.phoenix()])))).toBe("rejected");
    expect(storage.reservation(id)?.state).toBe("rejected");
  });

  it("refuses an over-amount transfer", async () => {
    const id = reserve("basket", 5_000_000n);
    expect(await code(signer().signOnly(id, tx([ix.transferChecked(5_000_001n)])))).toBe("policy_denied");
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

  it("never swaps for a share, and settles a Privy timeout as ambiguous", async () => {
    expect(await code(signer().swapToSol(reserve("share", 1_000_000n), { slippageBps: 100 }))).toBe("policy_denied");
    privy.swapExecute.mockRejectedValueOnce(new Error("timeout"));
    const id = reserve("basket", 1_000_000n);
    expect(await code(signer().swapToSol(id, { slippageBps: 100 }))).toBe("ambiguous");
    expect(storage.reservation(id)?.state).toBe("ambiguous");
  });
});
