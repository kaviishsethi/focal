import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSigner, SignError, type SignErrorCode } from "../../src/wallets/sign.ts";
import { WalletStorage, type ConfirmationKind } from "../../src/wallets/storage.ts";
import { walletConfig } from "../../src/wallets/config.ts";
import { fakePrivy, HANDLE, httpError, ix, MEMBER, OTHER_MINT, tx, WALLET_ID } from "./helpers.ts";

const KEY = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg-test-only-not-a-key";
const at = Date.now();

let db: DatabaseSync;
let storage: WalletStorage;
let privy: ReturnType<typeof fakePrivy>;
let logger: { warn: ReturnType<typeof vi.fn<(...args: unknown[]) => void>> };

function reserve(kind: ConfirmationKind, confirmed: bigint, amount = confirmed): number {
  const { id } = storage.recordConfirmation({ handle: HANDLE, kind, ref: `${kind}-1`, amountMicros: confirmed, eventId: `e${Math.random()}`, at });
  const result = storage.reserve(id, amount, at);
  if (!result.ok) throw new Error(result.reason);
  return result.reservation.id;
}

const signer = () => createSigner({ storage, privy: privy.sdk, authorizationKey: KEY, logger, now: () => at + 7 });

/** The refusal each case in the table should hit, so a case can't pass for the wrong reason. */
function reasonOf(kind: string, name: string): string {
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
  it("sends a share's exact USDC transfer from the reservation's member wallet, once", async () => {
    const id = reserve("share", 46_000_000n);
    const transaction = tx([ix.computeBudget(), ix.transferChecked(46_000_000n)]);
    const settled = await signer().signAndSend(id, transaction, { sponsor: true });
    expect(settled).toMatchObject({ state: "sent", signature: "5igSig" });
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(privy.signAndSendTransaction).toHaveBeenCalledWith(WALLET_ID, {
      caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      transaction,
      sponsor: true,
      idempotency_key: `bluff-reservation-${id}`,
      authorization_context: { authorization_private_keys: [KEY] },
    });
  });

  it("sends a basket leg through venue programs with USDC moves at most the reservation", async () => {
    const id = reserve("basket", 10_000_000n, 5_000_000n);
    await signer().signAndSend(id, tx([ix.computeBudget(), ix.phoenix(), ix.jupiter(), ix.transferChecked(5_000_000n)]), { sponsor: false });
    expect(storage.reservation(id)?.state).toBe("sent");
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
    ["a share with a Jupiter venue instruction", "share", 5_000_000n, () => [ix.transferChecked(5_000_000n), ix.jupiter()]],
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
    expect(await code(signer().signAndSend(id, tx([...build()]), { sponsor: true }))).toBe("policy_denied");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    expect(storage.reservation(id)?.state).toBe("rejected");
    expect(logger.warn.mock.calls[0]?.[1]).toMatchObject({ reason: reasonOf(kind, _name) });
  });

  it("sends a share that creates the payee's USDC account and bids within the compute unit price cap", async () => {
    const id = reserve("share", 46_000_000n);
    const transaction = tx([ix.computeUnitPrice(walletConfig.maxComputeUnitPriceMicroLamports), ix.createTokenAccount(), ix.transferChecked(46_000_000n)]);
    expect(await signer().signAndSend(id, transaction, { sponsor: true })).toMatchObject({ state: "sent", settledAt: at + 7 });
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
    expect(await code(signer().signAndSend(id, tx([ix.transferChecked(5_000_000n)], { lookupTable: true }), { sponsor: true }))).toBe("policy_denied");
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
    const id = reserve("share", 5_000_000n);
    const transaction = tx([ix.transferChecked(5_000_000n)]);
    const { reservation, signedTransaction } = await signer().signOnly(id, transaction);
    expect(signedTransaction).toBe(transaction);
    expect(reservation.state).toBe("sent");
    expect(privy.signTransaction).toHaveBeenCalledWith(WALLET_ID, expect.objectContaining({ transaction, idempotency_key: `bluff-reservation-${id}` }));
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
