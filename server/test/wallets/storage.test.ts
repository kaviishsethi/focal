import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { walletConfig } from "../../src/wallets/config.ts";
import { WalletStorage, type ConfirmationKind } from "../../src/wallets/storage.ts";
import { HANDLE, MEMBER, WALLET_ID } from "./helpers.ts";

const at = Date.parse("2026-12-02T18:00:00Z");
const window = walletConfig.confirmationWindowMs;

let db: DatabaseSync;
let storage: WalletStorage;

function setUp(storage: WalletStorage, { signer = "active", paused = false } = {}) {
  storage.saveMember({ handle: HANDLE, privyUserId: "did:privy:member", walletId: WALLET_ID, address: MEMBER }, at);
  storage.setSigner(HANDLE, signer as "active", at);
  storage.setPaused(HANDLE, paused, at);
}

const confirm = (kind: ConfirmationKind, amountMicros: bigint, eventId = `evt-${kind}-${amountMicros}`, ref = `${kind}-1`) =>
  storage.recordConfirmation({ handle: HANDLE, kind, ref, amountMicros, eventId, at });

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  storage = new WalletStorage(db);
  setUp(storage);
});
afterEach(() => db.close());

describe("member wallets", () => {
  it("records the wallet with no signer, and a new wallet resets the signer but not the pause", () => {
    const fresh = new WalletStorage(new DatabaseSync(":memory:"));
    expect(fresh.saveMember({ handle: HANDLE, privyUserId: "u", walletId: "w1", address: MEMBER }, at)).toMatchObject({ signer: "none", paused: false });
    fresh.setSigner(HANDLE, "active", at);
    fresh.setPaused(HANDLE, true, at);
    expect(fresh.saveMember({ handle: HANDLE, privyUserId: "u", walletId: "w1", address: MEMBER }, at + 1)).toMatchObject({ signer: "active", paused: true });
    expect(fresh.saveMember({ handle: HANDLE, privyUserId: "u", walletId: "w2", address: MEMBER }, at + 2)).toMatchObject({ signer: "none", paused: true, walletId: "w2" });
  });

  it("creates its tables without touching user_version", () => {
    const fresh = new DatabaseSync(":memory:");
    fresh.exec("PRAGMA user_version = 7");
    new WalletStorage(fresh);
    new WalletStorage(fresh);
    expect(fresh.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
  });
});

describe("confirmations", () => {
  it("stores one row per chat event, and a redelivered event returns the same row", () => {
    const first = confirm("basket", 20_000_000n, "evt-1");
    const again = storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "basket-1", amountMicros: 99_000_000n, eventId: "evt-1", at: at + 5 });
    expect(again).toEqual(first);
    expect(first).toMatchObject({ amountMicros: 20_000_000n, confirmedAt: at, expiresAt: at + window });
    expect(db.prepare("SELECT COUNT(*) AS n FROM money_confirmations").get()).toEqual({ n: 1 });
  });

  it("refuses a zero amount", () => {
    expect(() => confirm("basket", 0n)).toThrow();
  });
});

describe("reserve", () => {
  it("refuses an unknown confirmation", () => {
    expect(storage.reserve(404, 1n, at)).toEqual({ ok: false, reason: "unknown_confirmation" });
  });

  it("refuses while the member is paused, and again after resume it works", () => {
    const { id } = confirm("basket", 10_000_000n);
    storage.setPaused(HANDLE, true, at);
    expect(storage.reserve(id, 1_000_000n, at)).toEqual({ ok: false, reason: "paused" });
    storage.setPaused(HANDLE, false, at);
    expect(storage.reserve(id, 1_000_000n, at).ok).toBe(true);
  });

  it.each(["none", "mismatch"])("refuses when the signer is %s", (signer) => {
    const { id } = confirm("basket", 10_000_000n);
    storage.setSigner(HANDLE, signer as "none", at);
    expect(storage.reserve(id, 1_000_000n, at)).toEqual({ ok: false, reason: "signer_inactive" });
  });

  it("refuses a member Bluff has no wallet for", () => {
    const { id } = storage.recordConfirmation({ handle: "+14155550000", kind: "basket", ref: "b", amountMicros: 5n, eventId: "e", at });
    expect(storage.reserve(id, 1n, at)).toEqual({ ok: false, reason: "signer_inactive" });
  });

  it("expires exactly at the end of the window", () => {
    const { id } = confirm("basket", 10_000_000n);
    expect(storage.reserve(id, 1_000_000n, at + window - 1).ok).toBe(true);
    expect(storage.reserve(id, 1_000_000n, at + window)).toEqual({ ok: false, reason: "expired" });
  });

  it("takes a share only for exactly its amount, and only once", () => {
    const { id } = confirm("share", 46_000_000n);
    expect(storage.reserve(id, 45_990_000n, at)).toEqual({ ok: false, reason: "share_not_exact" });
    expect(storage.reserve(id, 46_000_001n, at)).toEqual({ ok: false, reason: "share_not_exact" });
    const first = storage.reserve(id, 46_000_000n, at);
    expect(first).toMatchObject({ ok: true, reservation: { amountMicros: 46_000_000n, state: "pending" } });
    expect(storage.reserve(id, 46_000_000n, at)).toEqual({ ok: false, reason: "share_taken" });
    // A second "pay" for the same share is a new confirmation, but the share is still taken.
    const again = confirm("share", 46_000_000n, "evt-pay-again");
    expect(storage.reserve(again.id, 46_000_000n, at)).toEqual({ ok: false, reason: "share_taken" });
  });

  it("lets a share be reserved again once its reservation is rejected, never after ambiguous", () => {
    const { id } = confirm("share", 46_000_000n);
    const first = storage.reserve(id, 46_000_000n, at);
    if (!first.ok) throw new Error("expected a reservation");
    storage.settle(first.reservation.id, "rejected");
    const second = storage.reserve(id, 46_000_000n, at);
    if (!second.ok) throw new Error("expected a reservation");
    storage.settle(second.reservation.id, "ambiguous");
    expect(storage.reserve(id, 46_000_000n, at)).toEqual({ ok: false, reason: "share_taken" });
  });

  it("splits a basket across legs but never past its amount", () => {
    const { id } = confirm("basket", 10_000_000n);
    expect(storage.reserve(id, 4_920_000n, at).ok).toBe(true);
    expect(storage.reserve(id, 5_080_001n, at)).toEqual({ ok: false, reason: "over_amount" });
    expect(storage.reserve(id, 5_080_000n, at).ok).toBe(true);
    expect(storage.reserve(id, 1n, at)).toEqual({ ok: false, reason: "over_amount" });
  });

  it("counts every confirmation of the same basket against the one being spent", () => {
    const five = confirm("basket", 5_000_000n, "evt-call");
    expect(storage.reserve(five.id, 5_000_000n, at).ok).toBe(true);
    const twenty = confirm("basket", 20_000_000n, "evt-call-20");
    expect(storage.reserve(twenty.id, 15_000_001n, at)).toEqual({ ok: false, reason: "over_amount" });
    expect(storage.reserve(twenty.id, 15_000_000n, at).ok).toBe(true);
    const other = confirm("basket", 3_000_000n, "evt-other", "basket-2");
    expect(storage.reserve(other.id, 3_000_000n, at).ok).toBe(true);
  });

  it("gives back a rejected amount and keeps sent and ambiguous ones", () => {
    const { id } = confirm("basket", 10_000_000n);
    const take = (amount: bigint) => {
      const result = storage.reserve(id, amount, at);
      if (!result.ok) throw new Error(result.reason);
      return result.reservation.id;
    };
    storage.settle(take(10_000_000n), "rejected");
    expect(storage.settle(take(4_000_000n), "sent", "sig1")).toMatchObject({ state: "sent", signature: "sig1" });
    expect(storage.settle(take(6_000_000n), "ambiguous")).toMatchObject({ state: "ambiguous" });
    expect(storage.reserve(id, 1n, at)).toEqual({ ok: false, reason: "over_amount" });
  });

  it("never moves a settled reservation again", () => {
    const { id } = confirm("basket", 10_000_000n);
    const result = storage.reserve(id, 1_000_000n, at);
    if (!result.ok) throw new Error(result.reason);
    storage.settle(result.reservation.id, "ambiguous");
    expect(() => storage.settle(result.reservation.id, "rejected")).toThrow(/not pending/);
    expect(() => storage.settle(result.reservation.id, "sent")).toThrow(/not pending/);
    expect(storage.reservation(result.reservation.id)?.state).toBe("ambiguous");
  });
});

describe("reserve across connections", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bluff-guard-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("lets racing reserves on separate connections take at most the basket's amount", async () => {
    const path = join(dir, "bluff.sqlite");
    const setup = new DatabaseSync(path);
    const shared = new WalletStorage(setup);
    setUp(shared);
    const { id } = shared.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "b", amountMicros: 10_000_000n, eventId: "e", at });

    const gate = new SharedArrayBuffer(4);
    const workers = Array.from({ length: 8 }, () => new Worker(new URL("./race-worker.ts", import.meta.url), {
      workerData: { path, confirmationId: id, amount: "3000000", at, gate },
      execArgv: ["--disable-warning=ExperimentalWarning"],
    }));
    const results = workers.map((worker) => new Promise<string[]>((resolve, reject) => {
      const messages: string[] = [];
      worker.on("message", (m: string) => messages.push(m));
      worker.on("error", reject);
      worker.on("exit", () => resolve(messages));
    }));
    await Promise.all(workers.map((w) => new Promise((r) => w.once("message", r))));
    Atomics.store(new Int32Array(gate), 0, 1);
    Atomics.notify(new Int32Array(gate), 0);
    const outcomes = (await Promise.all(results)).map((m) => m.at(-1));

    expect(outcomes.filter((o) => o === "ok")).toHaveLength(3);
    expect(outcomes.filter((o) => o === "over_amount")).toHaveLength(5);
    expect(setup.prepare("SELECT SUM(amount_micros) AS held FROM money_reservations").get()).toEqual({ held: 9_000_000 });
    setup.close();
  });
});
