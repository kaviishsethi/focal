// Live authenticated read-only HTTP routes for group tabs (/api/tabs/:app/:groupId),
// unified Privy wallet payment receipts (/api/payments/:id, /verify), and the /pay/:id SPA route.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createKeyPairFromPrivateKeyBytes,
  getAddressFromPublicKey,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  partiallySignTransaction,
} from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPaymentsApi } from "../../src/http/payments-api.ts";
import {
  createPaymentService,
  createTabStore,
  type FinalizedUsdcTransaction,
  type PaymentRpc,
  type TabScope,
} from "../../src/ledger/index.ts";
import type { Identity } from "../../src/wallets/privy.ts";
import { serve, stack } from "./harness.ts";

const blockhash = "11111111111111111111111111111111";
const decoder = getTransactionDecoder();
const mayaKey = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(21));
const samKey = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(22));
const zedKey = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(23));

const mayaAddr = await getAddressFromPublicKey(mayaKey.publicKey);
const samAddr = await getAddressFromPublicKey(samKey.publicKey);
const zedAddr = await getAddressFromPublicKey(zedKey.publicKey);

const maya = { handle: "+14155550102", name: "maya", privyUserId: "did:privy:maya", address: mayaAddr };
const sam = { handle: "+14155550101", name: "sam", privyUserId: "did:privy:sam", address: samAddr };
const dev = { handle: "+14155550103", name: "dev", privyUserId: "did:privy:dev", address: "DevWallet1111111111111111111111111111111111" };
const zed = { handle: "+14155550109", name: "zed", privyUserId: "did:privy:zed", address: zedAddr };

const tokens: Record<string, Identity> = Object.fromEntries(
  [maya, sam, dev, zed].map((m) => [
    `token-${m.name}`,
    { privyUserId: m.privyUserId, handle: m.handle, wallet: { id: `wallet-${m.name}`, address: m.address } },
  ]),
);
const bearer = (name: string) => ({ authorization: `Bearer token-${name}` });

async function signWithMaya(wireBase64: string): Promise<{ signedWire: string; signature: string }> {
  const unsigned = decoder.decode(Buffer.from(wireBase64, "base64"));
  const signed = await partiallySignTransaction([mayaKey], unsigned);
  const signedWire = Buffer.from(Uint8Array.from(getTransactionEncoder().encode(signed))).toString("base64");
  return { signedWire, signature: getSignatureFromTransaction(signed) };
}

function rpcFake() {
  const state = {
    finalized: null as FinalizedUsdcTransaction | null,
    height: 490n,
    status: { kind: "none" } as Awaited<ReturnType<PaymentRpc["signatureStatus"]>>,
  };
  const rpc = {
    accountExists: vi.fn<PaymentRpc["accountExists"]>(async () => true),
    feeForMessage: vi.fn<PaymentRpc["feeForMessage"]>(async () => 5_000),
    latestBlockhash: vi.fn<PaymentRpc["latestBlockhash"]>(async () => ({ blockhash, lastValidBlockHeight: 500n })),
    blockHeight: vi.fn<PaymentRpc["blockHeight"]>(async () => state.height),
    signatureStatus: vi.fn<PaymentRpc["signatureStatus"]>(async () => state.status),
    getFinalizedTransaction: vi.fn<PaymentRpc["getFinalizedTransaction"]>(async () => state.finalized),
    sendTransaction: vi.fn<PaymentRpc["sendTransaction"]>(async (wire) =>
      getSignatureFromTransaction(decoder.decode(Buffer.from(wire, "base64")))),
  } satisfies PaymentRpc;
  return { rpc, state };
}

let cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function setup({ livePaymentsEnabled = true, withPrivy = true } = {}) {
  const world = stack();
  let now = 1_700_000_000_000;
  const store = createTabStore(world.db);
  const { rpc, state } = rpcFake();

  for (const m of [maya, sam, dev, zed]) {
    world.wallets.saveMember({ handle: m.handle, privyUserId: m.privyUserId, walletId: `wallet-${m.name}`, address: m.address }, now);
    world.wallets.setSigner(m.handle, "active", now);
    world.wallets.setDisplayName(m.handle, m.name, now);
  }

  // Group g1 on iMessage: sam, maya, dev are observed members (zed is an outsider).
  world.members.see("g1", sam.handle, sam.name, now);
  world.members.see("g1", maya.handle, maya.name, now);
  world.members.see("g1", dev.handle, dev.name, now);

  // Also link maya to a Telegram group tg-1.
  const webTok = world.identities.issue("telegram", "tg_maya_42", now, "web");
  expect(world.identities.link(webTok, maya.handle, now)).toBe(true);
  world.members.see("tg-1", "tg_maya_42", "maya", now);
  world.members.see("tg-1", "tg_sam_99", "sam", now);

  const imScope: TabScope = { app: "imessage", groupId: "g1" };
  const expense = store.createExpense({
    scope: imScope,
    eventId: "bill-1",
    payerHandle: sam.handle,
    label: "dinner",
    status: "open",
    now: now - 3 * 24 * 60 * 60 * 1000,
    spec: { kind: "equal", totalCents: 6300n, participantHandles: [sam.handle, maya.handle, dev.handle] },
  });
  expect(expense.ok).toBe(true);

  let lastSignedWire: string | null = null;
  const payments = createPaymentService({
    store,
    mode: "live",
    livePaymentsEnabled,
    rpc,
    publicUrl: "https://bluff.example",
    now: () => now,
    delegated: {
      storage: world.wallets,
      signer: {
        async signAndSend(reservationId, transactionBase64) {
          expect(world.wallets.claim(reservationId)).toBe(true);
          const { signedWire, signature } = await signWithMaya(transactionBase64);
          lastSignedWire = signedWire;
          return world.wallets.settle(reservationId, "sent", now, signature);
        },
      },
      lookupWallet: (_scope, handle) => world.wallets.member(handle) ?? null,
      balanceMicros: async () => 500_000_000n,
    },
  });

  const created = store.createSettlement({
    scope: imScope,
    requestEventId: "pay-1",
    payerHandle: maya.handle,
    payeeHandle: sam.handle,
    amountCents: 2100n,
    rail: "usdc",
    purpose: "tab",
    now,
  });
  if (!created.ok) throw new Error(created.message);

  const paymentsApi = createPaymentsApi({
    store,
    payments,
    members: world.members,
    identities: world.identities,
    privy: null,
    identify: withPrivy ? async (token) => tokens[token] ?? null : undefined,
    now: () => now,
  });

  const webRoot = mkdtempSync(join(tmpdir(), "bluff-pay-static-"));
  cleanups.push(() => rmSync(webRoot, { recursive: true, force: true }));
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><html><head><title>bluff</title></head><body>pay-spa</body></html>");

  const server = await serve({ paymentsApi, webRoot });
  cleanups.push(server.close);
  return {
    world,
    store,
    payments,
    imScope,
    settlement: created.settlement,
    rpc,
    state,
    lastSignedWire: () => lastSignedWire,
    visitor: server.visitor(),
    setNow: (t: number) => { now = t; },
  };
}

describe("GET /api/tabs/:app/:groupId", () => {
  it("enforces bearer auth, group membership, and app isolation without leaking handles or wallets", async () => {
    const { visitor } = await setup();

    expect((await visitor("GET", "/api/tabs/imessage/g1")).status).toBe(401);
    expect((await visitor("GET", "/api/tabs/imessage/g1", undefined, bearer("nobody"))).status).toBe(401);
    expect((await visitor("GET", "/api/tabs/imessage/g1", undefined, bearer("zed"))).status).toBe(403);
    // Maya is in imessage/g1, not telegram/g1; demo is not a live tab app.
    expect((await visitor("GET", "/api/tabs/telegram/g1", undefined, bearer("maya"))).status).toBe(403);
    expect((await visitor("GET", "/api/tabs/demo/g1", undefined, bearer("maya"))).status).toBe(404);

    const res = await visitor("GET", "/api/tabs/imessage/g1", undefined, bearer("maya"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.body.expenses).toMatchObject([
      {
        payer: "sam",
        label: "dinner",
        totalCents: "6300",
        totalLabel: "$63",
        status: "open",
      },
    ]);
    expect(res.body.balances).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: "maya", to: "sam", amountCents: "2100", amountDecimal: "21.00", amountLabel: "$21", days: 3 }),
      expect.objectContaining({ from: "dev", to: "sam", amountCents: "2100", amountDecimal: "21.00", amountLabel: "$21", days: 3 }),
    ]));
    expect(res.body.settlements).toMatchObject([
      { from: "maya", to: "sam", amountCents: "2100", amountLabel: "$21", rail: "usdc", purpose: "tab", status: "requested" },
    ]);

    // Privacy check: never expose phone numbers, emails, or wallet addresses.
    for (const secret of [maya.handle, sam.handle, dev.handle, maya.address, sam.address, dev.address, "0101", "0102", "0103"]) {
      expect(res.text).not.toContain(secret);
    }

    // Linked Telegram member can read their Telegram group tab.
    const tg = await visitor("GET", "/api/tabs/telegram/tg-1", undefined, bearer("maya"));
    expect(tg.status).toBe(200);
    expect(tg.body).toEqual({ expenses: [], balances: [], settlements: [] });
  });

  it("answers 503 when sign-in is not configured", async () => {
    const { visitor, settlement } = await setup({ withPrivy: false });
    expect((await visitor("GET", "/api/tabs/imessage/g1", undefined, bearer("maya"))).status).toBe(503);
    expect((await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer("maya"))).status).toBe(503);
  });
});

describe("read-only /api/payments/:id receipt and verification", () => {
  it("scopes GET and /verify to participants, includes purpose, and removes browser-signing /prepare and /submit", async () => {
    const { visitor, settlement } = await setup();

    // Unauth & unknown
    expect((await visitor("GET", `/api/payments/${settlement.id}`)).status).toBe(401);
    expect((await visitor("GET", "/api/payments/does-not-exist", undefined, bearer("maya"))).status).toBe(404);

    // Group member who is NOT a participant (dev) and outsider (zed) get 403 on read-only routes.
    for (const who of ["dev", "zed"]) {
      expect((await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer(who))).status).toBe(403);
      expect((await visitor("GET", `/api/payments/${settlement.id}/verify`, undefined, bearer(who))).status).toBe(403);
    }

    // Client-side browser-signing routes are removed (404 for everyone, including payer).
    expect((await visitor("POST", `/api/payments/${settlement.id}/prepare`, undefined, bearer("maya"))).status).toBe(404);
    expect((await visitor("POST", `/api/payments/${settlement.id}/submit`, { signedTxBase64: "abc" }, bearer("maya"))).status).toBe(404);

    // Payer sees role="payer", payee sees role="payee", with purpose and no private handles/wallets.
    const payerView = await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer("maya"));
    expect(payerView.status).toBe(200);
    expect(payerView.headers.get("cache-control")).toBe("no-store");
    expect(payerView.body).toEqual({
      id: settlement.id,
      role: "payer",
      from: "maya",
      to: "sam",
      amountCents: "2100",
      amountDecimal: "21.00",
      amountLabel: "$21",
      rail: "usdc",
      purpose: "tab",
      status: "requested",
      note: null,
      livePaymentsEnabled: true,
      expiresAt: settlement.expiresAt,
      settledAt: null,
      signature: null,
      explorerUrl: null,
    });
    for (const secret of [maya.handle, sam.handle, maya.address, sam.address]) {
      expect(payerView.text).not.toContain(secret);
    }

    const payeeView = await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer("sam"));
    expect(payeeView.status).toBe(200);
    expect(payeeView.body.role).toBe("payee");

    const verify = await visitor("GET", `/api/payments/${settlement.id}/verify`, undefined, bearer("sam"));
    expect(verify.status).toBe(200);
    expect(verify.body).toEqual({
      settlementId: settlement.id,
      status: "requested",
      chainProof: "not_applicable",
      provenance: "pending_confirmation",
      signature: null,
      explorerUrl: null,
    });
  });

  it("reflects chat-confirmed delegated Privy wallet execution, Solscan explorer URL, and on-chain verification", async () => {
    const { visitor, payments, imScope, settlement, state, lastSignedWire } = await setup();

    // Confirmed directly in chat through the member's unified Privy wallet.
    const exec = await payments.executePayment({
      scope: imScope,
      settlementId: settlement.id,
      actorHandle: maya.handle,
      confirmEventId: "confirm-thumbs-up-1",
    });
    expect(exec.ok).toBe(true);
    if (!exec.ok) throw new Error(exec.message);
    expect(exec.signature).toBeTypeOf("string");

    // While submitted (not yet finalized), receipt shows submitted + explorer link.
    const submittedView = await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer("maya"));
    expect(submittedView.status).toBe(200);
    expect(submittedView.body).toMatchObject({
      status: "submitted",
      purpose: "tab",
      signature: exec.signature,
      explorerUrl: `https://explorer.solana.com/tx/${encodeURIComponent(exec.signature!)}`,
    });

    // Once finalized on Solana, /verify books settlement and returns verified chain proof.
    state.finalized = { wireTxBase64: lastSignedWire()!, meta: { err: null } };
    const verified = await visitor("GET", `/api/payments/${settlement.id}/verify`, undefined, bearer("sam"));
    expect(verified.status).toBe(200);
    expect(verified.body).toEqual({
      settlementId: settlement.id,
      status: "settled",
      chainProof: "verified",
      provenance: "solana_usdc",
      signature: exec.signature,
      explorerUrl: `https://explorer.solana.com/tx/${encodeURIComponent(exec.signature!)}`,
    });

    // GET /api/payments/:id reflects settled state & clears maya's tab balance.
    const after = await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer("maya"));
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({
      status: "settled",
      signature: exec.signature,
      explorerUrl: verified.body.explorerUrl,
    });
    expect(after.body.settledAt).toBeTypeOf("number");

    const tabAfter = await visitor("GET", "/api/tabs/imessage/g1", undefined, bearer("maya"));
    expect(tabAfter.body.balances.some((b: { from: string }) => b.from === "maya")).toBe(false);
  });

  it("exposes direct send purpose and note on GET /api/payments/:id without altering tab balances", async () => {
    const { visitor, store, imScope } = await setup();
    const direct = store.createSettlement({
      scope: imScope,
      requestEventId: "send-1",
      payerHandle: maya.handle,
      payeeHandle: dev.handle,
      amountCents: 1500n,
      rail: "usdc",
      purpose: "send",
      note: "coffee",
      now: 1_700_000_000_500,
    });
    if (!direct.ok) throw new Error(direct.message);

    const view = await visitor("GET", `/api/payments/${direct.settlement.id}`, undefined, bearer("maya"));
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({
      id: direct.settlement.id,
      role: "payer",
      from: "maya",
      to: "dev",
      amountLabel: "$15",
      purpose: "send",
      note: "coffee",
      status: "requested",
    });
  });

  it("answers 410 on GET once a settlement expires while keeping 403 for outsiders", async () => {
    const { visitor, settlement, setNow } = await setup();

    setNow(settlement.expiresAt + 1);
    expect((await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer("zed"))).status).toBe(403);

    const getPayer = await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer("maya"));
    expect(getPayer.status).toBe(410);
    expect(getPayer.body).toEqual({
      error: "that payment expired. ask focal for a new one in the chat.",
      code: "expired",
    });
    expect((await visitor("GET", `/api/payments/${settlement.id}`, undefined, bearer("sam"))).status).toBe(410);
  });

  it("serves index.html for /pay/:id direct navigation and refresh", async () => {
    const { visitor, settlement } = await setup();
    const page = await visitor("GET", `/pay/${settlement.id}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.text).toContain("pay-spa");

    expect((await visitor("GET", "/pay/missing.js")).status).toBe(404);
  });
});
