// Stand-ins for everything outside Bluff in the execution tests: the chain, Phoenix's API,
// Jupiter (prediction and swap) and Privy. The guard, the signer and every instruction builder are
// the real ones, so each transaction a test signs passes the same checks a live one would.
// Nothing here reaches Privy, an RPC or a venue.
import { readFileSync } from "node:fs";
import {
  address,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type SignatureBytes,
} from "@solana/kit";
import { vi } from "vitest";
import { decideOffer } from "../../src/basket/index.ts";
import type { Basket, EventBelief, EventLeg, PriceBelief } from "../../src/basket/index.ts";
import type { Chain } from "../../src/execution/chain.ts";
import { compile } from "../../src/execution/chain.ts";
import type { SwapApi, SwapBuild } from "../../src/execution/gas.ts";
import { JUPITER_COSIGNER } from "../../src/execution/jupiter.ts";
import type { PhoenixApi, PhoenixKeys, PhoenixMarket } from "../../src/execution/phoenix.ts";
import type { Quotes } from "../../src/execution/run.ts";
import type { SendResult } from "../../src/venues/http.ts";
import { loadCatalog, now } from "../fixtures/load.ts";
import { ix } from "../wallets/helpers.ts";

export { now };
export const catalog = loadCatalog("explicit");

const swapFixture = JSON.parse(readFileSync(new URL("../fixtures/execution/swap-v2-build.json", import.meta.url), "utf8")) as SwapBuild;
/** The recorded swap build's taker. Execution tests use it as the member, so the recorded build fits. */
export const TAKER = swapFixture.swapInstruction.accounts[0]!.pubkey;

const belief: PriceBelief = {
  kind: "price", id: "belief", groupId: "demo", memberId: "sam", messageIds: ["sam-1"], quote: "lol jensen's cooking again",
  subject: "NVIDIA", ticker: "NVDA", assetClass: "equity", direction: "up", horizon: "weeks", confidence: "high", tell: null, at: now,
};

export function card(override: Partial<PriceBelief> = {}): Basket {
  const decision = decideOffer({ ...belief, ...override }, { id: "sam", name: "sam" }, [], catalog, now);
  if (decision.kind !== "offer") throw new Error(`no offer: ${decision.reason}`);
  return decision.basket;
}

/** NVDA long perp plus a YES on "NVDA hits $176 by dec 31": $4.92 + $5. */
export const paired = card();
/** NVDA long perp only. */
export const perpOnly = card({ confidence: "medium" });
/** The paired card's event leg on its own, as an event belief's basket. */
export const eventOnly: Basket = (() => {
  const event = paired.legs.find((leg): leg is EventLeg => leg.kind === "event")!;
  const claim: EventBelief = { ...belief, kind: "event", claim: "nvda hits 176", stance: "yes", topics: ["nvda"] } as unknown as EventBelief;
  return { ...paired, belief: claim, instrument: null, legs: [event], budget: event.deposit, maxLoss: event.deposit };
})();

export const ASSET_IDS = new Map([["NVDA", 7]]);
export const MARKET: PhoenixMarket = {
  symbol: "NVDA", assetId: 7, marketPubkey: "71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2",
  splinePubkey: "EVhkquLbfm5rDRXtZu9FoyDSXX5mYq2EYU6yD8zfKEqM", tickSize: 10, baseLotsDecimals: 3,
};
export const KEYS: PhoenixKeys = {
  canonicalMint: "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A",
  globalVault: "HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK",
  perpAssetMap: "2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok",
  globalTraderIndex: ["csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu"],
  activeTraderBuffer: ["2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ"],
};

/** A chain whose balances, accounts and statuses the test sets. */
export function fakeChain() {
  const state = {
    lamports: [] as bigint[],
    usdc: 100_000_000n as bigint | null,
    accounts: new Map<string, Uint8Array>(),
    statuses: new Map<string, "landed" | "failed">(),
    byAddress: new Map<string, string[]>(),
    height: 100n,
    /** What a signature nobody set reads as. */
    defaultStatus: "landed" as "landed" | "failed" | "none",
  };
  let lastLamports = 0n;
  const chain: Chain = {
    lamports: vi.fn(async () => {
      lastLamports = state.lamports.length ? state.lamports.shift()! : lastLamports;
      return lastLamports;
    }),
    tokenBalance: vi.fn(async () => state.usdc),
    accounts: vi.fn(async (addresses: readonly string[]) => addresses.map((a) => state.accounts.get(a) ?? null)),
    latestBlockhash: vi.fn(async () => ({ blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 150n })),
    blockHeight: vi.fn(async () => state.height),
    signatureStatus: vi.fn(async (signature: string) => state.statuses.get(signature) ?? state.defaultStatus),
    signaturesFor: vi.fn(async (account) => state.byAddress.get(account) ?? []),
    simulateUnits: vi.fn(async () => null),
    lookupTable: vi.fn(async () => []),
  };
  return { chain, state };
}

/** Jupiter's swap build for any amount and the recorded taker: the recorded build, re-amounted. */
export const fakeSwap: SwapApi = vi.fn(async (usdcMicros: bigint, taker: string) => {
  if (taker !== TAKER) throw new Error("The recorded build is for its own taker");
  const data = Buffer.from(swapFixture.swapInstruction.data, "base64");
  data.writeBigUInt64LE(usdcMicros, 8);
  const lamports = usdcMicros * 13_757_844n / 1_000_000n;
  return {
    ...swapFixture, inAmount: String(usdcMicros), outAmount: String(lamports),
    swapInstruction: { ...swapFixture.swapInstruction, data: data.toString("base64") },
  };
});

export function fakePhoenix(): PhoenixApi & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    keys: vi.fn(async () => KEYS),
    markets: vi.fn(async () => [MARKET]),
    buildRegister: vi.fn(async (member: string) => ({
      instructions: [{ programId: "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", keys: [{ pubkey: member, isSigner: true, isWritable: true }], data: [1, 2, 3] }],
      traderPda: "ChbhGFTGTe63Vq7JF9ZbWKSaMbhHVHTrx6AptcZWUBAb",
      includeRegisterTrader: true,
    })),
    sendRegister: vi.fn(async (_member: string, signed: string) => {
      sent.push(signed);
      return { kind: "sent" as const, signature: "phoenix" };
    }),
  };
}

const filled = (bytes: number, value: number) => new Uint8Array(bytes).fill(value) as SignatureBytes;

/** Jupiter's CreateOrder2 for the leg, built like the recorded ones and co-signed. */
export function orderTransaction(member: string, deposit: bigint): string {
  const order = ix.createOrder2(deposit, { owner: member });
  const unsigned = compile({ feePayer: member, instructions: [order], blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 150n });
  const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(unsigned));
  const cosigned = { ...decoded, signatures: { ...decoded.signatures, [JUPITER_COSIGNER]: filled(64, 9) } };
  return getBase64Decoder().decode(getTransactionEncoder().encode(cosigned));
}

/** Signs as Privy would: the member's slot filled; optionally dropping Jupiter's signature. */
export function privySigns(transaction: string, member: string, { dropJupiter = false } = {}): string {
  const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
  const signatures: Record<string, SignatureBytes | null> = { ...decoded.signatures, [member]: filled(64, 7) };
  if (dropJupiter) signatures[JUPITER_COSIGNER] = null;
  return getBase64Decoder().decode(getTransactionEncoder().encode({ ...decoded, signatures: signatures as typeof decoded.signatures }));
}

export function fakeJupiter(member: string, leg: () => EventLeg, overrides: Partial<Record<string, () => SendResult>> = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const respond = (body: unknown, status = 200): SendResult => ({ kind: "response", status, body });
  const trade = vi.fn(async (method: "GET" | "POST", path: string, body?: unknown): Promise<SendResult> => {
    calls.push({ method, path, body });
    // Overrides are keyed by method and path prefix: "POST /orders", "GET /orders/status", …
    const match = Object.keys(overrides).filter((k) => `${method} ${path}`.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    if (match) return overrides[match]!();
    if (method === "POST" && path === "/orders") {
      const current = leg();
      return respond({
        transaction: orderTransaction(member, BigInt((body as { depositAmount: string }).depositAmount)),
        txMeta: { blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 150 },
        requiredSigners: [member, JUPITER_COSIGNER],
        executionModel: null,
        execution: { endpoint: "/api/v1/execute", context: { type: "create_order" } },
        order: {
          orderPubkey: "F1KaUvrdW2g8E9DHtYeRyoHZCr2m3nyzfTTjb5wnM4An", positionPubkey: "AsrvA1e6bAWfpw3MbYZxa37nbzR7WUJfwjPVG5BHd9PT",
          isYes: current.outcome === "yes", isBuy: true, contractsMicro: String(current.estimatedContractsMicro),
          maxBuyPriceUsd: String(current.averagePrice), payoutUsd: String(current.estimatedPayout),
        },
      });
    }
    if (method === "POST" && path === "/execute") return respond({ status: "Success", signature: "x" });
    if (method === "GET" && path.startsWith("/orders/status/")) return respond({ status: "filled" });
    if (method === "GET" && path.startsWith("/positions")) return respond({ data: [] });
    return respond({}, 404);
  });
  return { jupiter: { trade }, calls };
}

/** The fixture catalog, as fresh as the test's clock. */
export const fakeQuotes: Quotes = {
  forTime: () => ({ ...catalog, asOf: now }),
  refreshMarkets: async (ids) => new Map(ids.flatMap((id) => {
    const market = catalog.events.find((m) => m.marketId === id);
    return market ? [[id, { market, asOf: now }] as const] : [];
  })),
};

export { address };
