// Live closes through the real guard and signer (fakes.ts stands in for Privy, the chain and the
// venues): a child two baskets share closes only the folded basket's lots and keeps its collateral,
// a child's last basket sweeps, and a close a stop interrupted is recorded from the chain, never
// signed again. Phoenix trader accounts can't be encoded here, so the child's live lots come from a
// stand-in childFacts; everything else in phoenix.ts is real.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getPlaceMarketOrderDecoder } from "@ellipsis-labs/rise";
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BasketClose } from "../../src/bot/executor.ts";
import { closeLiveBasket, closeRef, resumeClose } from "../../src/execution/close.ts";
import type { CloseDeps } from "../../src/execution/close.ts";
import { reconcile } from "../../src/execution/reconcile.ts";
import type { ReconcileDeps } from "../../src/execution/reconcile.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { perpValue } from "../../src/tracking/value.ts";
import { phoenixCall } from "../../src/wallets/decode.ts";
import { PHOENIX_PROGRAM } from "../../src/wallets/policy.ts";
import { createSigner } from "../../src/wallets/sign.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { fakePrivy } from "../wallets/helpers.ts";
import { eventOnly, fakeChain, fakeJupiter, fakePhoenix, LANDED, MARKET, now, NONE, TAKER } from "./fakes.ts";

/** The child's live NVDA lots, signed, as the stand-in childFacts reads them. */
const live = vi.hoisted(() => ({ lots: 0n }));
vi.mock("../../src/execution/phoenix.ts", async (original) => ({
  ...await original<typeof import("../../src/execution/phoenix.ts")>(),
  childFacts: (datas: readonly (Uint8Array | null)[]) => datas.map((data, i) => ({
    index: i + 1, exists: data !== null, isolated: true, positions: data ? [{ assetId: 7, baseLots: live.lots }] : [],
  })),
}));
// Imported after the mock, so the child account is the real derivation.
const { traderAccount } = await import("../../src/execution/phoenix.ts");

const HANDLE = "+14155552671";
const ENTRY = 180_000_000n;
const MARK = 182_800_000n;
const COLLATERAL = 1_000_000n;

let dir: string;
let db: DatabaseSync;
let wallets: WalletStorage;
let execution: ExecutionStorage;
let privy: ReturnType<typeof fakePrivy>;
let chain: ReturnType<typeof fakeChain>;
let clock: number;
let opens = 0;
const logger = { warn: vi.fn(), info: vi.fn() };

/** A filled NVDA long of `lots` in child 1, opened by its own confirmation the way run.ts records one. */
function heldLong(lots: bigint, offerId: string) {
  const open = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref: offerId, amountMicros: 5_000_000n, eventId: `open-${offerId}`, at: clock });
  execution.claimRun(open.id, "test", clock);
  execution.savePlan(open.id, { legs: [{ kind: "perp", mark: ENTRY }] }, clock);
  const reservationId = 90_000 + ++opens;
  execution.addStep({
    reservationId, confirmationId: open.id, kind: "phoenix_open", legIndex: 0, at: clock,
    detail: { position: { handle: HANDLE, venue: "phoenix", market: "NVDA", side: "long", childIndex: 1, size: String(lots), spentMicros: String(COLLATERAL) } },
  });
  execution.updateStep(reservationId, { signature: `open-sig-${offerId}`, landing: "landed" }, clock);
  execution.openPosition(reservationId, `open-sig-${offerId}`, "open", clock);
  const closing = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref: closeRef(open.id), amountMicros: 5_000_000n, eventId: `close-${offerId}`, at: clock });
  const close: BasketClose = {
    groupId: "g", offerId, confirmationId: closing.id, openConfirmationId: open.id, handle: HANDLE, markPrices: new Map([["NVDA", MARK]]),
  };
  return close;
}

function closeDeps(): CloseDeps {
  return {
    db, wallets, execution, chain: chain.chain, phoenix: fakePhoenix(), jupiter: fakeJupiter(TAKER, () => eventOnly.legs[0] as never).jupiter,
    signer: createSigner({ storage: wallets, privy: privy.sdk, authorizationKey: "test-key", logger, now: () => clock }),
    perps: () => [], lockWallet: async () => () => {}, now: () => clock, sleep: async (ms) => { clock += ms; }, logger,
  };
}

function reconcileDeps(): ReconcileDeps {
  return {
    wallets, execution, chain: chain.chain, jupiter: fakeJupiter(TAKER, () => eventOnly.legs[0] as never).jupiter,
    shares: { markPaid: vi.fn(), settlePayment: vi.fn() },
    findSent: vi.fn(async () => null), actionReceipt: vi.fn(async () => ({ status: "pending", signatures: [] })), now: () => clock, logger,
  };
}

/** The Phoenix instructions Privy was asked to sign, by name, with the order's lots. */
function sentPhoenix(call = 0) {
  const { transaction } = privy.signAndSendTransaction.mock.calls[call]![1] as { transaction: string };
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (message.version === 1) throw new Error("v0 only");
  const phoenix = message.instructions.filter((ix) => message.staticAccounts[ix.programAddressIndex] === PHOENIX_PROGRAM);
  const order = phoenix.find((ix) => phoenixCall(ix.data!)?.name === "place_market_order")!;
  const packet = getPlaceMarketOrderDecoder().decode(Uint8Array.from(order.data!)) as unknown as { numBaseLots: bigint };
  return { names: phoenix.map((ix) => phoenixCall(ix.data!)?.name), lots: BigInt(packet.numBaseLots) };
}

const expected = (lots: bigint) =>
  perpValue({ kind: "perp", symbol: "NVDA", side: "long", numBaseLots: lots, entry: ENTRY, collateral: COLLATERAL }, { mark: MARK, baseLotsDecimals: MARKET.baseLotsDecimals })!;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "bluff-close-"));
  db = new DatabaseSync(join(dir, "bluff.sqlite"));
  wallets = new WalletStorage(db);
  wallets.saveMember({ handle: HANDLE, privyUserId: "did:privy:m", walletId: "wallet_member", address: TAKER }, now);
  wallets.setSigner(HANDLE, "active", now);
  execution = new ExecutionStorage(db);
  // The bot's offers table, which names a closed leg; these cards aren't in it.
  db.exec("CREATE TABLE offers (id TEXT PRIMARY KEY, basket TEXT NOT NULL)");
  privy = fakePrivy();
  privy.signAndSendTransaction.mockImplementation(async () => ({ hash: "close-sig" }));
  chain = fakeChain();
  chain.state.accounts.set(await traderAccount(TAKER, 1), new Uint8Array(8));
  clock = now;
  opens = 0;
  logger.warn.mockClear();
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("closeLiveBasket on Phoenix", () => {
  it("closes only the folded basket's lots in a shared child, keeps the collateral there, and values only those lots", async () => {
    const first = heldLong(5n, "offer-1");
    const second = heldLong(5n, "offer-2");
    live.lots = 10n;

    const outcome = await closeLiveBasket(closeDeps(), first);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(sentPhoenix()).toEqual({ names: ["place_market_order"], lots: 5n });
    expect(outcome).toMatchObject({ kind: "done", spentMicros: COLLATERAL, proceedsMicros: expected(5n), realizedPnlMicros: expected(5n) - COLLATERAL });
    expect(outcome.lines).toEqual(["est. at the mark. the fill can differ."]);
    // The other basket is still held, its own size untouched.
    expect(execution.openPositionsFor(HANDLE).map((p) => [p.confirmationId, p.size])).toEqual([[second.openConfirmationId, 5n]]);
    expect(execution.closeAttempts(first.confirmationId).map((a) => [a.landing, a.signature, a.detail.step])).toEqual([["landed", "close-sig", "phoenix_close"]]);
  });

  it("sweeps the child back to cross when the basket holds all of it", async () => {
    const only = heldLong(5n, "offer-1");
    live.lots = 5n;

    const outcome = await closeLiveBasket(closeDeps(), only);

    expect(sentPhoenix()).toEqual({ names: ["place_market_order", "sweep"], lots: 5n });
    expect(outcome).toMatchObject({ kind: "done", proceedsMicros: expected(5n) });
    expect(execution.openPositionsFor(HANDLE)).toEqual([]);
  });
});

describe("a close a stop interrupted", () => {
  /** Runs the close with Privy's send hanging, as a process that stopped after it broadcast. */
  async function stoppedAfterSend(close: BasketClose) {
    chain.state.statuses.set("close-sig", NONE);
    chain.state.defaultStatus = NONE;
    // A landing nobody proves within the watch: the attempt stays unknown with its signature.
    await closeLiveBasket(closeDeps(), close);
    expect(execution.closedPositions(HANDLE)).toEqual([]);
    chain.state.statuses.set("close-sig", LANDED);
  }

  it("is recorded by reconcile from its landed signature, never signed again", async () => {
    const only = heldLong(5n, "offer-1");
    live.lots = 5n;
    await stoppedAfterSend(only);
    expect(execution.closeAttempts(only.confirmationId).map((a) => [a.landing, a.signature])).toEqual([["unknown", "close-sig"]]);

    const totals = await reconcile(reconcileDeps());

    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(totals.proven).toBe(1);
    expect(execution.closedPositions(HANDLE).map((c) => [c.confirmationId, c.signature, c.proceedsMicros])).toEqual([[only.confirmationId, "close-sig", expected(5n)]]);
    expect(execution.unprovenCloseAttempts()).toEqual([]);
  });

  it("is proven from Privy's record when the stop came before the reservation settled", async () => {
    const only = heldLong(5n, "offer-1");
    live.lots = 5n;
    // Privy never answers: the reservation is left ambiguous and the attempt has no signature.
    privy.signAndSendTransaction.mockImplementation(async () => { throw new Error("socket hang up"); });
    await closeLiveBasket(closeDeps(), only);
    const [attempt] = execution.closeAttempts(only.confirmationId);
    expect([attempt!.landing, attempt!.signature, wallets.reservation(attempt!.reservationId)!.state]).toEqual(["unknown", null, "ambiguous"]);
    const deps = { ...reconcileDeps(), findSent: vi.fn(async () => ({ hash: "close-sig" }) as never) };

    const outcome = await resumeClose(deps, only, 0);

    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(wallets.reservation(attempt!.reservationId)!.state).toBe("sent");
    expect(outcome).toMatchObject({ kind: "done", proceedsMicros: expected(5n), lines: ["est. at the mark. the fill can differ."] });
  });
});
