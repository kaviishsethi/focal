// The live executor end to end, through the real guard and signer, with Privy, the chain and the
// venues stood in for (fakes.ts). Nothing here reaches Privy, an RPC or a venue.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Address } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventLeg } from "../../src/basket/index.ts";
import type { ExecutorOutcome } from "../../src/bot/executor.ts";
import { JUPITER_COSIGNER } from "../../src/execution/jupiter.ts";
import { traderAccount } from "../../src/execution/phoenix.ts";
import { LiveExecutor } from "../../src/execution/run.ts";
import type { LiveDeps } from "../../src/execution/run.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { emberDepositAmount } from "../../src/wallets/decode.ts";
import { EMBER_PROGRAM, PHOENIX_PROGRAM, PHUSD_MINT, USDC_MINT } from "../../src/wallets/policy.ts";
import { associatedTokenAccount, createSigner } from "../../src/wallets/sign.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { fakePrivy, httpError, PAYEE } from "../wallets/helpers.ts";
import { quotePerp } from "../../src/basket/perp.ts";
import { sizeBasket } from "../../src/basket/index.ts";
import type { PerpLeg } from "../../src/basket/index.ts";
import { reconcile } from "../../src/execution/reconcile.ts";
import {
  card, catalog, eventOnly, fakeChain, fakeJupiter, fakePhoenix, fakeQuotes, fakeSwap, LANDED, now, orderAccounts, paired, perpOnly, privySigns, shareTransfer, TAKER,
} from "./fakes.ts";

const perpOf = (basket: { legs: readonly { kind: string }[] }) => basket.legs.find((leg): leg is PerpLeg => leg.kind === "perp")!;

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
    shares: { isCurrentShare: vi.fn(() => true), markPaid: vi.fn(), request: vi.fn(() => undefined), settlePayment: vi.fn() },
    signer: createSigner({ storage: wallets, privy: privy.sdk, authorizationKey: "test-key", logger, now: () => clock }),
    findSent: vi.fn(async () => null), actionReceipt: vi.fn(async () => ({ status: "pending", signatures: [] })),
    now: () => clock, sleep: async (ms) => { clock += ms; }, logger,
    ...override,
  };
  return new LiveExecutor(deps);
}

/** What these tests call a card for unless they say otherwise: $20. */
const AMOUNT = 20_000_000n;

function call(amountMicros = AMOUNT, eventId = `evt-${Math.random()}`) {
  const { id } = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "offer-1", amountMicros, eventId, at: clock });
  return { groupId: "g", offerId: "offer-1", handle: HANDLE, amountMicros, confirmationId: id, resumed: false };
}

/** A member who has traded before: SOL to spare, a Phoenix account and a PhUsd account. */
async function onboarded() {
  chain.state.lamports = [50_000_000n];
  chain.state.accounts.set(await traderAccount(TAKER, 0), new Uint8Array(8));
  chain.state.accounts.set(await associatedTokenAccount(TAKER, PHUSD_MINT), new Uint8Array(8));
}

/** The USDC an open's Ember deposit moves, read from the transaction as signed. */
function emberDeposit(transaction: string): bigint {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (message.version === 1) throw new Error("v0 only");
  const ember = message.instructions.find((i) => message.staticAccounts[i.programAddressIndex] === EMBER_PROGRAM)!;
  return emberDepositAmount(ember.data!)!;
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
    // Two sponsored sends (swap, perp) and two signatures someone else broadcasts (onboarding, order).
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(2);
    expect(privy.signTransaction).toHaveBeenCalledTimes(2);
    expect(phoenix.sendRegister).toHaveBeenCalledTimes(1);
    const positions = execution.positions(HANDLE);
    expect(positions.map((p) => [p.venue, p.market, p.side, p.state])).toEqual([
      ["phoenix", "NVDA", "long", "open"], ["jupiter", event.marketId, "yes", "open"],
    ]);
    // Requoted right before it was built, inside its reservation: what it put in, never more.
    expect(positions[0]).toMatchObject({ childIndex: 1 });
    expect(positions[0]!.spentMicros).toBeLessThanOrEqual(amounts[2]!.amount);
    expect(positions[0]!.spentMicros).toBe(emberDeposit((privy.signAndSendTransaction.mock.calls[1]![1] as { transaction: string }).transaction));
    // The gas comes out first; the legs split what's left in equal whole-cent shares.
    const share = (basketCall.amountMicros - amounts[0]!.amount) / 2n / 10_000n * 10_000n;
    expect(positions[0]!.spentMicros).toBeLessThanOrEqual(share);
    expect(positions[1]).toMatchObject({ spentMicros: share });
    // Every leg went in: what it bought, from the landed steps, and the swap that came out of the amount, in one line.
    expect(outcome).toEqual({ kind: "done", bought: {
      legs: [{ name: "long nvda", spentMicros: positions[0]!.spentMicros }, { name: "yes on nvda hits $176 by dec 31", spentMicros: share }],
      gasMicros: amounts[0]!.amount,
    } });
  });

  it("skips the swap and onboarding for a member who has traded before", async () => {
    await onboarded();
    const basketCall = call();
    expect(await executor().callBasket(basketCall)).toEqual({ kind: "done", bought: {
      legs: [{ name: "long nvda", spentMicros: 9_980_000n }, { name: "yes on nvda hits $176 by dec 31", spentMicros: 10_000_000n }], gasMicros: 0n,
    } });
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
      "not sure about long nvda $9.98 yet. checking.",
      "yes on nvda hits $176 by dec 31 $10 didn't go through. nothing moved on it.",
    ] });
    expect(reserved(basketCall.confirmationId).map((r) => r.state)).toEqual(["ambiguous"]);
    expect(jupiter.calls.filter((c) => c.path === "/orders")).toHaveLength(0);
    // The same confirmation again (a redelivered event): the same report, never re-run.
    expect(await live.callBasket(basketCall)).toEqual(outcome);
    expect(await executor().callBasket(basketCall)).toEqual(outcome);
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
      lines: ["long nvda $9.98 went in.", "yes on nvda hits $176 by dec 31 $10 didn't go through. nothing moved on it."],
    });
    // The order's $10 is back: refused before anything was signed.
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
    expect(outcome.lines).toEqual(["long nvda $9.98 went in.", "yes on nvda hits $176 by dec 31 $10 didn't go through. nothing moved on it."]);
    expect(privy.signTransaction).not.toHaveBeenCalled();
  });

  it("keeps the usual line for an order placed but not filled yet: nothing it can't prove is said as bought", async () => {
    await onboarded();
    jupiter = fakeJupiter(TAKER, () => event, { "GET /orders/status": () => ({ kind: "response", status: 200, body: { status: "pending" } }) });
    const outcome = await executor().callBasket(call());
    expect(outcome).toEqual({ kind: "done", lines: ["yes on nvda hits $176 by dec 31 $10 is in, waiting to fill."] });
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

  async function share(override: Partial<LiveDeps["shares"]> = {}) {
    // What lands under the first signature Privy returns: exactly the share's transfer.
    chain.state.transactions.set("sig-1", await shareTransfer(TAKER, PAYEE, 46_000_000n, reference));
    const shares = {
      request: vi.fn(() => ({ member: HANDLE, inChat: true, recipient: PAYEE, amount: 46_000_000n, revision: 2, ambiguous: false })),
      isCurrentShare: vi.fn(() => true),
      markPaid: vi.fn(),
      settlePayment: vi.fn(),
      ...override,
    };
    const { id } = wallets.recordConfirmation({ handle: HANDLE, kind: "share", ref: `${reference}#2`, amountMicros: 46_000_000n, eventId: `e${Math.random()}`, at: clock });
    return { shares, payment: { groupId: "g", reference, revision: 2, handle: HANDLE, amountMicros: 46_000_000n, confirmationId: id, resumed: false } };
  }

  it("pays exactly the share to the bill payer's USDC account and marks it paid", async () => {
    const { shares, payment } = await share();
    expect(await executor({ shares }).payShare(payment)).toEqual({ kind: "done" });
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(shares.markPaid).toHaveBeenCalledWith(reference, expect.any(Number));
    expect(reserved(payment.confirmationId)).toEqual([{ amount: 46_000_000n, state: "sent" }]);
    // What reconciling would hold the payment to, kept with the step before anything was signed.
    expect(execution.steps(payment.confirmationId)[0]!.detail).toEqual({
      reference, destination: await associatedTokenAccount(PAYEE, USDC_MINT), amountMicros: "46000000",
    });
  });

  it("checks the share is current and reserves it in one BEGIN IMMEDIATE, so a correction can't land in between", async () => {
    const other = new DatabaseSync(join(dir, "bluff.sqlite"));
    other.exec("PRAGMA busy_timeout = 0");
    let blocked: unknown;
    const { shares, payment } = await share({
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
    expect(await executor({ shares }).payShare(payment)).toEqual({ kind: "done" });
    expect(String(blocked)).toMatch(/locked|busy/i);
    other.close();
  });

  it("refuses a share a correction made stale, without reserving or signing", async () => {
    const { shares, payment } = await share({ isCurrentShare: vi.fn(() => false) });
    expect(await executor({ shares }).payShare(payment)).toEqual({ kind: "failed" });
    expect(reserved(payment.confirmationId)).toEqual([]);
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("leaves a share unpaid when what landed under its signature isn't exactly the transfer", async () => {
    const { shares, payment } = await share();
    chain.state.transactions.set("sig-1", await shareTransfer(TAKER, PAYEE, 45_000_000n, reference));
    expect(await executor({ shares }).payShare(payment)).toEqual({ kind: "ambiguous" });
    expect(shares.markPaid).not.toHaveBeenCalled();
    expect(execution.steps(payment.confirmationId)[0]!.landing).toBe("unknown");
  });

  it("says ambiguous when Privy's answer never comes, and keeps the share taken", async () => {
    privy.signAndSendTransaction.mockRejectedValueOnce(new Error("socket hang up"));
    const { shares, payment } = await share();
    expect(await executor({ shares }).payShare(payment)).toEqual({ kind: "ambiguous" });
    expect(reserved(payment.confirmationId)).toEqual([{ amount: 46_000_000n, state: "ambiguous" }]);
    expect(shares.markPaid).not.toHaveBeenCalled();
  });
});

describe("one run per confirmation, and one Phoenix plan per wallet", () => {
  it("runs a confirmation once when two invocations overlap, and both get its outcome", async () => {
    const basketCall = call();
    const live = executor();
    const [first, second] = await Promise.all([live.callBasket(basketCall), executor().callBasket(basketCall)]);
    expect(first.kind).toBe("done");
    // The second runner found the run claimed and in flight here: it never ran a step itself.
    expect(second).toEqual({ kind: "ambiguous" });
    expect(reserved(basketCall.confirmationId)).toHaveLength(4);
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(2);
    expect(await live.callBasket(basketCall)).toEqual(first);
  });

  it("shares one runner's run with a second call for the same confirmation", async () => {
    const basketCall = call();
    const live = executor();
    const [first, second] = await Promise.all([live.callBasket(basketCall), live.callBasket(basketCall)]);
    expect(second).toBe(first);
    expect(reserved(basketCall.confirmationId)).toHaveLength(4);
  });

  it("puts a long and a short on one asset, called at once from two chats, in different children that never net", async () => {
    await onboarded();
    const short = card({ confidence: "medium", direction: "down" });
    expect(short.legs.map((leg) => leg.kind === "perp" && leg.side)).toEqual(["short"]);
    const live = executor({ basket: (offerId) => (offerId === "long" ? perpOnly : short) });
    const confirm = (ref: string, basket: typeof short) => {
      const { id } = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref, amountMicros: AMOUNT, eventId: `evt-${ref}`, at: clock });
      return { groupId: ref, offerId: ref, handle: HANDLE, amountMicros: AMOUNT, confirmationId: id, resumed: false };
    };
    const outcomes = await Promise.all([live.callBasket(confirm("long", perpOnly)), live.callBasket(confirm("short", short))]);
    expect(outcomes.map((o) => o.kind)).toEqual(["done", "done"]);
    const opened = execution.positions(HANDLE).map((p) => [p.side, p.childIndex]);
    expect(opened).toEqual([["long", 1], ["short", 2]]);
    // Each open was signed for its own child: the sync names it.
    const children = await Promise.all([1, 2].map((i) => traderAccount(TAKER, i)));
    const synced = privy.signAndSendTransaction.mock.calls.map(([, input]) => syncedChild((input as { transaction: string }).transaction));
    expect(synced).toEqual(children);
  });

  it("never chooses a child whose open is still unresolved", async () => {
    await onboarded();
    privy.signAndSendTransaction.mockRejectedValueOnce(httpError(503, "Unavailable"));
    const live = executor({ basket: () => perpOnly });
    const confirm = (ref: string) => {
      const { id } = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref, amountMicros: AMOUNT, eventId: `evt-${ref}`, at: clock });
      return { groupId: "g", offerId: ref, handle: HANDLE, amountMicros: AMOUNT, confirmationId: id, resumed: false };
    };
    expect((await live.callBasket(confirm("a"))).kind).toBe("ambiguous");
    expect(execution.unresolvedChildren(HANDLE)).toEqual(new Set([1]));
    expect((await live.callBasket(confirm("b"))).kind).toBe("done");
    expect(execution.positions(HANDLE).map((p) => p.childIndex)).toEqual([2]);
  });
});

/** The child account an open's sync names (Phoenix's sync_parent_to_child, account 5). */
function syncedChild(transaction: string): string | undefined {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (message.version === 1) return undefined;
  const sync = message.instructions.find((i) => message.staticAccounts[i.programAddressIndex] === PHOENIX_PROGRAM && i.data?.length === 8);
  return sync ? message.staticAccounts[sync.accountIndices![5]!] : undefined;
}

describe("resuming after a stop", () => {
  it("never signs a step again: it settles the one in flight from Privy's record and the chain, and reports", async () => {
    await onboarded();
    // The process stops inside Privy's call for the perp: the send went out, the answer never came back.
    privy.signAndSendTransaction.mockImplementationOnce(() => new Promise(() => {}));
    const basketCall = call();
    void executor({ runOwner: "before" }).callBasket(basketCall);
    await vi.waitFor(() => expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1));
    expect(reserved(basketCall.confirmationId)).toEqual([{ amount: expect.any(BigInt), state: "signing" }]);

    // A new process: Privy's record under the reservation's key names the transaction, which landed.
    const key = wallets.reservation(execution.steps(basketCall.confirmationId)[0]!.reservationId)!.idempotencyKey;
    const findSent = vi.fn(async (id: string) => (id === key ? { hash: "open-sig", status: "confirmed" } : null));
    chain.state.statuses.set("open-sig", LANDED);
    const outcome = await executor({ runOwner: "after", findSent }).callBasket(basketCall);
    expect(outcome).toEqual({
      kind: "done", lines: ["long nvda $9.98 went in.", "yes on nvda hits $176 by dec 31 $10 didn't go through. nothing moved on it."],
    });
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(privy.signTransaction).not.toHaveBeenCalled();
    expect(reserved(basketCall.confirmationId).map((r) => r.state)).toEqual(["sent"]);
    expect(execution.positions(HANDLE)).toMatchObject([{ market: "NVDA", signature: "open-sig", state: "open" }]);
    expect(execution.run(basketCall.confirmationId)).toMatchObject({ owner: "after", state: "finished" });
  });

  it("gives back a reservation the stopped run made but never signed", async () => {
    await onboarded();
    const basketCall = call();
    const before = executor({ runOwner: "before" });
    // The stop comes after the perp's reservation, while its build reads Phoenix's keys.
    phoenix.keys = vi.fn(() => new Promise<never>(() => {}));
    void before.callBasket(basketCall);
    await vi.waitFor(() => expect(phoenix.keys).toHaveBeenCalled());
    expect(reserved(basketCall.confirmationId).map((r) => r.state)).toEqual(["pending"]);
    const outcome = await executor({ runOwner: "after" }).callBasket(basketCall);
    expect(outcome.kind).toBe("failed");
    expect(reserved(basketCall.confirmationId).map((r) => r.state)).toEqual(["rejected"]);
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });
});

describe("requoting each trade right before it's built", () => {
  it("sizes the perp from the price at build time, inside its reservation", async () => {
    await onboarded();
    let reads = 0;
    const moved = { ...catalog, perps: catalog.perps.map((p) => (p.symbol === "NVDA" && p.mark ? { ...p, mark: p.mark * 103n / 100n } : p)) };
    const quotes = { ...fakeQuotes, forTime: () => ({ ...(reads++ === 0 ? catalog : moved), asOf: now }) };
    const basketCall = call();
    expect((await executor({ basket: () => perpOnly, quotes }).callBasket(basketCall)).kind).toBe("done");
    const [reservation] = reserved(basketCall.confirmationId);
    const market = moved.perps.find((p) => p.symbol === "NVDA")!;
    const lotsAt = (basket: typeof perpOnly) => {
      const sized = sizeBasket(basket, reservation!.amount);
      if (sized.kind !== "sized") throw new Error("expected the reservation to fit a lot");
      return perpOf(sized.basket);
    };
    const repriced = lotsAt({ ...perpOnly, legs: [quotePerp({ ...market, mark: market.mark! }, "up")!] });
    const [position] = execution.positions(HANDLE);
    expect(position).toMatchObject({ size: repriced.numBaseLots, spentMicros: repriced.collateral });
    expect(repriced.collateral).toBeLessThanOrEqual(reservation!.amount);
    expect(repriced.numBaseLots).toBeLessThan(lotsAt(perpOnly).numBaseLots);
  });

  it("says what it bought at the size that landed, never the plan's", async () => {
    await onboarded();
    let reads = 0;
    const moved = { ...catalog, perps: catalog.perps.map((p) => (p.symbol === "NVDA" && p.mark ? { ...p, mark: p.mark * 103n / 100n } : p)) };
    const quotes = { ...fakeQuotes, forTime: () => ({ ...(reads++ === 0 ? catalog : moved), asOf: now }) };
    const basketCall = call();
    const outcome = await executor({ basket: () => perpOnly, quotes }).callBasket(basketCall);
    const planned = execution.run(basketCall.confirmationId)!.plan as { legs: PerpLeg[] };
    const [position] = execution.positions(HANDLE);
    // The plan sized the perp before the move; its open was re-sized at the moved price, and that's what landed.
    expect(position!.spentMicros).not.toBe(planned.legs[0]!.collateral);
    expect(outcome).toEqual({ kind: "done", bought: { legs: [{ name: "long nvda", spentMicros: position!.spentMicros }], gasMicros: 0n } });
  });
});

describe("a landing and what it means are one write", () => {
  it("writes each position in the same transaction as its step's landing", async () => {
    const inside: [string, boolean][] = [];
    const openPosition = execution.openPosition.bind(execution);
    vi.spyOn(execution, "openPosition").mockImplementation((id, signature, state, at) => {
      inside.push([execution.step(id)!.landing, db.isTransaction]);
      openPosition(id, signature, state, at);
    });
    const shares = { request: vi.fn(() => undefined), isCurrentShare: vi.fn(() => true), settlePayment: vi.fn(), markPaid: vi.fn(() => {
      inside.push(["share", db.isTransaction]);
    }) };
    expect((await executor({ shares }).callBasket(call())).kind).toBe("done");
    // The perp, then the order (landed, then its fill): every one inside a transaction with its landing.
    expect(inside).toEqual([["landed", true], ["landed", true], ["landed", true]]);
  });

  it("never records a perp as landed without its position, and reconciling writes both", async () => {
    await onboarded();
    const openPosition = vi.spyOn(execution, "openPosition").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    const basketCall = call();
    expect((await executor({ basket: () => perpOnly }).callBasket(basketCall)).kind).toBe("ambiguous");
    const [step] = execution.steps(basketCall.confirmationId);
    expect(step).toMatchObject({ kind: "phoenix_open", landing: "unknown" });
    expect(execution.positions(HANDLE)).toEqual([]);
    openPosition.mockRestore();
    await reconcile({ ...deps, shares: deps.shares, logger });
    expect(execution.step(step!.reservationId)?.landing).toBe("landed");
    expect(execution.positions(HANDLE)).toHaveLength(1);
  });
});

describe("Jupiter orders are bound to their leg before signing", () => {
  it.each([
    ["a build for another market", { marketId: "POLY-other" }],
    ["a transaction for another market than the build says", { transactionHash: "0123456789abcdef0123456789abcdef" }],
    ["a transaction on another blockhash than txMeta's", { transactionBlockhash: "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM" }],
    ["a build naming another order account", { orderPubkey: "AsrvA1e6bAWfpw3MbYZxa37nbzR7WUJfwjPVG5BHd9PT" }],
    ["a price bound past the leg's", { maxPrice: event.averagePrice + 100_000n }],
    ["a transaction on the other side", { transactionIsYes: false }],
    ["a transaction depositing another amount", { transactionDeposit: event.deposit - 1n }],
  ] as const)("refuses %s before signing and gives the deposit back", async (_name, changes) => {
    await onboarded();
    jupiter = fakeJupiter(TAKER, () => event, {}, changes);
    const basketCall = call(event.deposit);
    const outcome = await executor({ basket: () => eventOnly }).callBasket(basketCall);
    expect(outcome.kind).toBe("failed");
    expect(privy.signTransaction).not.toHaveBeenCalled();
    expect(reserved(basketCall.confirmationId).map((r) => r.state)).toEqual(["rejected"]);
  });

  it("tracks the fill on the order account its own order ID derives", async () => {
    await onboarded();
    const basketCall = call(event.deposit);
    expect((await executor({ basket: () => eventOnly }).callBasket(basketCall)).kind).toBe("done");
    const { order } = await orderAccounts(TAKER);
    expect(jupiter.calls.filter((c) => c.path.startsWith("/orders/status/")).map((c) => c.path)).toEqual([`/orders/status/${order}`]);
    expect(execution.steps(basketCall.confirmationId)[0]!.detail).toMatchObject({ orderPubkey: order, fill: "filled" });
  });
});
