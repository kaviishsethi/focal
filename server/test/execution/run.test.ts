// The live executor end to end, through the real guard and signer, with Privy, the chain and the
// venues stood in for (fakes.ts). Nothing here reaches Privy, an RPC or a venue.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getBase64Encoder, getTransactionDecoder, type Address } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventLeg } from "../../src/basket/index.ts";
import type { ExecutorOutcome } from "../../src/bot/executor.ts";
import { JUPITER_COSIGNER } from "../../src/execution/jupiter.ts";
import { traderAccount } from "../../src/execution/phoenix.ts";
import { LiveExecutor } from "../../src/execution/run.ts";
import type { LiveDeps } from "../../src/execution/run.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { PHUSD_MINT, USDC_MINT } from "../../src/wallets/policy.ts";
import { associatedTokenAccount, createSigner } from "../../src/wallets/sign.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { fakePrivy, httpError, PAYEE } from "../wallets/helpers.ts";
import { fakeChain, fakeJupiter, fakePhoenix, fakeQuotes, fakeSwap, now, paired, privySigns, TAKER } from "./fakes.ts";

const HANDLE = "+14155552671";
const WALLET_ID = "wallet_member";
const event = paired.legs.find((leg): leg is EventLeg => leg.kind === "event")!;

let dir: string;
let db: DatabaseSync;
let wallets: WalletStorage;
let execution: ExecutionStorage;
let privy: ReturnType<typeof fakePrivy>;
let chain: ReturnType<typeof fakeChain>;
let phoenix: ReturnType<typeof fakePhoenix>;
let jupiter: ReturnType<typeof fakeJupiter>;
let clock: number;
let deps: LiveDeps;
const logger = { warn: vi.fn(), info: vi.fn() };

function executor(override: Partial<LiveDeps> = {}) {
  deps = {
    db, wallets, execution, basket: () => paired, chain: chain.chain, phoenix, jupiter: jupiter.jupiter, swap: fakeSwap, quotes: fakeQuotes,
    splits: { isCurrentShare: vi.fn(() => true), markPaid: vi.fn(), request: vi.fn(() => undefined) },
    signer: createSigner({ storage: wallets, privy: privy.sdk, authorizationKey: "test-key", logger, now: () => clock }),
    now: () => clock, sleep: async (ms) => { clock += ms; }, logger,
    ...override,
  };
  return new LiveExecutor(deps);
}

function call(amountMicros = paired.maxLoss, eventId = `evt-${Math.random()}`) {
  const { id } = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "offer-1", amountMicros, eventId, at: clock });
  return { groupId: "g", offerId: "offer-1", handle: HANDLE, amountMicros, confirmationId: id };
}

/** A member who has traded before: SOL to spare, a Phoenix account and a PhUsd account. */
async function onboarded() {
  chain.state.lamports = [50_000_000n];
  chain.state.accounts.set(await traderAccount(TAKER, 0), new Uint8Array(8));
  chain.state.accounts.set(await associatedTokenAccount(TAKER, PHUSD_MINT), new Uint8Array(8));
}

const reserved = (confirmationId: number) =>
  db.prepare("SELECT amount_micros AS amount, state FROM money_reservations WHERE confirmation_id = ? ORDER BY id").all(confirmationId)
    .map((r) => ({ amount: BigInt(r.amount as number), state: String(r.state) }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bluff-run-"));
  db = new DatabaseSync(join(dir, "bluff.sqlite"));
  wallets = new WalletStorage(db);
  wallets.saveMember({ handle: HANDLE, privyUserId: "did:privy:m", walletId: WALLET_ID, address: TAKER }, now);
  wallets.setSigner(HANDLE, "active", now);
  execution = new ExecutionStorage(db);
  privy = fakePrivy();
  let sends = 0;
  privy.signAndSendTransaction.mockImplementation(async () => ({ hash: `sig-${++sends}` }));
  privy.signTransaction.mockImplementation(async (_wallet, input) => ({ signed_transaction: privySigns(input.transaction, TAKER) }));
  chain = fakeChain();
  // Fresh from setup: no SOL until the gas swap lands.
  chain.state.lamports = [0n, 50_000_000n];
  phoenix = fakePhoenix();
  jupiter = fakeJupiter(TAKER, () => event);
  clock = now;
  logger.warn.mockClear();
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("callBasket", () => {
  it("runs a first call in order, gas inside the called amount, and says so in one line", async () => {
    const basketCall = call();
    const outcome = await executor().callBasket(basketCall);
    expect(outcome.kind).toBe("done");
    const steps = execution.steps(basketCall.confirmationId);
    expect(steps.map((s) => [s.kind, s.landing])).toEqual([
      ["gas", "landed"], ["phoenix_onboard", "landed"], ["phoenix_open", "landed"], ["jupiter_order", "landed"],
    ]);
    const amounts = reserved(basketCall.confirmationId);
    expect(amounts.every((r) => r.state === "sent")).toBe(true);
    expect(amounts[1]!.amount).toBe(0n);
    expect(amounts.reduce((sum, r) => sum + r.amount, 0n)).toBeLessThanOrEqual(basketCall.amountMicros);
    expect(outcome.lines).toEqual([`about $${(Number(amounts[0]!.amount) / 1e6).toFixed(2)} of that went to sol for network fees. it stays yours.`]);
    // Two sponsored sends (swap, perp) and two signatures someone else broadcasts (onboarding, order).
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(2);
    expect(privy.signTransaction).toHaveBeenCalledTimes(2);
    expect(phoenix.sendRegister).toHaveBeenCalledTimes(1);
    const positions = execution.positions(HANDLE);
    expect(positions.map((p) => [p.venue, p.market, p.side, p.state])).toEqual([
      ["phoenix", "NVDA", "long", "open"], ["jupiter", event.marketId, "yes", "open"],
    ]);
    expect(positions[0]).toMatchObject({ childIndex: 1, spentMicros: amounts[2]!.amount });
    expect(positions[1]).toMatchObject({ spentMicros: 5_000_000n });
  });

  it("skips the swap and onboarding for a member who has traded before", async () => {
    await onboarded();
    const basketCall = call();
    expect(await executor().callBasket(basketCall)).toEqual({ kind: "done", lines: [] });
    expect(execution.steps(basketCall.confirmationId).map((s) => s.kind)).toEqual(["phoenix_open", "jupiter_order"]);
  });

  it("stops at the first rejected step: nothing after it is built or signed", async () => {
    // The swap goes through; Privy's simulation rejects the perp (an unfillable fill-or-kill).
    privy.signAndSendTransaction.mockResolvedValueOnce({ hash: "sig-gas" }).mockRejectedValueOnce(httpError(400, "Transaction simulation failed"));
    const basketCall = call();
    const outcome = await executor().callBasket(basketCall);
    expect(outcome.kind).toBe("failed");
    expect(outcome.lines?.[0]).toBe("didn't go through.");
    expect(outcome.lines?.[1]).toMatch(/^about \$1\.\d\d of that went to sol for network fees\. it stays yours\.$/);
    expect(jupiter.calls.filter((c) => c.path === "/orders")).toHaveLength(0);
    expect(execution.steps(basketCall.confirmationId).map((s) => [s.kind, s.landing])).toEqual([
      ["gas", "landed"], ["phoenix_onboard", "landed"], ["phoenix_open", "not_landed"],
    ]);
    expect(reserved(basketCall.confirmationId).map((r) => r.state)).toEqual(["sent", "sent", "rejected"]);
  });

  it("stops at an ambiguous step, keeps its amount, and never signs any step again", async () => {
    await onboarded();
    privy.signAndSendTransaction.mockRejectedValueOnce(httpError(503, "Unavailable"));
    const basketCall = call();
    const live = executor();
    const outcome = await live.callBasket(basketCall);
    expect(outcome).toEqual({ kind: "ambiguous", lines: [
      "not sure about long nvda $4.92 yet. checking.",
      "yes on nvda hits $176 by dec 31 $5 didn't go through. nothing moved on it.",
    ] });
    expect(reserved(basketCall.confirmationId).map((r) => r.state)).toEqual(["ambiguous"]);
    expect(jupiter.calls.filter((c) => c.path === "/orders")).toHaveLength(0);
    // The same confirmation again (a redelivered event): reported, never re-run.
    expect(await live.callBasket(basketCall)).toEqual({ kind: "ambiguous" });
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(reserved(basketCall.confirmationId)).toHaveLength(1);
  });

  it("reports a partial basket plainly: which legs went in and which didn't", async () => {
    await onboarded();
    jupiter = fakeJupiter(TAKER, () => event, { "POST /orders": () => ({ kind: "response", status: 400, body: { message: "Minimum order is $5" } }) });
    const basketCall = call();
    const outcome = await executor().callBasket(basketCall);
    expect(outcome).toEqual({
      kind: "done",
      lines: ["long nvda $4.92 went in.", "yes on nvda hits $176 by dec 31 $5 didn't go through. nothing moved on it."],
    });
    // The order's $5 is back: refused before anything was signed.
    expect(reserved(basketCall.confirmationId).map((r) => r.state)).toEqual(["sent", "rejected"]);
    expect(privy.signTransaction).not.toHaveBeenCalled();
  });

  it("puts Jupiter's signature back when Privy's copy drops it, and never sends a different message", async () => {
    await onboarded();
    privy.signTransaction.mockImplementation(async (_wallet, input) => ({ signed_transaction: privySigns(input.transaction, TAKER, { dropJupiter: true }) }));
    expect((await executor().callBasket(call())).kind).toBe("done");
    const executed = jupiter.calls.find((c) => c.path === "/execute")!.body as { signedTransaction: string };
    const { signatures } = getTransactionDecoder().decode(getBase64Encoder().encode(executed.signedTransaction));
    expect(signatures[JUPITER_COSIGNER as Address]).toBeTruthy();
    expect(signatures[TAKER as Address]?.every((b) => b === 7)).toBe(true);
  });

  it("stops before signing a Jupiter build that pays less than the requote", async () => {
    await onboarded();
    // Jupiter quotes half the payout the requote expects.
    jupiter = fakeJupiter(TAKER, () => ({ ...event, estimatedPayout: event.estimatedPayout / 2n }));
    const outcome = await executor().callBasket(call());
    expect(outcome.lines).toEqual(["long nvda $4.92 went in.", "yes on nvda hits $176 by dec 31 $5 didn't go through. nothing moved on it."]);
    expect(privy.signTransaction).not.toHaveBeenCalled();
  });

  it("says more than they've got, and too small with the least amount that fits, before reserving anything", async () => {
    chain.state.usdc = 1_000_000n;
    const poor = call();
    expect(await executor().callBasket(poor)).toEqual({ kind: "insufficient_funds" });
    chain.state.usdc = 100_000_000n;
    chain.state.lamports = [0n];
    const small = call(6_000_000n);
    const outcome: ExecutorOutcome = await executor().callBasket(small);
    expect(outcome).toMatchObject({ kind: "below_minimum" });
    expect(reserved(poor.confirmationId)).toEqual([]);
    expect(reserved(small.confirmationId)).toEqual([]);
  });
});

describe("payShare", () => {
  const reference = "8HjW4mR2vY1cK5nLqT7eXzA3bD9fG6hJ2kM4pS8uV1wQ";

  function share(override: Partial<LiveDeps["splits"]> = {}) {
    const splits = {
      request: vi.fn(() => ({
        reference, splitId: "s", revision: 2, groupId: "g", memberId: HANDLE, inChat: true, recipient: PAYEE, amount: 46_000_000n,
        mint: USDC_MINT, createdAt: now, voidedAt: null, messageId: "m", confirmedAt: now, paidAt: null,
      })),
      isCurrentShare: vi.fn(() => true),
      markPaid: vi.fn(),
      ...override,
    };
    const { id } = wallets.recordConfirmation({ handle: HANDLE, kind: "share", ref: `${reference}#2`, amountMicros: 46_000_000n, eventId: `e${Math.random()}`, at: clock });
    return { splits, payment: { groupId: "g", reference, revision: 2, handle: HANDLE, amountMicros: 46_000_000n, confirmationId: id } };
  }

  it("pays exactly the share to the split payer's USDC account and marks it paid", async () => {
    const { splits, payment } = share();
    expect(await executor({ splits }).payShare(payment)).toEqual({ kind: "done" });
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(splits.markPaid).toHaveBeenCalledWith(reference, expect.any(Number));
    expect(reserved(payment.confirmationId)).toEqual([{ amount: 46_000_000n, state: "sent" }]);
  });

  it("checks the share is current and reserves it in one BEGIN IMMEDIATE, so a correction can't land in between", async () => {
    const other = new DatabaseSync(join(dir, "bluff.sqlite"));
    other.exec("PRAGMA busy_timeout = 0");
    let blocked: unknown;
    const { splits, payment } = share({
      isCurrentShare: vi.fn(() => {
        expect(db.isTransaction).toBe(true);
        // A correction from another connection can't write while the check holds the lock.
        try {
          other.exec("BEGIN IMMEDIATE");
          other.exec("ROLLBACK");
        } catch (error) {
          blocked = error;
        }
        return true;
      }),
    });
    expect(await executor({ splits }).payShare(payment)).toEqual({ kind: "done" });
    expect(String(blocked)).toMatch(/locked|busy/i);
    other.close();
  });

  it("refuses a share a correction made stale, without reserving or signing", async () => {
    const { splits, payment } = share({ isCurrentShare: vi.fn(() => false) });
    expect(await executor({ splits }).payShare(payment)).toEqual({ kind: "failed" });
    expect(reserved(payment.confirmationId)).toEqual([]);
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("says ambiguous when Privy's answer never comes, and keeps the share taken", async () => {
    privy.signAndSendTransaction.mockRejectedValueOnce(new Error("socket hang up"));
    const { splits, payment } = share();
    expect(await executor({ splits }).payShare(payment)).toEqual({ kind: "ambiguous" });
    expect(reserved(payment.confirmationId)).toEqual([{ amount: 46_000_000n, state: "ambiguous" }]);
    expect(splits.markPaid).not.toHaveBeenCalled();
  });
});
