// Jupiter prediction, for a basket's event legs (design §B). POST /orders builds a keeper-filled
// order that Jupiter has already co-signed; the member signs it (signTransaction, so Jupiter's
// signature survives) and POST /execute submits it. Every call goes through the catalog's own
// Jupiter client, ahead of its crawl, so the two never break the rate limit between them.
//
// Before anything is signed, the build must be exactly the requoted leg: keeper-filled, signed by
// the member and Jupiter's co-signer only, the leg's side and deposit, and a price and payout no
// worse than the requote's (the basket review's rule: POST /orders takes no price limit).
import {
  getBase58Decoder,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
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
import { JUPITER_PREDICTION_PROGRAM, USDC_MINT } from "../wallets/policy.ts";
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
  lastValidBlockHeight: bigint;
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
    lastValidBlockHeight: BigInt(txMeta.lastValidBlockHeight),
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

/** Why the build can't be signed for this leg, or null when it can. */
export function checkOrder(build: OrderBuild, leg: EventLeg, member: string): string | null {
  if (build.executionModel !== null) return "not_keeper_filled";
  const signers = new Set(build.requiredSigners);
  if (signers.size !== 2 || !signers.has(member) || !signers.has(JUPITER_COSIGNER)) return "signers";
  if (!build.isBuy || build.isYes !== (leg.outcome === "yes")) return "side";
  const limit = leg.averagePrice + basketConfig.event.maxSlippage;
  if (build.maxBuyPriceUsd === null || build.maxBuyPriceUsd > limit) return "price_worse";
  if (build.payoutUsd * BPS < leg.estimatedPayout * (BPS - executionConfig.jupiter.payoutToleranceBps)) return "payout_worse";
  let decoded;
  try {
    decoded = decodeTransaction(build.transaction);
  } catch {
    return "undecodable";
  }
  const message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
  if (message.version === 1) return "undecodable";
  if (message.header.numSignerAccounts !== 2 || message.staticAccounts[0] !== member || message.staticAccounts[1] !== JUPITER_COSIGNER) {
    return "signers";
  }
  if (!decoded.signatures[JUPITER_COSIGNER as Address]) return "not_cosigned";
  const orders = message.instructions.filter((ix) => message.staticAccounts[ix.programAddressIndex] === JUPITER_PREDICTION_PROGRAM);
  const order = orders.length === 1 && orders[0]!.data ? createOrder2(orders[0]!.data) : null;
  if (!order || order.depositMicros !== leg.deposit || order.isYes !== (leg.outcome === "yes") || !order.isBuy) return "order_mismatch";
  return null;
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
  const body = sent.body as { status?: unknown; data?: { status?: unknown } } | undefined;
  const status = String(body?.status ?? body?.data?.status ?? "").toLowerCase();
  if (status === "filled") return "filled";
  if (status === "failed") return "failed";
  return ["created", "partiallyfilled", "pending"].includes(status) ? "pending" : "unknown";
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
