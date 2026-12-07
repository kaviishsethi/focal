import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { walletConfig } from "../../src/wallets/config.ts";
import { WalletStorage, type ConfirmationKind, type Outcome } from "../../src/wallets/storage.ts";
import { HANDLE, MEMBER, PAYEE, STRANGER, WALLET_ID } from "./helpers.ts";

const at = Date.parse("2026-12-02T18:00:00Z");
const window = walletConfig.confirmationWindowMs;

let db: DatabaseSync;
let storage: WalletStorage;

function setUp(storage: WalletStorage, { signer = "active", paused = false } = {}) {
  storage.saveMember({ handle: HANDLE, privyUserId: "did:privy:member", walletId: WALLET_ID, address: MEMBER }, at);
  storage.setSigner(HANDLE, signer as "active", at);
  storage.setPaused(HANDLE, paused, at);
}

/** Claims a reservation the way the signer does, then settles it. */
const settle = (id: number, outcome: Outcome, signature?: string) => {
  if (!storage.claim(id)) throw new Error(`reservation ${id} isn't pending`);
  return storage.settle(id, outcome, at + 1, signature);
};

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

describe("display names", () => {
  it("stores the name on the member's row and keeps it across a new wallet", () => {
    expect(storage.member(HANDLE)?.displayName).toBeNull();
    storage.setDisplayName(HANDLE, "sam", at);
    storage.saveMember({ handle: HANDLE, privyUserId: "did:privy:member", walletId: "wallet_new", address: MEMBER }, at + 1);
    expect(storage.member(HANDLE)).toMatchObject({ displayName: "sam", walletId: "wallet_new" });
  });

  it("adds the display_name column to a member_wallets table made before it existed", () => {
    const old = new DatabaseSync(":memory:");
    old.exec(`CREATE TABLE member_wallets (handle TEXT PRIMARY KEY, privy_user_id TEXT NOT NULL, wallet_id TEXT NOT NULL,
      address TEXT NOT NULL, signer TEXT NOT NULL, paused INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT`);
    old.prepare("INSERT INTO member_wallets VALUES (?, 'u', 'w', ?, 'active', 0, 1)").run(HANDLE, MEMBER);
    const upgraded = new WalletStorage(old);
    new WalletStorage(old);
    expect(upgraded.member(HANDLE)).toMatchObject({ signer: "active", displayName: null });
    upgraded.setDisplayName(HANDLE, "sam", at);
    expect(upgraded.member(HANDLE)?.displayName).toBe("sam");
    old.close();
  });
});

describe("inside a caller's transaction", () => {
  it("joins it, so a rollback leaves no reservation and no confirmation", () => {
    db.exec("BEGIN IMMEDIATE");
    const { id } = confirm("basket", 46_000_000n);
    const result = storage.reserve(id, 46_000_000n, at);
    expect(result.ok).toBe(true);
    expect(db.isTransaction).toBe(true);
    db.exec("ROLLBACK");
    expect(db.prepare("SELECT COUNT(*) AS n FROM money_reservations").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM money_confirmations").get()).toEqual({ n: 0 });
  });

  it("commits with it, and the guard still counts what it reserved", () => {
    const { id } = confirm("basket", 10_000_000n);
    db.exec("BEGIN IMMEDIATE");
    expect(storage.reserve(id, 6_000_000n, at).ok).toBe(true);
    expect(storage.reserve(id, 5_000_000n, at)).toEqual({ ok: false, reason: "over_amount" });
    db.exec("COMMIT");
    expect(storage.reserve(id, 4_000_001n, at)).toEqual({ ok: false, reason: "over_amount" });
    expect(storage.reserve(id, 4_000_000n, at).ok).toBe(true);
  });

  it("still opens its own transaction when there's none, and rolls it back on a throw", () => {
    confirm("basket", 20_000_000n, "evt-1");
    expect(() => storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "basket-1", amountMicros: 1n, eventId: "evt-1", at })).toThrow();
    expect(db.isTransaction).toBe(false);
  });
});

describe("confirmations", () => {
  it("rejects retired confirmation kinds", () => {
    const kind = "share" as unknown as ConfirmationKind;
    expect(() => storage.recordConfirmation({ handle: HANDLE, kind, ref: "ref#1", amountMicros: 46_000_000n, eventId: "evt-share", at }))
      .toThrow(/CHECK/);
  });

  it("requires a recipient for payments and rejects recipients on baskets at the SQLite boundary", () => {
    const insert = db.prepare(`
      INSERT INTO money_confirmations (event_id, handle, kind, recipient_address, ref, amount_micros, confirmed_at, expires_at)
      VALUES ('event', ?, ?, ?, 'ref', 10000, ?, ?)
    `);
    expect(() => insert.run(HANDLE, "payment", null, at, at + window)).toThrow(/CHECK/);
    expect(() => insert.run(HANDLE, "basket", PAYEE, at, at + window)).toThrow(/CHECK/);
  });

  it("binds a confirmation to one recipient and takes its exact amount only once", () => {
    const input = {
      handle: HANDLE, kind: "payment", recipientAddress: PAYEE, ref: "direct", eventId: "confirm", amountMicros: 10_000n, at,
    } as const;
    const { id } = storage.recordConfirmation(input);
    expect(storage.recordConfirmation(input)).toMatchObject({ id, recipientAddress: PAYEE });
    expect(() => storage.recordConfirmation({ ...input, recipientAddress: STRANGER })).toThrow(/different confirmation/);
    expect(storage.reserve(id, 0n, at)).toMatchObject({ ok: false, reason: "over_amount" });
    expect(storage.reserve(id, 9_999n, at)).toMatchObject({ ok: false, reason: "over_amount" });
    const held = storage.reserve(id, 10_000n, at);
    if (!held.ok) throw new Error(held.reason);
    settle(held.reservation.id, "rejected");
    const retry = storage.recordConfirmation({ ...input, eventId: "another-confirm", at: at + 1 });
    expect(storage.reserve(retry.id, 10_000n, at + 1)).toMatchObject({ ok: false, reason: "over_amount" });
  });

  it("stores one row per chat event, and a redelivered event returns the same row", () => {
    const first = confirm("basket", 20_000_000n, "evt-1");
    const again = storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "basket-1", amountMicros: 20_000_000n, eventId: "evt-1", at: at + 5 });
    expect(again).toEqual(first);
    expect(first).toMatchObject({ amountMicros: 20_000_000n, confirmedAt: at, expiresAt: at + window });
    expect(db.prepare("SELECT COUNT(*) AS n FROM money_confirmations").get()).toEqual({ n: 1 });
  });

  it.each([
    ["another member", { handle: "+14155550000" }],
    ["another basket", { ref: "basket-2" }],
    ["another amount", { amountMicros: 99_000_000n }],
  ] as const)("refuses a reused event ID with %s instead of returning someone else's confirmation", (_name, change) => {
    const first = confirm("basket", 20_000_000n, "evt-1");
    const reuse = { handle: HANDLE, kind: "basket" as ConfirmationKind, ref: "basket-1", amountMicros: 20_000_000n, eventId: "evt-1", at: at + 5, ...change };
    expect(() => storage.recordConfirmation(reuse)).toThrow(/different confirmation/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM money_confirmations").get()).toEqual({ n: 1 });
    expect(storage.reserve(first.id, 20_000_000n, at).ok).toBe(true);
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
    settle(take(10_000_000n), "rejected");
    expect(settle(take(4_000_000n), "sent", "sig1")).toMatchObject({ state: "sent", signature: "sig1", settledAt: at + 1 });
    expect(settle(take(6_000_000n), "ambiguous")).toMatchObject({ state: "ambiguous" });
    expect(storage.reserve(id, 1n, at)).toEqual({ ok: false, reason: "over_amount" });
  });

  it("never moves a settled reservation again", () => {
    const { id } = confirm("basket", 10_000_000n);
    const result = storage.reserve(id, 1_000_000n, at);
    if (!result.ok) throw new Error(result.reason);
    settle(result.reservation.id, "ambiguous");
    expect(storage.claim(result.reservation.id)).toBe(false);
    expect(() => storage.settle(result.reservation.id, "rejected", at)).toThrow(/not signing/);
    expect(() => storage.settle(result.reservation.id, "sent", at)).toThrow(/not signing/);
    expect(storage.reservation(result.reservation.id)?.state).toBe("ambiguous");
  });

  it("lets one caller claim a reservation, settles only what was claimed, and holds a claimed amount", () => {
    const { id } = confirm("basket", 10_000_000n);
    const result = storage.reserve(id, 10_000_000n, at);
    if (!result.ok) throw new Error(result.reason);
    const reservationId = result.reservation.id;
    expect(() => storage.settle(reservationId, "rejected", at)).toThrow(/not signing/);
    expect(storage.claim(reservationId)).toBe(true);
    expect(storage.claim(reservationId)).toBe(false);
    expect(storage.reservation(reservationId)).toMatchObject({ state: "signing", settledAt: null });
    expect(storage.reserve(id, 1n, at)).toEqual({ ok: false, reason: "over_amount" });
    expect(storage.settle(reservationId, "sent", at + 42, "sig")).toMatchObject({ state: "sent", settledAt: at + 42 });
  });

  it("lets the member's latest word win: call 20, then call 5, leaves 5 as the cap", () => {
    const twenty = confirm("basket", 20_000_000n, "evt-call-20");
    const five = storage.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "basket-1", amountMicros: 5_000_000n, eventId: "evt-call-5", at: at + 1 });
    expect(storage.reserve(twenty.id, 1_000_000n, at + 2)).toEqual({ ok: false, reason: "superseded" });
    expect(storage.reserve(five.id, 5_000_001n, at + 2)).toEqual({ ok: false, reason: "over_amount" });
    expect(storage.reserve(five.id, 5_000_000n, at + 2).ok).toBe(true);
  });

  it("orders confirmations made at the same moment by arrival", () => {
    const first = confirm("basket", 7_000_000n, "evt-a");
    const second = confirm("basket", 7_000_000n, "evt-b");
    expect(storage.reserve(first.id, 7_000_000n, at)).toEqual({ ok: false, reason: "superseded" });
    expect(storage.reserve(second.id, 7_000_000n, at).ok).toBe(true);
  });
});

describe("zero reservations", () => {
  it("lets a basket confirmation hold exactly one zero reservation, whatever becomes of it", () => {
    const { id } = confirm("basket", 5_000_000n);
    const zero = storage.reserve(id, 0n, at);
    expect(zero).toMatchObject({ ok: true, reservation: { amountMicros: 0n, state: "pending" } });
    if (!zero.ok) throw new Error(zero.reason);
    expect(storage.reserve(id, 0n, at)).toEqual({ ok: false, reason: "zero_taken" });
    settle(zero.reservation.id, "rejected");
    expect(storage.reserve(id, 0n, at)).toEqual({ ok: false, reason: "zero_taken" });
    // It takes nothing from the amount.
    expect(storage.reserve(id, 5_000_000n, at).ok).toBe(true);
    // Another confirmation of the same basket gets its own one.
    const again = confirm("basket", 5_000_000n, "evt-call-again");
    expect(storage.reserve(again.id, 0n, at).ok).toBe(true);
  });

  it("refuses a negative amount", () => {
    expect(() => storage.reserve(confirm("basket", 1n).id, -1n, at)).toThrow(/negative/);
  });
});

describe("idempotency keys", () => {
  it("gives every reservation a random UUID that never repeats, even when row IDs do", () => {
    const keys = new Set<string>();
    for (let round = 0; round < 2; round++) {
      // A fresh database starts its row IDs at 1 again; the keys must not follow.
      const fresh = new WalletStorage(new DatabaseSync(":memory:"));
      setUp(fresh);
      const { id } = fresh.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "b", amountMicros: 9n, eventId: "e", at });
      for (let i = 0; i < 3; i++) {
        const result = fresh.reserve(id, 1n, at);
        if (!result.ok) throw new Error(result.reason);
        expect(result.reservation.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
        keys.add(result.reservation.idempotencyKey);
      }
    }
    expect(keys.size).toBe(6);
  });

  it("upgrades a reservations table from before zero amounts and keys, keeping every row and ID", () => {
    const old = new DatabaseSync(":memory:");
    new WalletStorage(old).saveMember({ handle: HANDLE, privyUserId: "u", walletId: "w", address: MEMBER }, at);
    old.exec(`DROP TABLE money_reservations;
      CREATE TABLE money_reservations (id INTEGER PRIMARY KEY AUTOINCREMENT,
        confirmation_id INTEGER NOT NULL REFERENCES money_confirmations(id),
        amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
        state TEXT NOT NULL CHECK (state IN ('pending', 'signing', 'sent', 'rejected', 'ambiguous')),
        signature TEXT, reserved_at INTEGER NOT NULL, settled_at INTEGER) STRICT;
      CREATE INDEX money_reservations_confirmation ON money_reservations (confirmation_id);`);
    old.prepare("INSERT INTO money_confirmations (event_id, handle, kind, ref, amount_micros, confirmed_at, expires_at) VALUES ('e', ?, 'basket', 'b', 9, ?, ?)")
      .run(HANDLE, at, at + window);
    old.prepare("INSERT INTO money_reservations (id, confirmation_id, amount_micros, state, signature, reserved_at, settled_at) VALUES (41, 1, 4, 'sent', 'sig', ?, ?)")
      .run(at, at);
    const upgraded = new WalletStorage(old);
    new WalletStorage(old);
    expect(upgraded.reservation(41)).toMatchObject({ amountMicros: 4n, state: "sent", signature: "sig", idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    upgraded.setSigner(HANDLE, "active", at);
    const next = upgraded.reserve(1, 0n, at);
    expect(next).toMatchObject({ ok: true, reservation: { id: 42 } });
    old.close();
  });
});

describe("resolve", () => {
  it("settles a signing or ambiguous reservation on proof, once, and nothing else", () => {
    const { id } = confirm("basket", 10_000_000n);
    const take = () => {
      const result = storage.reserve(id, 1_000_000n, at);
      if (!result.ok) throw new Error(result.reason);
      return result.reservation.id;
    };
    const ambiguous = take();
    settle(ambiguous, "ambiguous");
    const signing = take();
    storage.claim(signing);
    const pending = take();
    const sent = take();
    settle(sent, "sent", "sig");
    expect(storage.unresolved().map((r) => r.id)).toEqual([ambiguous, signing]);

    expect(storage.resolve(ambiguous, "sent", at + 5, "landed")).toBe(true);
    expect(storage.resolve(signing, "rejected", at + 5)).toBe(true);
    expect(storage.resolve(pending, "rejected", at + 5)).toBe(false);
    expect(storage.resolve(sent, "rejected", at + 5)).toBe(false);
    expect(storage.resolve(ambiguous, "rejected", at + 6)).toBe(false);
    expect(storage.reservation(ambiguous)).toMatchObject({ state: "sent", signature: "landed", settledAt: at + 5 });
    expect(storage.reservation(signing)).toMatchObject({ state: "rejected" });
    expect(storage.unresolved()).toEqual([]);
  });
});

describe("reserve across connections", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bluff-guard-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("lets racing reserves on separate connections take at most the basket's amount", async () => {
    const path = join(dir, "focal.sqlite");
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
