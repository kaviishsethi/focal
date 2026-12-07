import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createKeyPairFromPrivateKeyBytes, decompileTransactionMessage, getAddressFromPublicKey,
  getCompiledTransactionMessageDecoder, getSignatureFromTransaction,
  getTransactionDecoder, getTransactionEncoder, partiallySignTransaction,
} from "@solana/kit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compile } from "../../src/execution/chain.ts";
import {
  createPaymentService, createTabStore, type CreateSettlementInput, type FinalizedUsdcTransaction,
  type DelegatedPaymentOptions, type PaymentRpc, type PaymentServiceOptions, type TabScope,
} from "../../src/ledger/index.ts";
import { buildUsdcTransaction } from "../../src/ledger/solana.ts";
import { MEMO_V2_PROGRAM } from "../../src/receipts/memo.ts";
import { verifiedMemberWallet } from "../../src/wallets/privy.ts";
import { createSigner } from "../../src/wallets/sign.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { fakePrivy, httpError } from "../wallets/helpers.ts";

const scope: TabScope = { app: "imessage", groupId: "group" };
const demoScope: TabScope = { app: "demo", groupId: "group" };
const blockhash = "11111111111111111111111111111111";
const decoder = getTransactionDecoder();
const key = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(11));
const payer = { privyUserId: "privy:maya", address: await getAddressFromPublicKey(key.publicKey) };
const payee = {
  privyUserId: "privy:sam",
  address: await getAddressFromPublicKey((await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(12))).publicKey),
};

let directory: string;
let db: DatabaseSync;
let store: ReturnType<typeof createTabStore>;
let now: number;
const dbFile = () => join(directory, "tab.sqlite");

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bluff-payment-"));
  db = new DatabaseSync(dbFile());
  store = createTabStore(db);
  now = 100;
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function seed(tab: TabScope = scope, totalCents = 6000n) {
  expect(store.createExpense({
    scope: tab, eventId: "bill", payerHandle: "sam", label: "dinner", status: "open", now,
    spec: { kind: "iou", totalCents, debtorHandle: "maya" },
  }).ok).toBe(true);
}

function offset() {
  expect(store.createExpense({
    scope, eventId: "offset", payerHandle: "maya", label: "drinks", status: "open", now: ++now,
    spec: { kind: "iou", totalCents: 1000n, debtorHandle: "sam" },
  }).ok).toBe(true);
}

function request(overrides: Partial<CreateSettlementInput> = {}) {
  const result = store.createSettlement({
    scope, requestEventId: "pay", payerHandle: "maya", payeeHandle: "sam", rail: "usdc", amountCents: 2100n, now,
    ...overrides,
  });
  if (!result.ok) throw new Error(result.message);
  return result.settlement;
}

function rpcFake() {
  const state = {
    finalized: null as FinalizedUsdcTransaction | null,
    height: 490n,
    status: { kind: "none" } as Awaited<ReturnType<PaymentRpc["signatureStatus"]>>,
  };
  const rpc = {
    accountExists: vi.fn<PaymentRpc["accountExists"]>(async () => false),
    getBalance: vi.fn(async (_owner: string) => 2_044_280n),
    feeForMessage: vi.fn<PaymentRpc["feeForMessage"]>(async () => 5_000),
    latestBlockhash: vi.fn<PaymentRpc["latestBlockhash"]>(async () => ({ blockhash, lastValidBlockHeight: 500n })),
    blockHeight: vi.fn<PaymentRpc["blockHeight"]>(async () => state.height),
    signatureStatus: vi.fn<PaymentRpc["signatureStatus"]>(async () => state.status),
    getFinalizedTransaction: vi.fn<PaymentRpc["getFinalizedTransaction"]>(async () => state.finalized),
    sendTransaction: vi.fn<PaymentRpc["sendTransaction"]>(async (wire) => getSignatureFromTransaction(decoder.decode(Buffer.from(wire, "base64")))),
  } satisfies NonNullable<PaymentServiceOptions["rpc"]>;
  return { rpc, state };
}

function service(rpc?: PaymentServiceOptions["rpc"], overrides: Partial<PaymentServiceOptions> = {}) {
  return createPaymentService({
    store, mode: "live", livePaymentsEnabled: true, rpc, publicUrl: "https://bluff.example",
    now: () => now, lookupWallet: (_, handle) => handle === "maya" ? payer : handle === "sam" ? payee : null, ...overrides,
  });
}

async function sign(wire: string) {
  const unsigned = decoder.decode(Buffer.from(wire, "base64"));
  const signed = await partiallySignTransaction([key], unsigned);
  return Buffer.from(Uint8Array.from(getTransactionEncoder().encode(signed))).toString("base64");
}

function delegatedFixture() {
  const storage = new WalletStorage(db);
  const payerHandle = "+14155552671";
  const payeeHandle = "+14155552672";
  const walletId = "maya-wallet";
  const recipientId = "sam-wallet";
  storage.saveMember({ handle: payerHandle, walletId, ...payer }, now);
  storage.saveMember({ handle: payeeHandle, walletId: recipientId, ...payee }, now);
  storage.setSigner(payerHandle, "active", now);
  storage.setSigner(payeeHandle, "active", now);
  const privy = fakePrivy({
    maya: { userId: payer.privyUserId, phone: payerHandle, wallet: { id: walletId, address: payer.address } },
    sam: { userId: payee.privyUserId, phone: payeeHandle, wallet: { id: recipientId, address: payee.address } },
  });
  const network = rpcFake();
  let signed: string | null = null;
  const signAsPayer = async (id: string, input: unknown) => {
    expect(id).toBe(walletId);
    signed = await sign((input as { transaction: string }).transaction);
    return { hash: getSignatureFromTransaction(decoder.decode(Buffer.from(signed, "base64"))) };
  };
  const finalize = () => {
    if (!signed) throw new Error("Nothing was signed");
    network.state.finalized = { wireTxBase64: signed, meta: { err: null } };
  };
  privy.signAndSendTransaction.mockImplementation(signAsPayer);
  const balanceMicros = vi.fn(async () => 100_000_000n);
  const delegated = {
    storage,
    signer: createSigner({ storage, privy: privy.sdk, authorizationKey: "test-key", now: () => now, logger: { warn: () => {} } }),
    lookupWallet: (_, handle) => handle === "maya" ? verifiedMemberWallet(privy.sdk, storage, payerHandle)
      : handle === "sam" ? verifiedMemberWallet(privy.sdk, storage, payeeHandle) : null,
    balanceMicros,
  } satisfies DelegatedPaymentOptions;
  const payments = service(network.rpc, { delegated, publicUrl: undefined });
  return { ...network, storage, privy, delegated, payments, balanceMicros, signAsPayer, finalize, payerHandle, payeeHandle };
}

const confirm = (settlementId: string, confirmEventId = "confirmed-in-chat") => ({
  scope, settlementId, actorHandle: "maya", confirmEventId, now,
});

it("sends from the verified trading wallet once and books a tab only after finality", async () => {
  const fixture = delegatedFixture();
  const { payments, rpc, privy, storage, finalize, payerHandle } = fixture;
  seed();
  const settlement = request();
  expect(payments.canCreateLivePay).toBe(true);
  expect(payments.payUrlFor(settlement.id)).toBeNull();
  expect(await payments.hasWalletFor(scope, "maya")).toBe(true);
  const input = confirm(settlement.id);
  const results = await Promise.all([payments.executePayment(input), payments.executePayment(input)]);
  for (const result of results) expect(result).toMatchObject({ ok: true, settlement: { status: "submitted" }, remainingCents: 6000n });
  const stored = store.loadUsdc(settlement.id)!;
  const funds = storage.spending(stored.reservationId!)!;
  expect(funds).toMatchObject({
    confirmation: { handle: payerHandle, kind: "payment", eventId: input.confirmEventId, recipientAddress: payee.address },
    reservation: { amountMicros: 21_000_000n, state: "sent", signature: stored.settlement.signature },
  });
  expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
  expect(rpc.sendTransaction).not.toHaveBeenCalled();
  expect(await payments.executePayment({ ...input, confirmEventId: "another-event" })).toMatchObject({ ok: false, code: "not_pending" });
  expect(await payments.verifyPayment(settlement.id)).toMatchObject({ ok: true, chainProof: "pending" });
  finalize();
  const sweeps = await Promise.all([payments.reconcilePendingUsdc(), payments.reconcilePendingUsdc()]);
  expect(sweeps.flat()).toMatchObject([{
    settlement: { id: settlement.id, status: "settled" },
    explorerUrl: `https://explorer.solana.com/tx/${stored.settlement.signature}`,
  }]);
  expect(await payments.reconcilePendingUsdc()).toEqual([]);
  expect(await payments.executePayment(input)).toMatchObject({
    ok: true, alreadySettled: true, settlement: { status: "settled" }, remainingCents: 3900n,
    explorerUrl: `https://explorer.solana.com/tx/${stored.settlement.signature}`,
  });
  expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
});

it("reconciles an ambiguous Privy response by reference ID without sending again", async () => {
  const { delegated, rpc, privy, finalize, signAsPayer, storage } = delegatedFixture();
  let signature: string | undefined;
  privy.signAndSendTransaction.mockImplementationOnce(async (...args) => {
    signature = (await signAsPayer(...args)).hash;
    throw new Error("connection closed");
  });
  const findSent = vi.fn(async () => signature ? { hash: signature, status: "finalized" } : null);
  const opts = { delegated: { ...delegated, findSent } };
  const settlement = request({ purpose: "send" });
  const result = await service(rpc, opts).executePayment(confirm(settlement.id));
  expect(result).toMatchObject({ ok: true, settlement: { status: "submitted", purpose: "send" } });
  expect(findSent).toHaveBeenCalledWith(storage.reservation(store.loadUsdc(settlement.id)!.reservationId!)?.idempotencyKey);
  finalize();
  const restarted = service(rpc, opts);
  await restarted.reconcilePendingUsdc();
  expect(await restarted.verifyPayment(settlement.id)).toMatchObject({ ok: true, chainProof: "verified", settlement: { status: "settled" } });
  expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
  expect(rpc.sendTransaction).not.toHaveBeenCalled();
  expect(store.getSnapshot(scope).balances).toEqual([]);
});

it("releases an ambiguous payment only after finalized expiry and a negative Privy lookup", async () => {
  const { delegated, rpc, state, privy, storage } = delegatedFixture();
  const findSent = vi.fn(async () => null);
  const payments = service(rpc, { delegated: { ...delegated, findSent } });
  seed();
  const settlement = request();
  privy.signAndSendTransaction.mockImplementationOnce(async () => {
    expect(store.getSettlement(settlement.id)).toMatchObject({ status: "submitted", lastValidBlockHeight: 500 });
    throw new Error("connection closed before the response");
  });

  expect(await payments.executePayment(confirm(settlement.id))).toMatchObject({ ok: true, signature: null });
  const reservationId = store.loadUsdc(settlement.id)!.reservationId!;
  expect(storage.reservation(reservationId)?.state).toBe("ambiguous");
  state.height = 500n;
  expect(await payments.reconcilePendingUsdc()).toEqual([]);
  expect(store.getSettlement(settlement.id)?.status).toBe("submitted");

  state.height = 501n;
  findSent.mockRejectedValueOnce(new Error("Privy records unavailable"));
  expect(await payments.reconcilePendingUsdc()).toEqual([]);
  expect(storage.reservation(reservationId)?.state).toBe("ambiguous");
  expect(await payments.reconcilePendingUsdc()).toEqual([]);
  expect(rpc.blockHeight).toHaveBeenCalledWith("finalized");
  expect(store.getSettlement(settlement.id)?.status).toBe("expired");
  expect(storage.reservation(reservationId)?.state).toBe("rejected");
  expect(store.getPairBalance(scope, "maya", "sam", now)).toMatchObject({ amountCents: 6000n, pendingCents: 0n });
  expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
});

it.each(["focal:pay:v1:", "bluff:pay:v1:"])("verifies a finalized sponsored payment with memo prefix %s", async (prefix) => {
  const { rpc, state, payments, privy } = delegatedFixture();
  rpc.accountExists.mockResolvedValue(true);
  rpc.getBalance.mockResolvedValue(0n);
  const sponsor = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(13));
  const feePayer = await getAddressFromPublicKey(sponsor.publicKey);
  let wire = "";
  privy.signAndSendTransaction.mockImplementationOnce(async (_, input) => {
    const params = input as { sponsor: boolean; transaction: string };
    expect(params.sponsor).toBe(true);
    const unsigned = decoder.decode(Buffer.from(params.transaction, "base64"));
    const message = getCompiledTransactionMessageDecoder().decode(unsigned.messageBytes);
    if (message.version !== "legacy") throw new Error("Expected a legacy transaction");
    const { instructions } = decompileTransactionMessage(message);
    const sponsoredInstructions = instructions.map((instruction) => instruction.programAddress === MEMO_V2_PROGRAM
      ? { ...instruction, data: Buffer.from(prefix + Buffer.from(instruction.data ?? []).toString().slice(-64)) }
      : instruction);
    const sponsored = compile({
      feePayer, instructions: sponsoredInstructions, blockhash: payee.address, lastValidBlockHeight: 510n, legacy: true,
    });
    const signed = await partiallySignTransaction([sponsor, key], decoder.decode(Buffer.from(sponsored, "base64")));
    wire = Buffer.from(Uint8Array.from(getTransactionEncoder().encode(signed))).toString("base64");
    return { hash: getSignatureFromTransaction(signed) };
  });
  const settlement = request({ purpose: "send" });
  expect(await payments.executePayment(confirm(settlement.id))).toMatchObject({ ok: true, settlement: { status: "submitted" } });
  expect(rpc.getBalance).not.toHaveBeenCalled();
  expect(rpc.feeForMessage).not.toHaveBeenCalled();
  state.height = 501n;
  expect(await payments.reconcilePendingUsdc()).toEqual([]);
  expect(store.getSettlement(settlement.id)?.status).toBe("submitted");
  state.finalized = { wireTxBase64: wire, meta: { err: null } };
  expect(await payments.verifyPayment(settlement.id)).toMatchObject({ ok: true, chainProof: "verified" });
  expect(await payments.reconcilePendingUsdc()).toMatchObject([{ settlement: { id: settlement.id, status: "settled" } }]);
  expect(await payments.reconcilePendingUsdc()).toEqual([]);
});

it("requires enough SOL for both ATA rent and the unsponsored fee before reserving a payment", async () => {
  const { rpc, payments, privy } = delegatedFixture();
  const settlement = request({ purpose: "send" });
  rpc.getBalance.mockResolvedValueOnce(2_044_279n);
  expect(await payments.executePayment(confirm(settlement.id))).toMatchObject({ ok: false, code: "insufficient_sol" });
  expect(rpc.getBalance).toHaveBeenCalledWith(payer.address);
  expect(store.loadUsdc(settlement.id)).toMatchObject({ settlement: { status: "requested" }, reservationId: null });
  expect(privy.signAndSendTransaction).not.toHaveBeenCalled();

  expect(await payments.executePayment(confirm(settlement.id))).toMatchObject({ ok: true, settlement: { status: "submitted" } });
  expect(privy.signAndSendTransaction).toHaveBeenCalledExactlyOnceWith("maya-wallet", expect.objectContaining({ sponsor: false }));
});

it("fails closed for missing or stale verified wallets, paused signers, insufficient balance, and the live cap", async () => {
  const { payments, privy, storage, payerHandle, payeeHandle, balanceMicros } = delegatedFixture();
  const settlement = request({ purpose: "send" });
  const input = confirm(settlement.id);
  expect(await payments.executePayment({ ...input, actorHandle: "sam" })).toMatchObject({ ok: false, code: "not_payer" });
  expect(await payments.executePayment({ ...input, scope: { ...scope, groupId: "another" } }))
    .toMatchObject({ ok: false, code: "not_found" });
  expect(await payments.executePayment(confirm(request({ purpose: "send", requestEventId: "cap", amountCents: 50_001n }).id)))
    .toMatchObject({ ok: false, code: "over_cap" });
  expect(service(undefined, { maxLiveTransferCents: 50_001n }).maxLiveTransferCents).toBe(50_000n);
  expect(await service().executePayment(input)).toMatchObject({ ok: false, code: "live_payments_disabled" });
  privy.getUser.mockResolvedValueOnce({ linked_accounts: [] });
  expect(await payments.executePayment(input)).toMatchObject({ ok: false, code: "no_payer_wallet" });
  storage.setPaused(payerHandle, true, now);
  expect(await payments.walletStatusFor(scope, "maya")).toBe("paused");
  expect(await payments.hasWalletFor(scope, "maya")).toBe(false);
  expect(await payments.executePayment(input)).toMatchObject({ ok: false, code: "signer_paused" });
  storage.setPaused(payerHandle, false, now);
  storage.setPaused(payeeHandle, true, now);
  expect(await payments.walletStatusFor(scope, "sam")).toBe("paused");
  expect(await payments.executePayment(input)).toMatchObject({ ok: false, code: "payee_paused" });
  storage.setPaused(payeeHandle, false, now);
  expect(await payments.walletStatusFor(scope, "sam")).toBe("active");
  expect(await payments.walletStatusFor(scope, "someone else")).toBe("missing");
  balanceMicros.mockResolvedValueOnce(20_999_999n);
  expect(await payments.executePayment(input)).toMatchObject({ ok: false, code: "insufficient_balance" });
  storage.saveMember({ handle: payeeHandle, walletId: "other-wallet-id", ...payee }, now);
  expect(await payments.executePayment(input)).toMatchObject({ ok: false, code: "no_payee_wallet" });
  expect(await payments.executePayment({ ...input, now: settlement.expiresAt + 1 })).toMatchObject({ ok: false, code: "expired" });
  expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  expect(db.prepare("SELECT count(*) AS count FROM money_confirmations").get()).toMatchObject({ count: 0 });
});

it("expires a changed tab balance and closes a definitively rejected payment", async () => {
  const { payments, privy } = delegatedFixture();
  seed();
  const tab = request({ amountCents: 6000n });
  offset();
  expect(await payments.executePayment(confirm(tab.id))).toMatchObject({ ok: false, code: "balance_changed" });
  expect(store.getSettlement(tab.id)?.status).toBe("expired");
  expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  const direct = request({ requestEventId: "new-send", purpose: "send" });
  privy.signAndSendTransaction.mockRejectedValueOnce(httpError(400, "Failed simulation"));
  expect(await payments.executePayment(confirm(direct.id))).toMatchObject({ ok: false, code: "relay_failed" });
  expect(store.getSettlement(direct.id)?.status).toBe("failed");
  expect(await payments.executePayment(confirm(direct.id))).toMatchObject({ ok: false, code: "not_pending" });
  expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
});

it("settles a demo direct send on expiry and leaves existing tab debt alone", async () => {
  seed(demoScope);
  const settlement = request({ scope: demoScope, rail: "demo", purpose: "send" });
  const input = { ...confirm(settlement.id), scope: demoScope, now: settlement.expiresAt };
  const payments = service(undefined, { mode: "demo" });
  expect(await payments.executePayment(input)).toMatchObject({
    ok: true, settlement: { status: "settled", purpose: "send" }, signature: null, explorerUrl: null, remainingCents: 6000n,
  });
  expect(await payments.executePayment(input)).toMatchObject({ ok: true, alreadySettled: true });
});

it("fails closed with live payments disabled and verifies external and simulated settlements honestly", async () => {
  const { rpc } = rpcFake();
  const live = service(rpc, { livePaymentsEnabled: false });
  seed();
  const usdc = request();
  expect(live.canCreateLivePay).toBe(false);
  expect(live.payUrlFor(usdc.id)).toBe(`https://bluff.example/pay/${usdc.id}`);
  expect(await live.executePayment(confirm(usdc.id))).toMatchObject({ ok: false, code: "live_payments_disabled" });
  expect(await live.verifyPayment(usdc.id)).toMatchObject({ ok: true, provenance: "pending_confirmation", explorerUrl: null });
  const external = request({ requestEventId: "cash", rail: "external", immediate: true });
  expect(await live.verifyPayment(external.id)).toMatchObject({
    ok: true, chainProof: "not_applicable", provenance: "external_confirmed", explorerUrl: null,
  });
  seed(demoScope);
  const demoPay = request({ scope: demoScope, rail: "demo" });
  const demo = service(rpc, { mode: "demo" });
  expect(demo.settleDemo({ scope: demoScope, settlementId: demoPay.id, actorHandle: "maya", confirmEventId: "confirm", now }))
    .toMatchObject({ ok: true, remainingCents: 3900n });
  expect(await demo.verifyPayment(demoPay.id)).toMatchObject({
    ok: true, chainProof: "not_applicable", provenance: "demo_simulated", explorerUrl: null,
  });
  expect(rpc.sendTransaction).not.toHaveBeenCalled();
});

it.each([undefined, "invalid-url"])("keeps legacy live requests out of storage without a usable receipt URL (%s)", (publicUrl) => {
  const { rpc } = rpcFake();
  const payments = service(rpc, { publicUrl });
  seed();
  expect(payments.payUrlFor()).toBeNull();
  expect(payments.createSettlement({
    scope, requestEventId: "pay", payerHandle: "maya", payeeHandle: "sam", amountCents: 2100n, rail: "usdc", now,
  })).toMatchObject({ ok: false, code: "payment_link_unavailable" });
  expect(store.getSnapshot(scope).settlements).toEqual([]);
});

it("revalidates the payable amount when two confirmations compete for one balance", async () => {
  const { payments, privy } = delegatedFixture();
  seed();
  const first = request({ amountCents: 6000n });
  const second = request({ requestEventId: "pay-again", amountCents: 6000n });
  const results = await Promise.all([
    payments.executePayment(confirm(first.id)), payments.executePayment(confirm(second.id, "confirmed-again")),
  ]);
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results).toContainEqual(expect.objectContaining({ ok: false, code: "balance_changed" }));
  expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
  expect(store.getPairBalance(scope, "maya", "sam", now)?.pendingCents).toBe(6000n);
});

it("rechecks the debt when it changes during the SOL preflight", async () => {
  const { rpc, payments, privy } = delegatedFixture();
  seed(scope, 4000n);
  const { id } = request({ amountCents: 4000n });
  rpc.feeForMessage.mockImplementationOnce(async () => {
    offset();
    return 5000;
  });
  expect(await payments.executePayment(confirm(id))).toMatchObject({ ok: false, code: "balance_changed" });
  expect(store.getSettlement(id)?.status).toBe("expired");
  expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
});

it("reconciles a browser-signed USDC payment already submitted by an older server", async () => {
  const { rpc, state } = rpcFake();
  seed();
  const settlement = request();
  const built = await buildUsdcTransaction({
    id: settlement.id, cluster: "mainnet-beta", payerAddress: payer.address, payeeAddress: payee.address,
    amountCents: settlement.amountCents,
  }, await rpc.latestBlockhash(), true);
  const wire = await sign(built.unsignedTxBase64);
  const signature = getSignatureFromTransaction(decoder.decode(Buffer.from(wire, "base64")));
  db.prepare(`
    UPDATE tab_settlements SET status = 'submitted', cluster = 'mainnet-beta', payer_address = ?, payee_address = ?,
      commitment = ?, message_hash = ?, last_valid_block_height = 500, needs_recipient_ata = 1, signature = ?, wire_tx = ?
    WHERE id = ?
  `).run(payer.address, payee.address, built.commitment, built.messageHash, signature, wire, settlement.id);
  db.close();
  db = new DatabaseSync(dbFile());
  store = createTabStore(db);
  const restarted = service(rpc);
  expect(await restarted.reconcilePendingUsdc()).toEqual([]);
  expect(rpc.sendTransaction).toHaveBeenCalledExactlyOnceWith(wire);
  state.finalized = { wireTxBase64: wire, meta: { err: null } };
  expect(await restarted.reconcilePendingUsdc()).toMatchObject([{ settlement: { id: settlement.id, status: "settled" } }]);
  expect(store.loadUsdc(settlement.id)?.wireTxBase64).toBeNull();
  expect(store.getPairBalance(scope, "maya", "sam", now)).toMatchObject({ amountCents: 3900n, pendingCents: 0n });
});

it("keeps a known-signature hold until finalized height and history prove it cannot land", async () => {
  const { rpc, state, payments } = delegatedFixture();
  seed();
  const settlement = request({ ttlMs: 10 });
  await payments.executePayment(confirm(settlement.id));
  now = 120;
  expect(await payments.verifyPayment(settlement.id)).toMatchObject({ ok: true, chainProof: "pending", settlement: { status: "submitted" } });
  expect(store.getPairBalance(scope, "maya", "sam", now)?.pendingCents).toBe(2100n);

  state.height = 501n;
  rpc.signatureStatus.mockResolvedValueOnce({ kind: "none" });
  rpc.signatureStatus.mockResolvedValueOnce({ kind: "seen", commitment: "finalized", failed: false });
  expect(await payments.verifyPayment(settlement.id)).toMatchObject({ ok: true, chainProof: "pending", settlement: { status: "submitted" } });
  expect(await payments.verifyPayment(settlement.id)).toMatchObject({ ok: true, settlement: { status: "expired" } });
  expect(store.getPairBalance(scope, "maya", "sam", now)).toMatchObject({ amountCents: 6000n, pendingCents: 0n });
});

it("clears a finalized failed transaction without booking it", async () => {
  const { payments, state, finalize } = delegatedFixture();
  seed();
  const settlement = request();
  await payments.executePayment(confirm(settlement.id));
  finalize();
  state.finalized!.meta = { err: { InstructionError: [1, "InsufficientFunds"] } };
  expect(await payments.reconcilePendingUsdc()).toEqual([]);
  expect(store.getSettlement(settlement.id)?.status).toBe("failed");
  expect(store.getPairBalance(scope, "maya", "sam", now)).toMatchObject({ amountCents: 6000n, pendingCents: 0n });
});
