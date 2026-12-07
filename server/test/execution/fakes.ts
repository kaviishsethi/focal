// Stand-ins for everything outside focal in the execution tests: the chain, Phoenix's API,
// Jupiter (prediction and swap) and Privy. The guard, the signer and every instruction builder are
// the real ones, so each transaction a test signs passes the same checks a live one would.
// Nothing here reaches Privy, an RPC or a venue.
import { readFileSync } from "node:fs";
import {
  address,
  getAddressEncoder,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  getProgramDerivedAddress,
  getTransactionEncoder,
  type SignatureBytes,
} from "@solana/kit";
import { buildOnboardTraderDelegatedIx, buildRegisterTraderIx } from "@ellipsis-labs/rise";
import { AccountRole, type Instruction } from "@solana/kit";
import { vi } from "vitest";
import { decideOffer, keepOnly } from "../../src/basket/index.ts";
import type { Basket, EventBelief, EventLeg, PriceBelief } from "../../src/basket/index.ts";
import type { Chain, SignatureStatus } from "../../src/execution/chain.ts";
import { compile } from "../../src/execution/chain.ts";
import type { SwapApi, SwapBuild } from "../../src/execution/gas.ts";
import type { SpotSwapApi, SpotSwapBuild } from "../../src/execution/spot.ts";
import { spotToken } from "../../src/venues/spot.ts";
import { associatedTokenAccount } from "../../src/wallets/sign.ts";
import { JUPITER_COSIGNER } from "../../src/execution/jupiter.ts";
import { traderAccount } from "../../src/execution/phoenix.ts";
import type { PhoenixApi, PhoenixKeys, PhoenixMarket } from "../../src/execution/phoenix.ts";
import type { Quotes } from "../../src/execution/run.ts";
import type { SendResult } from "../../src/venues/http.ts";
import { JUPITER_PREDICTION_PROGRAM, USDC_MINT as USDC } from "../../src/wallets/policy.ts";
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
  const decision = decideOffer({ ...belief, ...override }, [], catalog, now);
  if (decision.kind !== "offer") throw new Error(`no offer: ${decision.reason}`);
  return decision.basket;
}

/** NVDA long perp plus a YES on "NVDA hits $176 by dec 31", quoted at one lot and $5. */
export const paired = card();
/** NVDA long perp only: the paired card with its event leg dropped. */
export const perpOnly = keepOnly(paired, "perp")!;
/** The paired card's event leg on its own, as an event belief's basket. */
export const eventOnly: Basket = (() => {
  const event = paired.legs.find((leg): leg is EventLeg => leg.kind === "event")!;
  const claim: EventBelief = { ...belief, kind: "event", claim: "nvda hits 176", stance: "yes", topics: ["nvda"] } as unknown as EventBelief;
  return { ...paired, belief: claim, instrument: null, legs: [event] };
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

/** Statuses as the chain reports them. */
export const LANDED: SignatureStatus = { kind: "seen", commitment: "confirmed", failed: false };
export const PROCESSED: SignatureStatus = { kind: "seen", commitment: "processed", failed: false };
export const FAILED: SignatureStatus = { kind: "seen", commitment: "confirmed", failed: true };
export const FAILED_FINAL: SignatureStatus = { kind: "seen", commitment: "finalized", failed: true };
export const NONE: SignatureStatus = { kind: "none" };

/** A chain whose balances, accounts and statuses the test sets. */
export function fakeChain() {
  const state = {
    lamports: [] as bigint[],
    usdc: 100_000_000n as bigint | null,
    accounts: new Map<string, Uint8Array>(),
    statuses: new Map<string, SignatureStatus>(),
    /** The confirmed height; `finalized` defaults to it. */
    height: 100n,
    finalized: undefined as bigint | undefined,
    /** What a signature nobody set reads as. */
    defaultStatus: LANDED,
    /** Every status read throws, as an RPC outage does. */
    down: false,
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
    blockHeight: vi.fn(async (commitment: "confirmed" | "finalized") => (commitment === "finalized" ? state.finalized ?? state.height : state.height)),
    signatureStatus: vi.fn(async (signature: string) => {
      if (state.down) throw new Error("RPC unavailable");
      return state.statuses.get(signature) ?? state.defaultStatus;
    }),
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

/** What the spot swap fake fills at: micro-USD per whole token by mint, and how far under that price it fills. */
export const spotFill = { prices: new Map<string, bigint>(), slipBps: 0n };

/**
 * Jupiter's spot swap build for the recorded taker: the recorded USDC→SOL build with route_v2's source and
 * destination accounts and mints, its setup's created account and its amounts swapped for the request's, and no cleanup
 * (wrapAndUnwrapSol=false). It fills at spotFill's price for the token, less spotFill.slipBps.
 */
export const fakeSpotSwap = vi.fn<SpotSwapApi>(async ({ inputMint, outputMint, amount, taker }): Promise<SpotSwapBuild> => {
  if (taker !== TAKER) throw new Error("The recorded build is for its own taker");
  const buying = inputMint === USDC;
  const token = spotToken(buying ? outputMint : inputMint);
  const price = token && spotFill.prices.get(token.mint);
  if (!token || !price) throw new Error("No fill price for the token");
  const scale = 10n ** BigInt(token.decimals);
  const fair = buying ? amount * scale / price : amount * price / scale;
  const out = fair * (10_000n - spotFill.slipBps) / 10_000n;
  const [source, destination] = await Promise.all([associatedTokenAccount(taker, inputMint), associatedTokenAccount(taker, outputMint)]);
  const data = Buffer.from(swapFixture.swapInstruction.data, "base64");
  data.writeBigUInt64LE(amount, 8);
  data.writeBigUInt64LE(out, 16);
  const accounts = swapFixture.swapInstruction.accounts.map((account, index) => {
    const replaced = [undefined, source, destination, inputMint, outputMint][index];
    return replaced ? { ...account, pubkey: replaced } : account;
  });
  const [setup] = swapFixture.setupInstructions;
  return {
    ...swapFixture, inputMint, outputMint, inAmount: String(amount), outAmount: String(out),
    setupInstructions: [{ ...setup!, accounts: setup!.accounts.map((account, index) => (
      index === 1 ? { ...account, pubkey: destination } : index === 3 ? { ...account, pubkey: outputMint } : account)) }],
    swapInstruction: { ...swapFixture.swapInstruction, accounts, data: data.toString("base64") },
    cleanupInstruction: null,
  };
});

export function fakePhoenix(): PhoenixApi & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    keys: vi.fn(async () => KEYS),
    markets: vi.fn(async () => [MARKET]),
    // Phoenix's build-register-ixs: register the cross account at 32 positions, then its onboarding grant.
    buildRegister: vi.fn(async (member: string) => {
      const cross = await traderAccount(member, 0);
      const asApi = (ix: Instruction) => ({
        programId: ix.programAddress as string,
        keys: (ix.accounts ?? []).map((a) => ({
          pubkey: a.address as string, isSigner: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER,
          isWritable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER,
        })),
        data: [...ix.data!],
      });
      const arena = (list: string[]) => list.map((a) => address(a)) as never;
      return {
        instructions: [
          asApi(buildRegisterTraderIx({
            payer: member as never, trader: member as never, traderAccount: cross as never, maxPositions: 32n, traderPdaIndex: 0, traderSubaccountIndex: 0,
          }) as Instruction),
          asApi(buildOnboardTraderDelegatedIx({
            authority: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" as never, permissionAccount: "9H71btLSR6hAHKCvv9mt7iD1NDbTZHYF6HsWvkSYWtzo" as never,
            traderAccount: cross as never, globalTraderIndex: arena(KEYS.globalTraderIndex), activeTraderBuffer: arena(KEYS.activeTraderBuffer),
          }) as Instruction),
        ],
        traderPda: cross,
        includeRegisterTrader: true,
      };
    }),
    sendRegister: vi.fn(async (_member: string, signed: string) => {
      sent.push(signed);
      return { kind: "sent" as const, signature: "phoenix" };
    }),
  };
}

const filled = (bytes: number, value: number) => new Uint8Array(bytes).fill(value) as SignatureBytes;

export const ORDER_ID = "8fc6b85bb7ca4f429217de342c7c85cc";
export const MARKET_HASH = "4f860c28479aced2c4d3e20626d54370";

const jupiterPda = async (seeds: (string | Uint8Array)[]) => (await getProgramDerivedAddress({
  programAddress: address(JUPITER_PREDICTION_PROGRAM), seeds: seeds.map((x) => (typeof x === "string" ? new TextEncoder().encode(x) : x)),
}))[0] as string;

/** The order and position accounts a CreateOrder2 creates: PDA("order", owner, ID), PDA("position", hash, owner, isYes). */
export async function orderAccounts(member: string, { orderId = ORDER_ID, marketIdHash = MARKET_HASH, isYes = true } = {}) {
  const owner = getAddressEncoder().encode(address(member)) as Uint8Array;
  return {
    order: await jupiterPda(["order", owner, orderId]),
    position: await jupiterPda(["position", marketIdHash, owner, Uint8Array.of(isYes ? 1 : 0)]),
  };
}

/** Jupiter's CreateOrder2 for the leg, built like the recorded ones and co-signed. */
export async function orderTransaction(member: string, deposit: bigint, {
  marketIdHash = MARKET_HASH, isYes = true, maxPrice = 820_000n, blockhash = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k",
} = {}): Promise<string> {
  const accounts = await orderAccounts(member, { marketIdHash, isYes });
  const order = ix.createOrder2(deposit, { owner: member, isYes, marketIdHash, maxPrice, order: accounts.order, position: accounts.position });
  const unsigned = compile({ feePayer: member, instructions: [order], blockhash, lastValidBlockHeight: 150n });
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

/** What a POST /orders build may differ in from the leg's own: a stale or mismatched build. */
export interface BuildChanges {
  /** The market the response names. */
  marketId?: string;
  /** The market hash in the response and in the transaction, separately. */
  responseHash?: string;
  transactionHash?: string;
  /** The transaction's blockhash, against txMeta's. */
  transactionBlockhash?: string;
  maxPrice?: bigint;
  /** The order account the response names. */
  orderPubkey?: string;
  /** The side and deposit inside the transaction. */
  transactionIsYes?: boolean;
  transactionDeposit?: bigint;
}

export function fakeJupiter(member: string, leg: () => EventLeg, overrides: Partial<Record<string, () => SendResult>> = {}, changes: BuildChanges = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const respond = (body: unknown, status = 200): SendResult => ({ kind: "response", status, body });
  const trade = vi.fn(async (method: "GET" | "POST", path: string, body?: unknown): Promise<SendResult> => {
    calls.push({ method, path, body });
    // Overrides are keyed by method and path prefix: "POST /orders", "GET /orders/status", …
    const match = Object.keys(overrides).filter((k) => `${method} ${path}`.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    if (match) return overrides[match]!();
    if (method === "POST" && path === "/orders") {
      const current = leg();
      const request = body as { depositAmount: string; isYes: boolean; marketId: string };
      // Jupiter quotes the deposit asked for: the leg's contracts and payout at its own deposit, scaled to it.
      const asked = BigInt(request.depositAmount);
      const scaled = (micros: bigint) => micros * asked / current.deposit;
      const hash = changes.responseHash ?? MARKET_HASH;
      const isYes = changes.transactionIsYes ?? request.isYes;
      const accounts = await orderAccounts(member, { marketIdHash: changes.transactionHash ?? MARKET_HASH, isYes });
      return respond({
        transaction: await orderTransaction(member, changes.transactionDeposit ?? BigInt(request.depositAmount), {
          marketIdHash: changes.transactionHash ?? MARKET_HASH, isYes, maxPrice: changes.maxPrice ?? current.averagePrice,
          ...changes.transactionBlockhash ? { blockhash: changes.transactionBlockhash } : {},
        }),
        txMeta: { blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 150 },
        requiredSigners: [member, JUPITER_COSIGNER],
        executionModel: null,
        execution: { endpoint: "/api/v1/execute", context: { type: "create_order" } },
        order: {
          orderPubkey: changes.orderPubkey ?? accounts.order, positionPubkey: accounts.position,
          marketId: changes.marketId ?? request.marketId, marketIdHash: hash,
          isYes: current.outcome === "yes", isBuy: true, contractsMicro: String(scaled(current.estimatedContractsMicro)),
          maxBuyPriceUsd: String(current.averagePrice), payoutUsd: String(scaled(current.estimatedPayout)),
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
