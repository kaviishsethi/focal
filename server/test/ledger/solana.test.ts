import { createHash } from "node:crypto";
import {
  createKeyPairFromPrivateKeyBytes, decompileTransactionMessage, getAddressFromPublicKey, getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction,
} from "@solana/kit";
import { expect, it, vi } from "vitest";
import { compile } from "../../src/execution/chain.ts";
import { buildUsdcTransaction, createPaymentRpc, paymentTokenAccount, verifySignedUsdcTransaction } from "../../src/ledger/solana.ts";
import { MEMO_V2_PROGRAM } from "../../src/receipts/memo.ts";
import { ASSOCIATED_TOKEN_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../../src/wallets/policy.ts";

const lifetime = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 500n };
const decoder = getTransactionDecoder();
const encoder = getTransactionEncoder();

it.each([false, true])("builds a legacy USDC transfer with exactly one signer and optional ATA creation (%s)", async (needsRecipientAta) => {
  const key = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(1));
  const payerAddress = await getAddressFromPublicKey(key.publicKey);
  const otherKey = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(2));
  const payeeAddress = await getAddressFromPublicKey(otherKey.publicKey);
  const payment = { id: "payment-id", cluster: "mainnet-beta" as const, payerAddress, payeeAddress, amountCents: 1132n };
  const built = await buildUsdcTransaction(payment, lifetime, needsRecipientAta);
  const unsigned = decoder.decode(Buffer.from(built.unsignedTxBase64, "base64"));
  const message = getCompiledTransactionMessageDecoder().decode(unsigned.messageBytes);
  if (message.version !== "legacy") throw new Error("Expected a legacy transaction");
  const programs = message.instructions.map(({ programAddressIndex }) => message.staticAccounts[programAddressIndex]);

  expect(message.header.numSignerAccounts).toBe(1);
  expect(message.staticAccounts[0]).toBe(payerAddress);
  expect(programs).toEqual([...(needsRecipientAta ? [ASSOCIATED_TOKEN_PROGRAM] : []), TOKEN_PROGRAM, MEMO_V2_PROGRAM]);
  const transfer = message.instructions.at(-2)!;
  const memo = message.instructions.at(-1)!;
  const source = await paymentTokenAccount(payerAddress, payment.cluster);
  const destination = await paymentTokenAccount(payeeAddress, payment.cluster);
  expect(transfer.accountIndices?.map((i) => message.staticAccounts[i])).toEqual([source, USDC_MINT, destination, payerAddress]);
  const data = Buffer.from(Uint8Array.from(transfer.data!));
  expect(data[0]).toBe(12);
  expect(data.readBigUInt64LE(1)).toBe(11_320_000n);
  expect(data[9]).toBe(6);
  expect(memo.accountIndices?.map((i) => message.staticAccounts[i])).toEqual([payerAddress]);
  expect(Buffer.from(Uint8Array.from(memo.data!)).toString()).toMatch(/^focal:pay:v1:[0-9a-f]{64}$/);
  expect(Buffer.from(Uint8Array.from(memo.data!)).toString()).toBe(`focal:pay:v1:${built.commitment}`);
  if (needsRecipientAta) expect(Array.from(message.instructions[0]!.data!)).toEqual([1]);

  const signed = await partiallySignTransaction([key], unsigned);
  const wire = Buffer.from(Uint8Array.from(encoder.encode(signed))).toString("base64");
  const expected = { ...payment, ...built, lastValidBlockHeight: 500, needsRecipientAta };
  expect(await verifySignedUsdcTransaction(wire, expected)).toEqual({ signature: getSignatureFromTransaction(signed) });
  expect(await verifySignedUsdcTransaction(built.unsignedTxBase64, expected)).toBeNull();
  expect(await verifySignedUsdcTransaction(wire, { ...expected, amountCents: 1133n })).toBeNull();
  expect(await verifySignedUsdcTransaction(wire, { ...expected, payeeAddress: payerAddress })).toBeNull();
  expect(await verifySignedUsdcTransaction(wire, { ...expected, id: "another-payment" })).toBeNull();

  const corrupted = Buffer.from(wire, "base64");
  corrupted[1] = corrupted[1]! ^ 1;
  expect(await verifySignedUsdcTransaction(corrupted.toString("base64"), expected)).toBeNull();
  const trailing = Buffer.concat([Buffer.from(wire, "base64"), Buffer.of(0)]);
  expect(await verifySignedUsdcTransaction(trailing.toString("base64"), expected)).toBeNull();
  const changed = await buildUsdcTransaction({ ...payment, amountCents: 1133n }, lifetime, needsRecipientAta);
  const changedSigned = await partiallySignTransaction([key], decoder.decode(Buffer.from(changed.unsignedTxBase64, "base64")));
  const changedWire = Buffer.from(Uint8Array.from(encoder.encode(changedSigned))).toString("base64");
  expect(await verifySignedUsdcTransaction(changedWire, expected)).toBeNull();
  expect(await verifySignedUsdcTransaction(changedWire, { ...expected, messageHash: changed.messageHash })).toBeNull();

  const { instructions } = decompileTransactionMessage(message);
  const legacyInstructions = instructions.map((instruction) => instruction.programAddress === MEMO_V2_PROGRAM
    ? { ...instruction, data: Buffer.from(`bluff:pay:v1:${built.commitment}`) }
    : instruction);
  const legacy = decoder.decode(Buffer.from(compile({
    feePayer: payerAddress, instructions: legacyInstructions, ...lifetime, legacy: true,
  }), "base64"));
  const legacySigned = await partiallySignTransaction([key], legacy);
  const legacyWire = Buffer.from(Uint8Array.from(encoder.encode(legacySigned))).toString("base64");
  const legacyHash = createHash("sha256").update(Uint8Array.from(legacy.messageBytes)).digest("hex");
  expect(await verifySignedUsdcTransaction(legacyWire, { ...expected, messageHash: legacyHash }))
    .toEqual({ signature: getSignatureFromTransaction(legacySigned) });
  expect(await verifySignedUsdcTransaction(legacyWire, expected)).toBeNull();
});

it("requests finalized Base64 transaction bytes and searches transaction history for the signature", async () => {
  const methods: { method: string; params: unknown[] }[] = [];
  const fetchRpc = vi.fn<typeof fetch>(async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as { id: string; method: string; params: unknown[] };
    const { method, params } = request;
    methods.push({ method, params });
    const result = method === "getTransaction" ? null : { context: { slot: 1 }, value: [null] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchRpc);
  try {
    const rpc = createPaymentRpc("https://rpc.example");
    const signature = "1".repeat(64);
    expect(await rpc.getFinalizedTransaction(signature)).toBeNull();
    expect(await rpc.signatureStatus(signature)).toEqual({ kind: "none" });
    // Kit omits an explicit finalized commitment because it is the JSON-RPC default.
    expect(methods).toEqual([
      { method: "getTransaction", params: [signature, { encoding: "base64", maxSupportedTransactionVersion: 0 }] },
      { method: "getSignatureStatuses", params: [[signature], { searchTransactionHistory: true }] },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
