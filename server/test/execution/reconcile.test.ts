// Reconciling: each proof path, and leaving a step alone without proof. Nothing here reaches
// Privy, an RPC or a venue.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "../../src/execution/reconcile.ts";
import type { ReconcileDeps } from "../../src/execution/reconcile.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import type { StepDetail, StepKind } from "../../src/execution/storage.ts";
import type { SentRecord } from "../../src/wallets/privy.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import type { Outcome } from "../../src/wallets/storage.ts";
import { fakeChain, fakeJupiter, TAKER } from "./fakes.ts";
import type { EventLeg } from "../../src/basket/index.ts";

const HANDLE = "+14155552671";
const at = Date.parse("2026-12-02T18:00:00Z");
let db: DatabaseSync;
let wallets: WalletStorage;
let execution: ExecutionStorage;
let chain: ReturnType<typeof fakeChain>;
let records: Map<string, SentRecord>;
let deps: ReconcileDeps;

const position: StepDetail["position"] = {
  handle: HANDLE, venue: "phoenix", market: "NVDA", side: "long", childIndex: 1, size: "31", spentMicros: "4920000",
};

/** A step whose reservation was left in `state` (signing when no outcome is given). */
function left(kind: StepKind, outcome: Outcome | "signing", { detail = {}, signature }: { detail?: StepDetail; signature?: string } = {}) {
  const { id: confirmationId } = wallets.recordConfirmation({
    handle: HANDLE, kind: kind === "share" ? "share" : "basket", ref: `ref-${Math.random()}`, amountMicros: 5_000_000n, eventId: `e${Math.random()}`, at,
  });
  const result = wallets.reserve(confirmationId, kind === "phoenix_onboard" ? 0n : 5_000_000n, at);
  if (!result.ok) throw new Error(result.reason);
  const id = result.reservation.id;
  execution.addStep({ reservationId: id, confirmationId, kind, legIndex: 0, detail, at });
  wallets.claim(id);
  if (outcome !== "signing") wallets.settle(id, outcome, at, signature);
  if (signature) execution.updateStep(id, { signature, landing: "unknown" }, at);
  return id;
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  wallets = new WalletStorage(db);
  wallets.saveMember({ handle: HANDLE, privyUserId: "u", walletId: "w", address: TAKER }, at);
  wallets.setSigner(HANDLE, "active", at);
  execution = new ExecutionStorage(db);
  chain = fakeChain();
  chain.state.defaultStatus = "none";
  records = new Map();
  deps = {
    wallets, execution, chain: chain.chain,
    jupiter: fakeJupiter(TAKER, () => ({}) as EventLeg).jupiter,
    splits: { markPaid: vi.fn() },
    findSent: vi.fn(async (reference: string) => records.get(reference) ?? null),
    now: () => at + 1,
    logger: { info: vi.fn(), warn: vi.fn() },
  };
});

describe("reconcile", () => {
  it("rejects a signTransaction left signing: nobody ever held what Privy signed", async () => {
    const order = left("jupiter_order", "signing");
    const onboard = left("phoenix_onboard", "signing");
    expect(await reconcile(deps)).toMatchObject({ settled: 2 });
    expect(wallets.reservation(order)?.state).toBe("rejected");
    expect(wallets.reservation(onboard)?.state).toBe("rejected");
    expect(execution.step(order)?.landing).toBe("not_landed");
  });

  it("settles an ambiguous sponsored send as sent on Privy's record and the chain's status, and records its position", async () => {
    const open = left("phoenix_open", "ambiguous", { detail: { position } });
    records.set(wallets.reservation(open)!.idempotencyKey, { hash: "landed-sig", status: "confirmed" });
    chain.state.statuses.set("landed-sig", "landed");
    expect(await reconcile(deps)).toMatchObject({ settled: 1, left: 0 });
    expect(wallets.reservation(open)).toMatchObject({ state: "sent", signature: "landed-sig" });
    expect(execution.step(open)).toMatchObject({ landing: "landed", signature: "landed-sig" });
    expect(execution.positions(HANDLE)).toMatchObject([{ market: "NVDA", size: 31n, spentMicros: 4_920_000n, state: "open", signature: "landed-sig" }]);
  });

  it("rejects an ambiguous send that landed and failed: it reverted and can't land again", async () => {
    const gas = left("gas", "ambiguous");
    records.set(wallets.reservation(gas)!.idempotencyKey, { hash: "failed-sig", status: "execution_reverted" });
    chain.state.statuses.set("failed-sig", "failed");
    await reconcile(deps);
    expect(wallets.reservation(gas)?.state).toBe("rejected");
  });

  it("settles an ambiguous share on the split reference's own transaction, and marks it paid", async () => {
    const reference = "8HjW4mR2vY1cK5nLqT7eXzA3bD9fG6hJ2kM4pS8uV1wQ";
    const paid = left("share", "ambiguous", { detail: { reference } });
    chain.state.byAddress.set(reference, ["older", "share-sig"]);
    chain.state.statuses.set("share-sig", "landed");
    await reconcile(deps);
    expect(wallets.reservation(paid)).toMatchObject({ state: "sent", signature: "share-sig" });
    expect(deps.splits.markPaid).toHaveBeenCalledWith(reference, at + 1);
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
      detail: { lastValidBlockHeight: "150", orderPubkey: "F1KaUvrdW2g8E9DHtYeRyoHZCr2m3nyzfTTjb5wnM4An", position: { ...position, venue: "jupiter", market: "POLY-1", side: "yes", childIndex: null } },
    });
    chain.state.statuses.set("order-sig", "landed");
    expect(await reconcile(deps)).toMatchObject({ proven: 1 });
    expect(execution.step(order)).toMatchObject({ landing: "landed", detail: { fill: "filled" } });
    expect(execution.positions(HANDLE)).toMatchObject([{ venue: "jupiter", market: "POLY-1", state: "open" }]);
  });

  it("proves an order never landed once its own blockhash expired with no status, and not before", async () => {
    const order = left("jupiter_order", "sent", { signature: "order-sig", detail: { lastValidBlockHeight: "150" } });
    chain.state.height = 150n;
    expect(await reconcile(deps)).toMatchObject({ proven: 0, left: 1 });
    expect(execution.step(order)?.landing).toBe("unknown");
    chain.state.height = 151n;
    expect(await reconcile(deps)).toMatchObject({ proven: 1 });
    expect(execution.step(order)?.landing).toBe("not_landed");
  });

  it("never takes expiry as proof for a sponsored send, whose blockhash Privy may have replaced", async () => {
    const open = left("phoenix_open", "sent", { signature: "open-sig", detail: { lastValidBlockHeight: "150" } });
    chain.state.height = 10_000n;
    expect(await reconcile(deps)).toMatchObject({ proven: 0, left: 1 });
    expect(execution.step(open)?.landing).toBe("unknown");
  });
});
