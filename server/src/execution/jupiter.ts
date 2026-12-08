// Jupiter prediction, for a basket's event legs (design §B). POST /orders builds a keeper-filled
// order that Jupiter has already co-signed; the member signs it (signTransaction, so Jupiter's
// signature survives) and POST /execute submits it. Every call goes through the catalog's own
// Jupiter client, ahead of its crawl, so the two never break the rate limit between them.
//
// Before anything is signed, the build must be exactly the requoted leg: keeper-filled, signed by
// the member and Jupiter's co-signer only, the leg's side and deposit, and a price and payout no
// worse than the requote's (the basket review's rule: POST /orders takes no price limit). The
// CreateOrder2 inside is decoded and held to the same: the leg's market (by its hash, which also
// seeds the position account), side, price bound and deposit, the order account its own order ID
// derives, and the blockhash Jupiter's txMeta names, so that height is this transaction's.
//
// Closing an event leg (close.ts): an open market is sold back with POST /orders (isBuy false) for
// exactly the contracts held, checked the same way, at no less than the bid floor close.ts sets; a
// resolved market's winning side is claimed with POST /positions/{position}/claim. Neither sale nor
// claim responses have been recorded yet, so both checks fail closed on anything they don't expect.
import {
  address,
  getAddressEncoder,
  getBase58Decoder,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
  getTransactionEncoder,
  type Address,
  type SignatureBytes,
} from "@solana/kit";
import { z } from "zod";
import { config as basketConfig } from "../basket/index.ts";
import type { EventLeg } from "../basket/index.ts";
import { BPS } from "../basket/config.ts";
import { pathSegment } from "../venues/http.ts";
import type { SendResult } from "../venues/http.ts";
import { createOrder2 } from "../wallets/decode.ts";
import { ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, JUPITER_PREDICTION_PROGRAM, JUPITER_SWAP_PROGRAM, USDC_MINT } from "../wallets/policy.ts";
import type { Chain } from "./chain.ts";
import { executionConfig } from "./config.ts";

/** Jupiter's co-signer on every recorded CreateOrder2. */
export const JUPITER_COSIGNER = "AJooF3xRkSx1PUC5Y9dNZHy9LMHcx5xKhPxj4iW4jepf";

/** The catalog's Jupiter client (venues/jupiter.ts), as execution uses it. */
export interface JupiterTrading {
  trade(method: "GET" | "POST", path: string, body?: unknown): Promise<SendResult>;
}

const micro = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));
const orderSchema = z.object({
  transaction: z.string(),
  txMeta: z.object({ blockhash: z.string(), lastValidBlockHeight: z.number().int().nonnegative() }),
  requiredSigners: z.array(z.string()).optional(),
  executionModel: z.string().nullable().optional(),
  execution: z.object({ context: z.record(z.string(), z.unknown()) }),
  order: z.object({
    orderPubkey: z.string(),
    positionPubkey: z.string(),
    marketId: z.string(),
    marketIdHash: z.string().min(1),
    isYes: z.boolean(),
    isBuy: z.boolean(),
    contractsMicro: micro.optional(),
    maxBuyPriceUsd: micro.nullable(),
    payoutUsd: micro,
    requiredSigners: z.array(z.string()).optional(),
  }),
});

export interface OrderBuild {
  transaction: string;
  /** Jupiter's txMeta: checkOrder holds the transaction's own blockhash to it. */
  blockhash: string;
  lastValidBlockHeight: bigint;
  marketId: string;
  marketIdHash: string;
  context: Record<string, unknown>;
  orderPubkey: string;
  positionPubkey: string;
  contractsMicro: bigint | null;
  maxBuyPriceUsd: bigint | null;
  payoutUsd: bigint;
  requiredSigners: string[];
  executionModel: string | null;
  isYes: boolean;
  isBuy: boolean;
}

/** POST /orders for the leg. Nothing is signed; a failure here moves nothing. */
export async function createOrder(jupiter: JupiterTrading, member: string, leg: EventLeg): Promise<OrderBuild | { refused: string }> {
  const sent = await jupiter.trade("POST", "/orders", {
    ownerPubkey: member,
    marketId: leg.marketId,
    isYes: leg.outcome === "yes",
    isBuy: true,
    depositAmount: String(leg.deposit),
    depositMint: USDC_MINT,
  });
  if (sent.kind !== "response") return { refused: sent.kind };
  if (sent.status !== 200) return { refused: `status_${sent.status}` };
  const parsed = orderSchema.safeParse(sent.body);
  if (!parsed.success) return { refused: "malformed" };
  const { transaction, txMeta, requiredSigners, executionModel, execution, order } = parsed.data;
  return {
    transaction,
    blockhash: txMeta.blockhash,
    lastValidBlockHeight: BigInt(txMeta.lastValidBlockHeight),
    marketId: order.marketId,
    marketIdHash: order.marketIdHash,
    context: execution.context,
    orderPubkey: order.orderPubkey,
    positionPubkey: order.positionPubkey,
    contractsMicro: order.contractsMicro ?? null,
    maxBuyPriceUsd: order.maxBuyPriceUsd,
    payoutUsd: order.payoutUsd,
    // The schema puts it at the top level, the guide under order: read both.
    requiredSigners: [...new Set([...requiredSigners ?? [], ...order.requiredSigners ?? []])],
    executionModel: executionModel ?? null,
    isYes: order.isYes,
    isBuy: order.isBuy,
  };
}

const decodeTransaction = (base64: string) => getTransactionDecoder().decode(getBase64Encoder().encode(base64));

const pda = async (seeds: (string | Uint8Array)[]) => (await getProgramDerivedAddress({
  programAddress: address(JUPITER_PREDICTION_PROGRAM),
  seeds: seeds.map((seed) => (typeof seed === "string" ? new TextEncoder().encode(seed) : seed)),
}))[0] as string;

/** A build checked against its leg: the order account to track its fill by, derived, not taken on trust. */
export type CheckedOrder = { ok: true; orderPubkey: string; positionPubkey: string } | { ok: false; reason: string };

/** Whether the build is exactly this leg's order, and if so the order account it creates. */
export async function checkOrder(build: OrderBuild, leg: EventLeg, member: string): Promise<CheckedOrder> {
  const refuse = (reason: string): CheckedOrder => ({ ok: false, reason });
  const isYes = leg.outcome === "yes";
  if (build.executionModel !== null) return refuse("not_keeper_filled");
  const signers = new Set(build.requiredSigners);
  const signersOk = (signers.size === 1 && signers.has(member))
    || (signers.size === 2 && signers.has(member) && signers.has(JUPITER_COSIGNER));
  if (!signersOk) return refuse("signers");
  if (!build.isBuy || build.isYes !== isYes) return refuse("side");
  if (build.marketId !== leg.marketId) return refuse("market");
  const limit = leg.averagePrice + basketConfig.event.maxSlippage;
  if (build.maxBuyPriceUsd === null || build.maxBuyPriceUsd > limit) return refuse("price_worse");
  if (build.payoutUsd * BPS < leg.estimatedPayout * (BPS - executionConfig.jupiter.payoutToleranceBps)) return refuse("payout_worse");
  let decoded;
  let message;
  try {
    decoded = decodeTransaction(build.transaction);
    message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
  } catch {
    return refuse("undecodable");
  }
  if (message.version !== "legacy" && message.version !== 0) return refuse("undecodable");
  if (message.header.numSignerAccounts !== 2 || message.staticAccounts[0] !== member || message.staticAccounts[1] !== JUPITER_COSIGNER) {
    return refuse("signers");
  }
  if (!decoded.signatures[JUPITER_COSIGNER as Address]) return refuse("not_cosigned");
  if (message.lifetimeToken !== build.blockhash) return refuse("blockhash");
  const orders = message.instructions.filter((ix) => message.staticAccounts[ix.programAddressIndex] === JUPITER_PREDICTION_PROGRAM);
  const instruction = orders.length === 1 ? orders[0]! : undefined;
  const order = instruction?.data ? createOrder2(instruction.data) : null;
  if (!instruction || !order) return refuse("order_mismatch");
  if (order.marketIdHash !== build.marketIdHash) return refuse("market");
  if (!order.isBuy || order.isYes !== isYes) return refuse("side");
  const hasSwap = message.instructions.some((ix) => message.staticAccounts[ix.programAddressIndex] === JUPITER_SWAP_PROGRAM);
  const minSwappedDeposit = leg.deposit * 9_800n / 10_000n;
  const depositOk = hasSwap
    ? order.depositMicros <= leg.deposit && order.depositMicros >= minSwappedDeposit
    : order.depositMicros === leg.deposit;
  if (!depositOk) return refuse("deposit");
  if (order.maxPriceMicro > limit) return refuse("price_worse");
  // Accounts 0 and 1 are the owner, 4 the position and 5 the order, each from the message itself.
  const at = (n: number) => {
    const index = instruction.accountIndices?.[n];
    return index === undefined ? undefined : message.staticAccounts[index];
  };
  if (at(0) !== member || at(1) !== member) return refuse("owner");
  const owner = getAddressEncoder().encode(address(member)) as Uint8Array;
  const [orderPubkey, positionPubkey] = await Promise.all([
    pda(["order", owner, order.orderId]),
    pda(["position", order.marketIdHash, owner, Uint8Array.of(isYes ? 1 : 0)]),
  ]);
  if (at(5) !== orderPubkey || build.orderPubkey !== orderPubkey) return refuse("order_account");
  if (at(4) !== positionPubkey || build.positionPubkey !== positionPubkey) return refuse("position_account");
  return { ok: true, orderPubkey, positionPubkey };
}

/** Resolves a v0 transaction's lookup-table accounts in message order (writable then readonly) for the signing guard. */
export async function resolveLookupAccounts(chain: Pick<Chain, "lookupTable">, transaction: string): Promise<string[]> {
  const decoded = decodeTransaction(transaction);
  const message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
  if (message.version !== 0 || !message.addressTableLookups?.length) return [];
  const tables = await Promise.all(message.addressTableLookups.map((lookup) => chain.lookupTable(lookup.lookupTableAddress)));
  const resolved: string[] = [];
  for (const [index, lookup] of message.addressTableLookups.entries()) {
    const addresses = tables[index] ?? [];
    for (const i of lookup.writableIndexes) resolved.push(addresses[i] ?? "");
    for (const i of lookup.readonlyIndexes) resolved.push(addresses[i] ?? "");
  }
  return resolved;
}

/**
 * The order with the member's signature from Privy put in its slot, keeping Jupiter's. Privy's copy
 * must carry exactly the message Jupiter signed; whether Privy keeps Jupiter's signature or drops
 * it, the result is the same transaction.
 */
export function withMemberSignature(original: string, signedByPrivy: string, member: string): string {
  const ours = decodeTransaction(original);
  const theirs = decodeTransaction(signedByPrivy);
  const same = ours.messageBytes.length === theirs.messageBytes.length && ours.messageBytes.every((b, i) => b === theirs.messageBytes[i]);
  if (!same) throw new Error("Privy signed a different message");
  const signature = theirs.signatures[member as Address];
  if (!signature || signature.every((b) => b === 0)) throw new Error("Privy returned no member signature");
  const merged = { ...ours, signatures: { ...ours.signatures, [member]: signature as SignatureBytes } };
  return getBase64Decoder().decode(getTransactionEncoder().encode(merged));
}

/** The member's signature: the transaction's ID, since the member is the fee payer. */
export function memberSignature(transaction: string, member: string): string {
  const signature = decodeTransaction(transaction).signatures[member as Address];
  if (!signature) throw new Error("No member signature");
  return getBase58Decoder().decode(signature);
}

/** POST /execute. Whatever it says, the chain is what settles the landing (run.ts). */
export async function execute(jupiter: JupiterTrading, signedTransaction: string, context: Record<string, unknown>): Promise<"success" | "failed" | "unknown"> {
  const sent = await jupiter.trade("POST", "/execute", { signedTransaction, context });
  if (sent.kind !== "response") return sent.kind === "not_sent" ? "failed" : "unknown";
  const status = (sent.body as { status?: unknown } | undefined)?.status;
  return sent.status === 200 && status === "Success" ? "success" : sent.status === 200 && status === "Failed" ? "failed" : "unknown";
}

export type FillStatus = "filled" | "failed" | "pending" | "unknown";

/** GET /orders/status/{orderPubkey}: created, partiallyfilled, filled or failed. */
export async function orderStatus(jupiter: JupiterTrading, orderPubkey: string): Promise<FillStatus> {
  const path = pathSegment(orderPubkey);
  if (!path) return "unknown";
  const sent = await jupiter.trade("GET", `/orders/status/${path}`);
  if (sent.kind !== "response" || sent.status !== 200) return "unknown";
  const body = sent.body as { status?: unknown; latestEventType?: unknown; data?: { status?: unknown; latestEventType?: unknown } } | undefined;
  const status = String(body?.status ?? body?.data?.status ?? "").toLowerCase();
  const latestEvent = String(body?.latestEventType ?? body?.data?.latestEventType ?? "").toLowerCase();
  if (status === "filled") return "filled";
  if ((status === "partially_filled" || status === "partiallyfilled") && latestEvent === "order_closed") return "filled";
  if (status === "failed") return "failed";
  return ["created", "partiallyfilled", "partially_filled", "pending"].includes(status) ? "pending" : "unknown";
}

/**
 * `${marketId}:${outcome}` for the member's open positions, or null when Jupiter can't say (the
 * plan then counts every event leg as a new position, the costlier case).
 */
export async function heldPositions(jupiter: JupiterTrading, member: string): Promise<Set<string> | null> {
  const sent = await jupiter.trade("GET", `/positions?${new URLSearchParams({ ownerPubkey: member })}`);
  if (sent.kind !== "response" || sent.status !== 200) return null;
  const body = sent.body as { data?: unknown } | unknown[] | undefined;
  const rows = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown })?.data) ? (body as { data: unknown[] }).data : null;
  if (!rows) return null;
  const held = new Set<string>();
  for (const row of rows) {
    const { marketId, isYes } = (row ?? {}) as { marketId?: unknown; isYes?: unknown };
    if (typeof marketId === "string" && typeof isYes === "boolean") held.add(`${marketId}:${isYes ? "yes" : "no"}`);
  }
  return held;
}

/** The member's live open contracts and position PDA for one side of one market, or null when Jupiter can't say. */
export async function livePosition(
  jupiter: JupiterTrading, member: string, marketId: string, outcome: "yes" | "no",
): Promise<{ positionPubkey?: string; contractsMicro: bigint } | null> {
  const sent = await jupiter.trade("GET", `/positions?${new URLSearchParams({ ownerPubkey: member })}`);
  if (sent.kind !== "response" || sent.status !== 200) return null;
  const body = sent.body as { data?: unknown } | unknown[] | undefined;
  const rows = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown })?.data) ? (body as { data: unknown[] }).data : null;
  if (!rows) return null;
  const wantYes = outcome === "yes";
  const found = rows.find((row) => {
    const r = (row ?? {}) as { marketId?: unknown; isYes?: unknown };
    return r.marketId === marketId && r.isYes === wantYes;
  }) as { pubkey?: unknown; positionPubkey?: unknown; contractsMicro?: unknown; contracts?: unknown } | undefined;
  if (!found) return { contractsMicro: 0n };
  const rawMicro = found.contractsMicro;
  const contractsMicro = typeof rawMicro === "string" && /^\d+$/.test(rawMicro)
    ? BigInt(rawMicro)
    : typeof rawMicro === "number" && Number.isInteger(rawMicro) && rawMicro >= 0
      ? BigInt(rawMicro)
      : null;
  if (contractsMicro === null) return null;
  const pubkey = typeof found.pubkey === "string" ? found.pubkey : typeof found.positionPubkey === "string" ? found.positionPubkey : undefined;
  return { ...(pubkey ? { positionPubkey: pubkey } : {}), contractsMicro };
}

// ---------------------------------------------------------------------------------------------
// Closing an event leg.

/** The contracts a member holds on one side of one market, to sell at no less than `minSellPriceUsd` a contract. */
export interface SellLeg {
  marketId: string;
  outcome: "yes" | "no";
  contractsMicro: bigint;
  minSellPriceUsd: bigint;
  /** The member's on-chain position PDA, required by Jupiter's POST /orders for sells. */
  positionPubkey?: string;
}

const sellSchema = orderSchema.extend({
  order: orderSchema.shape.order.extend({ maxBuyPriceUsd: micro.nullable().optional(), payoutUsd: micro.nullable().optional() }),
});

export type SellBuild = Omit<OrderBuild, "maxBuyPriceUsd" | "payoutUsd"> & {
  /** What Jupiter quotes the sale pays, when it says. */
  payoutUsd: bigint | null;
};

/** POST /orders selling the leg's contracts. Nothing is signed; a failure here moves nothing. */
export async function createSellOrder(jupiter: JupiterTrading, member: string, leg: SellLeg): Promise<SellBuild | { refused: string }> {
  if (leg.contractsMicro <= 0n) return { refused: "no_contracts" };
  const sent = await jupiter.trade("POST", "/orders", {
    ownerPubkey: member,
    marketId: leg.marketId,
    isYes: leg.outcome === "yes",
    isBuy: false,
    contractsMicro: String(leg.contractsMicro),
    ...(leg.positionPubkey ? { positionPubkey: leg.positionPubkey } : {}),
    depositMint: USDC_MINT,
  });
  if (sent.kind !== "response") return { refused: sent.kind };
  if (sent.status !== 200) return { refused: `status_${sent.status}` };
  const parsed = sellSchema.safeParse(sent.body);
  if (!parsed.success) return { refused: "malformed" };
  const { transaction, txMeta, requiredSigners, executionModel, execution, order } = parsed.data;
  return {
    transaction,
    blockhash: txMeta.blockhash,
    lastValidBlockHeight: BigInt(txMeta.lastValidBlockHeight),
    marketId: order.marketId,
    marketIdHash: order.marketIdHash,
    context: execution.context,
    orderPubkey: order.orderPubkey,
    positionPubkey: order.positionPubkey,
    contractsMicro: order.contractsMicro ?? null,
    payoutUsd: order.payoutUsd ?? null,
    requiredSigners: [...new Set([...requiredSigners ?? [], ...order.requiredSigners ?? []])],
    executionModel: executionModel ?? null,
    isYes: order.isYes,
    isBuy: order.isBuy,
  };
}

/**
 * Whether the build sells exactly the leg's contracts and nothing else: keeper-filled, signed by the
 * member and Jupiter's co-signer only, its blockhash Jupiter's own, one CreateOrder2 owned by the
 * member that deposits nothing, and a price bound and quoted payout no worse than the floor.
 */
export async function checkSellOrder(build: SellBuild, leg: SellLeg, member: string): Promise<CheckedOrder> {
  const refuse = (reason: string): CheckedOrder => ({ ok: false, reason });
  const isYes = leg.outcome === "yes";
  const { contractScale } = basketConfig.event;
  if (build.executionModel !== null) return refuse("not_keeper_filled");
  const signers = new Set(build.requiredSigners);
  const signersOk = (signers.size === 1 && signers.has(member))
    || (signers.size === 2 && signers.has(member) && signers.has(JUPITER_COSIGNER));
  if (!signersOk) return refuse("signers");
  if (build.isBuy || build.isYes !== isYes) return refuse("side");
  if (build.marketId !== leg.marketId) return refuse("market");
  if (build.contractsMicro !== null && build.contractsMicro !== leg.contractsMicro) return refuse("contracts");
  if (build.payoutUsd !== null && build.payoutUsd * contractScale < leg.contractsMicro * leg.minSellPriceUsd) return refuse("price_worse");
  let decoded;
  let message;
  try {
    decoded = decodeTransaction(build.transaction);
    message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
  } catch {
    return refuse("undecodable");
  }
  if (message.version !== "legacy" && message.version !== 0) return refuse("undecodable");
  if (message.header.numSignerAccounts !== 2 || message.staticAccounts[0] !== member || message.staticAccounts[1] !== JUPITER_COSIGNER) {
    return refuse("signers");
  }
  if (!decoded.signatures[JUPITER_COSIGNER as Address]) return refuse("not_cosigned");
  if (message.lifetimeToken !== build.blockhash) return refuse("blockhash");
  const orders = message.instructions.filter((ix) => message.staticAccounts[ix.programAddressIndex] === JUPITER_PREDICTION_PROGRAM);
  const instruction = orders.length === 1 ? orders[0]! : undefined;
  const order = instruction?.data ? createOrder2(instruction.data) : null;
  if (!instruction || !order) return refuse("order_mismatch");
  if (order.marketIdHash !== build.marketIdHash) return refuse("market");
  if (order.isBuy || order.isYes !== isYes) return refuse("side");
  if (order.contractsMicro !== leg.contractsMicro) return refuse("contracts");
  if (order.depositMicros !== 0n) return refuse("deposit");
  // On a sale the price field bounds what each contract sells for; below the floor, it stops.
  if (order.maxPriceMicro < leg.minSellPriceUsd) return refuse("price_worse");
  const at = (n: number) => {
    const index = instruction.accountIndices?.[n];
    return index === undefined ? undefined : message.staticAccounts[index];
  };
  if (at(0) !== member || at(1) !== member) return refuse("owner");
  const owner = getAddressEncoder().encode(address(member)) as Uint8Array;
  const [orderPubkey, positionPubkey] = await Promise.all([
    pda(["order", owner, order.orderId]),
    pda(["position", order.marketIdHash, owner, Uint8Array.of(isYes ? 1 : 0)]),
  ]);
  if (at(5) !== orderPubkey || build.orderPubkey !== orderPubkey) return refuse("order_account");
  if (at(4) !== positionPubkey || build.positionPubkey !== positionPubkey) return refuse("position_account");
  return { ok: true, orderPubkey, positionPubkey };
}

const claimSchema = z.object({
  transaction: z.string(),
  txMeta: z.object({ blockhash: z.string(), lastValidBlockHeight: z.number().int().nonnegative() }),
  execution: z.object({ context: z.record(z.string(), z.unknown()) }).optional(),
});

export interface ClaimBuild {
  transaction: string;
  blockhash: string;
  lastValidBlockHeight: bigint;
  context: Record<string, unknown>;
}

/** POST /positions/{position}/claim for a resolved market's winning side. Nothing is signed here. */
export async function createClaimOrder(jupiter: JupiterTrading, member: string, positionPubkey: string): Promise<ClaimBuild | { refused: string }> {
  const path = pathSegment(positionPubkey);
  if (!path) return { refused: "position" };
  const sent = await jupiter.trade("POST", `/positions/${path}/claim`, { ownerPubkey: member });
  if (sent.kind !== "response") return { refused: sent.kind };
  if (sent.status !== 200) return { refused: `status_${sent.status}` };
  const parsed = claimSchema.safeParse(sent.body);
  if (!parsed.success) return { refused: "malformed" };
  const { transaction, txMeta, execution } = parsed.data;
  return {
    transaction, blockhash: txMeta.blockhash, lastValidBlockHeight: BigInt(txMeta.lastValidBlockHeight), context: execution?.context ?? {},
  };
}

/**
 * Whether the claim only pays out this position to the member: the member pays its fee, signs it
 * (Jupiter's co-signer may too), its blockhash is Jupiter's own, it calls only Jupiter prediction
 * (never CreateOrder2), the compute budget and the token-account program, and Jupiter's instruction
 * names the position.
 */
export function checkClaimOrder(build: ClaimBuild, member: string, positionPubkey: string): { ok: true } | { ok: false; reason: string } {
  const refuse = (reason: string) => ({ ok: false as const, reason });
  let message;
  try {
    message = getCompiledTransactionMessageDecoder().decode(decodeTransaction(build.transaction).messageBytes);
  } catch {
    return refuse("undecodable");
  }
  if (message.version !== "legacy" && message.version !== 0) return refuse("undecodable");
  const keys = message.staticAccounts;
  const signers = keys.slice(0, message.header.numSignerAccounts);
  if (keys[0] !== member || !signers.every((signer) => signer === member || signer === JUPITER_COSIGNER)) return refuse("signers");
  if (message.lifetimeToken !== build.blockhash) return refuse("blockhash");
  let claims = 0;
  for (const instruction of message.instructions) {
    const program = keys[instruction.programAddressIndex];
    if (program === COMPUTE_BUDGET_PROGRAM || program === ASSOCIATED_TOKEN_PROGRAM) continue;
    if (program !== JUPITER_PREDICTION_PROGRAM) return refuse("program_not_allowed");
    if (instruction.data && createOrder2(instruction.data)) return refuse("order_in_claim");
    if (!(instruction.accountIndices ?? []).some((index) => keys[index] === positionPubkey)) return refuse("position_account");
    claims += 1;
  }
  return claims === 1 ? { ok: true } : refuse("claim_mismatch");
}
