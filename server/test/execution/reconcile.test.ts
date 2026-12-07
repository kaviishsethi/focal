// Reconciling: each proof path, and leaving a step alone without proof. Nothing here reaches
// Privy, an RPC or a venue.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EventLeg } from "../../src/basket/index.ts";
import { reconcile } from "../../src/execution/reconcile.ts";
import type { ReconcileDeps } from "../../src/execution/reconcile.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import type { StepDetail, StepKind } from "../../src/execution/storage.ts";
import type { SentRecord } from "../../src/wallets/privy.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import type { Outcome } from "../../src/wallets/storage.ts";
import { FAILED, FAILED_FINAL, fakeChain, fakeJupiter, LANDED, PROCESSED, TAKER } from "./fakes.ts";

const HANDLE = "+14155552671";
const at = Date.parse("2026-12-02T18:00:00Z");
const AMOUNT = 5_000_000n;
let db: DatabaseSync;
let wallets: WalletStorage;
let execution: ExecutionStorage;
let chain: ReturnType<typeof fakeChain>;
let records: Map<string, SentRecord>;
let receipts: Map<string, { status: string; signatures: string[] }>;
let deps: ReconcileDeps;

const position: StepDetail["position"] = {
  handle: HANDLE, venue: "phoenix", market: "NVDA", side: "long", childIndex: 1, size: "31", spentMicros: "4920000",
};
const ownBlockhash = { blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: "150" };

/** A step whose reservation was left in `state` (signing when no outcome is given). */
function left(kind: StepKind, outcome: Outcome | "signing", { detail = {}, signature, stepSignature = signature }: {
  detail?: StepDetail; signature?: string; stepSignature?: string | null;
} = {}) {
  const { id: confirmationId } = wallets.recordConfirmation({
    handle: HANDLE, kind: "basket", ref: `ref-${Math.random()}`, amountMicros: AMOUNT, eventId: `e${Math.random()}`, at,
  });
  const result = wallets.reserve(confirmationId, kind === "phoenix_onboard" ? 0n : AMOUNT, at);
  if (!result.ok) throw new Error(result.reason);
  const id = result.reservation.id;
  execution.addStep({ reservationId: id, confirmationId, kind, legIndex: 0, detail, at });
  wallets.claim(id);
  if (outcome !== "signing") wallets.settle(id, outcome, at, signature);
  if (stepSignature) execution.updateStep(id, { signature: stepSignature, landing: "unknown" }, at);
  else if (outcome === "sent") execution.updateStep(id, { landing: "unknown" }, at);
  return id;
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  wallets = new WalletStorage(db);
  wallets.saveMember({ handle: HANDLE, privyUserId: "u", walletId: "w", address: TAKER }, at);
  wallets.setSigner(HANDLE, "active", at);
  execution = new ExecutionStorage(db);
  chain = fakeChain();
  chain.state.defaultStatus = { kind: "none" };
  records = new Map();
  receipts = new Map();
  deps = {
    wallets, execution, chain: chain.chain,
    jupiter: fakeJupiter(TAKER, () => ({}) as EventLeg).jupiter,
    findSent: vi.fn(async (reference: string) => records.get(reference) ?? null),
    actionReceipt: vi.fn(async (_wallet: string, actionId: string) => receipts.get(actionId) ?? { status: "pending", signatures: [] }),
    now: () => at + 1,
    logger: { info: vi.fn(), warn: vi.fn() },
  };
});

describe("reconcile", () => {
  it("gives back a signTransaction left signing only once its own blockhash is past its height at finalized", async () => {
    const order = left("jupiter_order", "signing", { detail: ownBlockhash });
    const onboard = left("phoenix_onboard", "signing", { detail: ownBlockhash });
    const unknown = left("jupiter_order", "signing");
    chain.state.height = 151n;
    chain.state.finalized = 150n;
    expect(await reconcile(deps)).toMatchObject({ settled: 0, left: 3 });
    chain.state.finalized = 151n;
    expect(await reconcile(deps)).toMatchObject({ settled: 2, left: 1 });
    expect(wallets.reservation(order)?.state).toBe("rejected");
    expect(wallets.reservation(onboard)?.state).toBe("rejected");
    expect(execution.step(order)?.landing).toBe("not_landed");
    // No blockhash stored before signing: nothing proves it can't land.
    expect(wallets.reservation(unknown)?.state).toBe("signing");
  });

  it("settles an ambiguous sponsored send as sent on Privy's record and the chain's status, and records its position", async () => {
    const open = left("phoenix_open", "ambiguous", { detail: { position } });
    records.set(wallets.reservation(open)!.idempotencyKey, { hash: "landed-sig", status: "confirmed" });
    chain.state.statuses.set("landed-sig", LANDED);
    expect(await reconcile(deps)).toMatchObject({ settled: 1, left: 0 });
    expect(wallets.reservation(open)).toMatchObject({ state: "sent", signature: "landed-sig" });
    expect(execution.step(open)).toMatchObject({ landing: "landed", signature: "landed-sig" });
    expect(execution.positions(HANDLE)).toMatchObject([{ market: "NVDA", size: 31n, spentMicros: 4_920_000n, state: "open", signature: "landed-sig" }]);
  });

  it("settles an ambiguous spot buy as sent on Privy's record and the chain's status, and records the holding", async () => {
    const wif = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    const buy = left("jupiter_spot_buy", "ambiguous", {
      detail: { position: { handle: HANDLE, venue: "jupiter_spot", market: wif, side: "buy", childIndex: null, size: "4050000", spentMicros: "5000000" } },
    });
    records.set(wallets.reservation(buy)!.idempotencyKey, { hash: "spot-sig", status: "confirmed" });
    chain.state.statuses.set("spot-sig", LANDED);
    expect(await reconcile(deps)).toMatchObject({ settled: 1, left: 0 });
    expect(execution.step(buy)).toMatchObject({ landing: "landed", signature: "spot-sig" });
    expect(execution.positions(HANDLE)).toMatchObject([{ venue: "jupiter_spot", market: wif, side: "buy", size: 4_050_000n, spentMicros: 5_000_000n, state: "open" }]);
  });

  it("never gives back a spot buy Privy broadcast on its own blockhash's expiry: only a finalized failure", async () => {
    const buy = left("jupiter_spot_buy", "signing", { detail: ownBlockhash });
    chain.state.height = 151n;
    chain.state.finalized = 151n;
    await reconcile(deps);
    expect(wallets.reservation(buy)?.state).toBe("signing");
  });

  it("gives back an ambiguous send only when it failed at finalized, never on Privy's word or a confirmed failure", async () => {
    const gas = left("gas", "ambiguous");
    records.set(wallets.reservation(gas)!.idempotencyKey, { hash: "failed-sig", status: "execution_reverted" });
    chain.state.statuses.set("failed-sig", FAILED);
    await reconcile(deps);
    expect(wallets.reservation(gas)?.state).toBe("ambiguous");
    chain.state.statuses.set("failed-sig", FAILED_FINAL);
    await reconcile(deps);
    expect(wallets.reservation(gas)?.state).toBe("rejected");
  });

  it.each([
    ["Privy has no record", () => undefined],
    ["Privy's record has no hash", (key: string) => records.set(key, { hash: null, status: "pending" })],
    ["the hash has no status yet", (key: string) => records.set(key, { hash: "quiet", status: "broadcasted" })],
  ])("leaves an ambiguous send alone when %s", async (_name, setUp) => {
    const gas = left("gas", "ambiguous");
    setUp(wallets.reservation(gas)!.idempotencyKey);
    expect(await reconcile(deps)).toMatchObject({ settled: 0, left: 1 });
    expect(wallets.reservation(gas)?.state).toBe("ambiguous");
    expect(execution.step(gas)?.landing).toBe("pending");
  });

  it("proves an order landed by its signature, then records it as filled from Jupiter's status", async () => {
    const order = left("jupiter_order", "sent", {
      signature: "order-sig",
      detail: { ...ownBlockhash, orderPubkey: "F1KaUvrdW2g8E9DHtYeRyoHZCr2m3nyzfTTjb5wnM4An", position: { ...position, venue: "jupiter", market: "POLY-1", side: "yes", childIndex: null } },
    });
    chain.state.statuses.set("order-sig", LANDED);
    expect(await reconcile(deps)).toMatchObject({ proven: 1 });
    expect(execution.step(order)).toMatchObject({ landing: "landed", detail: { fill: "filled" } });
    expect(execution.positions(HANDLE)).toMatchObject([{ venue: "jupiter", market: "POLY-1", state: "open" }]);
  });

  it("falls back to the reservation's signature when the step never recorded one", async () => {
    const open = left("phoenix_open", "sent", { signature: "open-sig", stepSignature: null, detail: { position } });
    expect(execution.step(open)?.signature).toBeNull();
    chain.state.statuses.set("open-sig", LANDED);
    expect(await reconcile(deps)).toMatchObject({ proven: 1 });
    expect(execution.step(open)).toMatchObject({ landing: "landed", signature: "open-sig" });
    expect(execution.positions(HANDLE)).toHaveLength(1);
  });

  it("proves an order never landed only once its own blockhash is past its height at finalized, with no status", async () => {
    const order = left("jupiter_order", "sent", { signature: "order-sig", detail: ownBlockhash });
    chain.state.height = 151n;
    chain.state.finalized = 150n;
    expect(await reconcile(deps)).toMatchObject({ proven: 0, left: 1 });
    expect(execution.step(order)?.landing).toBe("unknown");
    chain.state.finalized = 151n;
    expect(await reconcile(deps)).toMatchObject({ proven: 1 });
    expect(execution.step(order)?.landing).toBe("not_landed");
  });

  it("never reads an RPC error or a processed status as absent", async () => {
    const order = left("jupiter_order", "sent", { signature: "order-sig", detail: ownBlockhash });
    chain.state.height = 10_000n;
    chain.state.down = true;
    expect(await reconcile(deps)).toMatchObject({ proven: 0, left: 1 });
    chain.state.down = false;
    chain.state.statuses.set("order-sig", PROCESSED);
    expect(await reconcile(deps)).toMatchObject({ proven: 0, left: 1 });
    expect(execution.step(order)?.landing).toBe("unknown");
  });

  it("never takes expiry as proof for a sponsored send, whose blockhash Privy may have replaced", async () => {
    const open = left("phoenix_open", "sent", { signature: "open-sig", detail: ownBlockhash });
    chain.state.height = 10_000n;
    expect(await reconcile(deps)).toMatchObject({ proven: 0, left: 1 });
    expect(execution.step(open)?.landing).toBe("unknown");
  });

  it("settles Privy's Swap action from its receipt and the transaction it names, never from the member's SOL", async () => {
    const swap = left("gas", "sent", { detail: { via: "privy_swap", actionId: "action-1" } });
    vi.mocked(chain.chain.lamports).mockResolvedValue(1_000_000_000n);
    expect(await reconcile(deps)).toMatchObject({ proven: 0, left: 1 });
    expect(chain.chain.lamports).not.toHaveBeenCalled();
    receipts.set("action-1", { status: "succeeded", signatures: ["swap-sig"] });
    expect(await reconcile(deps)).toMatchObject({ proven: 0, left: 1 });
    chain.state.statuses.set("swap-sig", LANDED);
    expect(await reconcile(deps)).toMatchObject({ proven: 1 });
    expect(execution.step(swap)).toMatchObject({ landing: "landed", signature: "swap-sig" });
  });

  it("gives back a Swap action left ambiguous only when what it sent failed at finalized", async () => {
    const swap = left("gas", "ambiguous", { detail: { via: "privy_swap", actionId: "action-2" } });
    receipts.set("action-2", { status: "failed", signatures: ["swap-sig"] });
    chain.state.statuses.set("swap-sig", FAILED);
    await reconcile(deps);
    expect(wallets.reservation(swap)?.state).toBe("ambiguous");
    chain.state.statuses.set("swap-sig", FAILED_FINAL);
    await reconcile(deps);
    expect(wallets.reservation(swap)?.state).toBe("rejected");
  });

  it("writes the position of a step that landed without one", async () => {
    const open = left("phoenix_open", "sent", { signature: "open-sig", detail: { position } });
    execution.updateStep(open, { landing: "landed" }, at);
    expect(execution.positions(HANDLE)).toEqual([]);
    await reconcile(deps);
    expect(execution.positions(HANDLE)).toMatchObject([{ signature: "open-sig", state: "open" }]);
  });
});
